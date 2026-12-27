---
title: "每秒近万次响应，只有三千多次成功，连接池该怎么限流？"
description: "用真实连接池和阻塞采样定位 503，再用九轮压测比较令牌桶限额，算清快速拒绝与业务成功量之间的取舍。"
pubDatetime: 2026-12-27T16:01:45+08:00
featured: false
draft: false
type: project
project: go-concurrency-lab
series: Go 高并发实战
order: 2
tags:
  - Go 高并发实战
  - Go
  - PostgreSQL
  - 限流
  - 性能分析
---

压测结束，wrk 报每秒 9,985.68 个响应。业务真正完成了多少？**每秒 3,429.72 次。** 这组还有 40,031 个请求在六秒多的测试里都没能及时借到数据库连接。

后来把限额调到每秒 3,000 次，等池超时只剩 1 次。这个结果很容易被写成一次漂亮的性能优化。可同一张表里，每秒成功数也少了 444.39 次。做限流决策前，先把这笔账算完。

## 让每种失败只有一个出处

用[上一篇的 Go 长连接服务](/posts/projects/go-concurrency-lab/01-http-boundaries)处理 `GET /work`。请求先尝试拿一枚令牌，再向 Go 的 `database/sql` 借连接。借到后执行 `SELECT pg_sleep(0.003)`，返回连接，最后写响应。

- **429** 由进程内令牌桶返回。令牌不够，立即拒绝，不进连接池。
- **503** 在这个接口里只表示借连接的 6 毫秒预算耗尽。这些请求没有执行 SQL。
- **200** 表示 SQL 完成。连接错误和执行错误单独计为 500，本轮没有。

三个标记由这里的代码约定。排查自己的服务时，先确认网关、应用和数据库驱动各会在哪里报错，尤其别把所有 503 都算到数据库头上。

2026 年 12 月 27 日，在同一台 10 逻辑核心的 Apple Silicon 机器上运行 Go 1.26.12、PostgreSQL 17.12 和 wrk 4.2.0。Go 设 `GOMAXPROCS=4`，预热 16 条数据库连接，走本机 Unix 套接字。压测端使用两个线程、192 条 HTTP 长连接，每组约 6 秒。

这里接了真实数据库，慢操作是人为注入的。[PostgreSQL 对 pg_sleep 的说明](https://www.postgresql.org/docs/17/functions-datetime.html#FUNCTIONS-DATETIME-DELAY)指出实际休眠可能更久。只按 3 毫秒计算，16 条连接理想情况下约能处理 `16 ÷ 0.003 ≈ 5,333` 次/秒。这个粗算还没包括查询往返、唤醒和归还连接。靠延长排队时间无法填平与每秒一万次之间的缺口。

## 近万次响应里，有多少完成了工作

wrk 的 Lua 脚本按线程分配发送时刻，每线程目标每秒 5,000 次。延时只有毫秒粒度，前一条响应没回来时连接也不能继续发，所以实收速率会波动。表中用的是客户端收完的响应。三个状态码列的单位都是**整组次数**。

| 限额/秒 |  响应/秒 |  成功/秒 |    200 |    429 |    503 |
| ------- | -------: | -------: | -----: | -----: | -----: |
| 不限    | 9,985.68 | 3,429.72 | 20,942 |      0 | 40,031 |
| 3,000   | 9,990.57 | 2,985.33 | 17,951 | 42,122 |      1 |

![两次约六秒的压测按响应类型拆分。不限流时约 65.65% 等连接超时，限流后约 70.12% 在入口被拒，业务成功占比也从 34.35% 降到 29.88%。](./02-pool-rate-limit-assets/outcomes.svg)

先决定要回答的问题，再选分母。

- **从用户看**，成功率是 `200 次数 / 全部响应`。从 34.35% 到 29.88%，固定时长内每秒成功量下降约 12.96%。
- **从下游看**，已放行请求中等池超时比例是 `503 次数 / (200 次数 + 503 次数)`。这一组从 65.65% 降到约 0.0056%。入口承担了大量拒绝。
- **从成功请求看**，服务端只统计成功处理器耗时，P99 从 11.03 毫秒变成 5.96 毫秒。它包含借连接和执行，不含最后写回。wrk 汇总所有响应的 P99 则从 10.814 毫秒变成 5.813 毫秒，快速拒绝也在里面。

停止压测时仍可能有请求在途。举例说，不限流时客户端收完 20,942 个成功响应，服务端最终处理成功 20,975 次。计算成功率时，我把分子和分母都固定在客户端。

## 六秒压测，阻塞图里为什么有 304 秒

每 100 毫秒读一次 [DB.Stats](https://pkg.go.dev/database/sql#DBStats)。`InUse` 是采样那一刻正被借用的连接数。`WaitCount` 和 `WaitDuration` 随进程累计，比较同一个进程的两个时间点要取差值。

| 观测项                          |     不限流 | 限额 3,000/秒 |
| ------------------------------- | ---------: | ------------: |
| 用满 16 条的采样点              |    61 / 61 |        8 / 60 |
| 等待次数                        |     61,016 |         2,947 |
| 累计等连接时间                  | 304.574 秒 |      0.685 秒 |
| 阻塞采样中 `DB.conn` 的累计时间 |  304.18 秒 |       0.64 秒 |

两个组都到过 16 条。只看最高值会错过最重要的差别。不限流组在约 6.12 秒的服务观测窗口里累计等待 304.57 秒，摊下来约有 50 个请求同时等。这个估算反映等待队伍的时间平均长度，50 个等待者并没有各占用一条数据库连接。

![两组阻塞火焰图按采样总量各自归一化。借连接的 DB.conn 分支由 304.18 秒降至 0.64 秒，限流后大部分阻塞来自主协程等待停机。](./02-pool-rate-limit-assets/blocking.svg)

看 [Go 阻塞采样](https://pkg.go.dev/runtime/pprof#hdr-Block_profile-Profile) 的火焰图，沿 `serveConn → Work → DB.Conn → DB.conn → runtime.selectgo` 往上找。不限流组最宽的分支对应等待借用结果或上下文到期。父函数的累计值已经包含子函数，别把它们再加一遍。采样是估计值，和连接池自己计时略有差异。CPU 图擅长找正在执行的代码，等待中的请求靠阻塞图和池统计更容易定位。

![突发实验的三条时间曲线。目标速率由每秒 1500 升至 10000 再回落，未限流组的等池超时集中于中间两秒，限流组高峰主要在入口拒绝。](./02-pool-rate-limit-assets/pulse.svg)

另起两组验证突发流量，每两秒切换一次目标速率，依次为每秒 1,500、10,000、1,500 次。未限流时客户端收到 13,071 次 503。限额每秒 3,000 时收到 14,158 次 429、零次 503，成功数从 13,000 降至 11,986。图按服务端累计计数相减绘制，表述总数仍用客户端口径。

## 限额到底选多少

把令牌桶放在借连接之前。初始有 8 枚，每次进入临界区时按实际经过时间补充，最多存 8 枚。检查余额和扣除必须同步。拿不到令牌立即结束，不在入口另起一条无限队列。

我给这台机器设了一条练习用的验收线。每一轮已放行请求的等池超时率都低于 **0.1%**，在通过的档位里选成功量高的。固定 16 条连接和 8 枚令牌的桶容量，轮换三个档位的运行顺序，每档再跑三次，单次约 6 秒。

| 每秒补充 | 三轮 503 次数 | 放行后最差超时率 | 成功/秒中位数 |
| -------: | ------------- | ---------------: | ------------: |
|    3,000 | 0、0、0       |               0% |      2,973.60 |
|    3,200 | 44、0、0      |          0.2269% |      3,171.63 |
|    3,400 | 128、77、54   |          0.6205% |      3,355.28 |

如果只看后两轮，会选中 3,200。按这条验收线，三个候选里只有 **3,000** 通过。这个判断只覆盖补测的三个点。短测里三次零超时也不能保证长期为零，第一组对照就曾出现 1 次。

再把连接数减半做反例。8 条连接仍按每秒 3,000 放行，10,489 次成功、7,630 次等池超时，过了入口的请求里有 42.11% 失败。降到每秒 1,500 后，8,964 次成功、2 次超时。限额得跟着持有连接的时间和实际容量一起复测。

## 用 12 个请求亲手验证

不用先打满一万次。让两条已预热的连接各忙 50 毫秒，另外十个请求最多等 5 毫秒。这个小程序把一次突发简化为 12 张或 2 张一次性通行证，专门验证拒绝位置，省掉了持续补充令牌和 HTTP 编解码。

在一个空目录中准备 Go 1.24 以上和 PostgreSQL 17 的命令行工具。把下列内容保存成 `pool.go`。

```go
package main

import (
    "context"
    "database/sql"
    "errors"
    "fmt"
    "log"
    "os"
    "time"

    _ "github.com/lib/pq"
)

func must(err error) { if err != nil { log.Fatal(err) } }

func main() {
    dsn := os.Getenv("LAB_DSN")
    if dsn == "" { log.Fatal("请指定本地实验库 LAB_DSN") }
    db, err := sql.Open("postgres", dsn)
    must(err)
    defer db.Close()
    db.SetMaxOpenConns(2)
    db.SetMaxIdleConns(2)
    ctx, stop := context.WithTimeout(context.Background(), 8*time.Second)
    defer stop()
    a, err := db.Conn(ctx)
    must(err)
    b, err := db.Conn(ctx)
    must(err)
    a.Close()
    b.Close()

    for _, quota := range []int{12, 2} {
        start, result := make(chan struct{}), make(chan int, 12)
        permits := make(chan struct{}, quota)
        before := db.Stats().WaitDuration
        for i := 0; i < 12; i++ {
            go func() {
                <-start
                select {
                case permits <- struct{}{}:
                default:
                    result <- 429
                    return
                }
                wait, cancel := context.WithTimeout(ctx, 5*time.Millisecond)
                c, err := db.Conn(wait)
                cancel()
                if errors.Is(err, context.DeadlineExceeded) {
                    result <- 503
                    return
                }
                must(err)
                _, err = c.ExecContext(ctx, "SELECT pg_sleep(0.05)")
                c.Close()
                must(err)
                result <- 200
            }()
        }
        close(start)
        n := map[int]int{}
        for i := 0; i < 12; i++ { n[<-result]++ }
        fmt.Println(quota, n, db.Stats().WaitDuration-before)
    }
}
```

在 macOS 或 Linux 上以普通用户执行下面这段命令，先确保能找到 `initdb` 和 `pg_ctl`。脚本新建只在私有目录使用套接字的实验库，不接已有服务。子进程退出后停库，临时目录保留用于看日志。首次获取 Go 依赖需要联网。

```sh
go mod init example.org/pool-probe
go get github.com/lib/pq@v1.12.3
(
set -eu
d=$(mktemp -d /tmp/pg-lab-XXXXXXXX)
initdb -D "$d/db" -U lab --no-locale -E UTF8 \
  --auth-local=trust --auth-host=reject >"$d/init.log"
pg_ctl -D "$d/db" -l "$d/server.log" \
  -o "-h '' -k $d -p 5432" -w start
trap 'pg_ctl -D "$d/db" -m fast -w stop' EXIT
export LAB_DSN="host=$d port=5432 user=lab dbname=postgres sslmode=disable"
go run pool.go
)
```

本机一次输出如下。等待时间随调度波动，重点是两次都只有两个请求真正做完了工作。

```text
12 map[200:2 503:10] 61.116292ms
2 map[200:2 429:10] 0s
```

## 线上再遇到连接池打满

1. **按路由拆开看。** 同时记录成功量、入口拒绝、等池超时、执行错误和成功请求 P99。若快速拒绝增加而成功量继续下滑，即使全量 P99 更好也要复查。
2. **找谁持有连接。** 看慢查询、行锁等待、长事务和忘记释放的结果集。若池等待很低而耗时仍高，就转查 SQL 执行和网络，别继续调限额。
3. **先保护有限资源。** 给借连接和执行分别留时间预算。限流器在进程内，多个副本会各自放行，需要按总连接预算分摊。重试要有上限和随机退避，写操作先保证幂等。
4. **小流量复测再扩大。** 同一负载下比较改动前后的成功量和等待。若成功量跌破业务底线，回到上一档，同时减少连接持有时间或降低下游工作量。只加连接数可能把排队移到数据库内部。

这次验证的是过载时能否让已经接手的工作按时完成。若业务目标是每秒完成一万笔，3,000 的限额显然不能达标。下一步要减少每次占用连接的工作量。[扣库存实验](/posts/projects/go-concurrency-lab/03-inventory-race)就拿同一行数据试了四种写法。

**Go 高并发实战**　[01 长连接](/posts/projects/go-concurrency-lab/01-http-boundaries) · 02 连接池 · [03 库存](/posts/projects/go-concurrency-lab/03-inventory-race) · [04 队列](/posts/projects/go-concurrency-lab/04-wal-replay)
