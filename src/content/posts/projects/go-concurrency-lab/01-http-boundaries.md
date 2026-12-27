---
title: "Go 长连接的第二个请求去哪了？从 5 字节正文查到缓冲区"
description: "用两次写入复现 HTTP/1.1 长连接丢请求，修复读边界，验证超时和优雅停机，再看每秒 19.7 万次响应到底测了什么。"
pubDatetime: 2026-12-27T16:01:46+08:00
featured: false
draft: false
type: project
project: go-concurrency-lab
series: Go 高并发实战
order: 1
tags:
  - Go 高并发实战
  - Go
  - HTTP
  - TCP
---

设想一次长连接故障。第一条请求拿到了 `200 hello`。客户端已经发完第二条请求，服务端却还在等。把两条请求拆到两条连接上，又都好了。这类故障从哪里查起？

只要 5 个字节的正文，就能把这个问题稳定地重现出来。**下一条请求可能已经被第一次读取带进应用的缓冲区。** 丢掉这个缓冲区，把超时从两秒调到两分钟也没用。

这组 Go 实验沿着一次请求往下走。这里先查请求有没有读对。遇到接口变慢，可以直接看[连接池与限流](/posts/projects/go-concurrency-lab/02-pool-rate-limit)。涉及写操作时，还要检查[并发扣库存](/posts/projects/go-concurrency-lab/03-inventory-race)和[队列崩溃恢复](/posts/projects/go-concurrency-lab/04-wal-replay)。

## 把第二个请求放进第一次读取

在本地用 `net.Listen` 建一个 TCP 服务。客户端先写第一条请求的头和正文前两个字节 `he`，停 20 毫秒，再把 `llo` 与下一条 `GET /ping` 一起写入。第二条要求响应后关闭连接。

![两次写入的分界在 he 和 llo 之间，第一条 HTTP 请求结束在 llo 之后。复用缓冲区时下一次读到 GET，丢弃时取不到下一条请求。](./01-http-boundaries-assets/boundary.svg)

图里的两处分隔回答了不同的问题。应用调用了几次写入？解析器应该在哪里停下？[TCP 提供有序字节流](https://www.rfc-editor.org/rfc/rfc9293.html#section-2.2)，应用的写入和读取次数可以不同。抓包能帮助追踪字节是否到达，还得看这些字节在服务端由谁持有。

[HTTP/1.1 的消息长度规则](https://www.rfc-editor.org/rfc/rfc9112.html#section-6.3)决定正文到哪里结束。[持久连接规则](https://www.rfc-editor.org/rfc/rfc9112.html#section-9.3)要求服务端读完请求体才能继续复用连接，否则应在响应后关闭它。此例的 `Content-Length: 5` 按字节计数，因此正文恰好是 `hello`。

## 先让错误稳定出现

真实网络会把两次写入拆开或合在一起。为了每次都能触发预读，用两段确定的内存数据作为底层输入。存成 `frame.go`，只需 Go 标准库。

```go
package main

import (
    "bufio"
    "fmt"
    "io"
    "strings"
)

func next(reuse bool) (string, string, error) {
    // 固定样本的长度已经验证为 5。两段输入模拟两次到达。
    src := io.MultiReader(
        strings.NewReader("POST /echo HTTP/1.1\r\nHost: x\r\nContent-Length: 5\r\n\r\nhe"),
        strings.NewReader("lloGET /ping HTTP/1.1\r\nHost: x\r\n\r\n"),
    )
    r := bufio.NewReader(src)
    for {
        line, err := r.ReadString('\n')
        if err != nil { return "", "", err }
        if line == "\r\n" { break }
    }
    body := make([]byte, 5)
    if _, err := io.ReadFull(r, body); err != nil { return "", "", err }
    if !reuse { r = bufio.NewReader(src) }
    line, err := r.ReadString('\n')
    return string(body), strings.TrimSpace(line), err
}

func main() {
    for _, reuse := range []bool{false, true} {
        body, line, err := next(reuse)
        fmt.Printf("%t %q %q %v\n", reuse, body, line, err)
    }
}
```

执行 `go run frame.go`。两行结果分别来自重建和复用读取器。

```text
false "hello" "" EOF
true "hello" "GET /ping HTTP/1.1" <nil>
```

两次的正文都正确，所以只断言第一条响应的测试会放过这个错误。`io.ReadFull` 为补齐余下三个字节，触发读取器从第二段取数。读取器把后面的 `GET` 也缓存了。此时底层输入已经耗尽，换个读取器只会得到文件结束标记 `EOF`。真实长连接上，客户端可能还没关闭，症状就变成两边一起等。

这里固定了合法样本的长度，省去了头字段校验。它只用来复现预读行为，不能直接拿来解析外部流量。

## 修复放在连接生命周期里

服务每接受一条连接，就在请求循环**外**创建一个 `bufio.Reader` 和一个 `bufio.Writer`。之后所有请求都经过同一个读取器，包括正文。即使读头用的是缓冲区，读正文时改回底层连接也会漏掉已预读的部分。

| 阶段         | 做法                                                                                 | 失败时的行为                   |
| ------------ | ------------------------------------------------------------------------------------ | ------------------------------ |
| 等首字节     | 给 5 秒空闲期限，用 `Peek(1)` 探测                                                   | 空闲到期关闭                   |
| 读请求行和头 | 从首字节起给整条请求 2 秒，逐行检查 CRLF，总计最多 16 KiB                            | 头过大回 431，读超时回 408     |
| 划定正文     | 验证长度后再分配，最多 64 KiB，用 [io.ReadFull](https://pkg.go.dev/io#ReadFull) 读满 | 正文过大回 413，重复长度回 400 |
| 回写         | 单独设 2 秒写期限，写长度、正文并刷新缓冲区                                          | 写失败就关闭，避免继续错位     |

这里的读期限覆盖头和正文。每来一个字节就重置计时，会让极慢的请求一直占用连接。[Go 的连接期限](https://pkg.go.dev/net#Conn)是绝对时间点，下一轮等待首字节前要重新设置。

这次手写的服务只覆盖实验用的 HTTP/1.1 子集。只接受 GET 和 POST，不支持分块解码，遇到 `Transfer-Encoding` 回 501 并断开。两个相同的 `Content-Length` 也一律拒绝。这些是实验程序刻意收紧的边界。面对公网流量，请使用完整的协议实现。

## 验收要覆盖停机的那一刻

在回环地址上跑真实 TCP 测试。服务端自己解析请求，测试端用 Go 的 `http.ReadResponse` 独立解码响应，避免两端重复犯同一个错。为缩短单元测试，空闲和读取期限分别缩到 350 和 120 毫秒。

| 测试                                    | 观察到的结果                                        |
| --------------------------------------- | --------------------------------------------------- |
| 正文拆成 `he` 和 `llo`，后面紧接 GET    | 顺序收到 `200 hello`、`200 pong`，再读到 EOF        |
| 长度字段中途拆开，正文尾紧接第二个 POST | 正文分别是 `abcde` 和 `OK`，仅第二条要求关闭        |
| 只写半行，或只写声明的两个字节中的一个  | 两次都收到 408                                      |
| 建连后一字节也不写                      | 到期关闭，没有多发一条响应                          |
| 处理器运行中请求停机                    | 在途响应完整返回 `200 done`，连接关闭，新的拨号失败 |

最后一个测试用两个通道固定时序。处理器先报告已经开始，然后停在返回结果前。测试启动停机，等服务确实停收新连接，才放行处理器。这样可以排除请求早就结束、测试碰巧通过的情况。

正常停机时先关闭监听器和空闲连接，给在途请求最多 5 秒。超过上限就关掉剩余连接。关闭套接字无法撤销已经提交的数据库写入，也不会自动结束忽略取消信号的处理器。写接口重试还需要业务幂等，即同一笔操作重试多次也只生效一次。

## 每秒 19.7 万次响应测到了什么

2026 年 12 月 27 日在同一台 Apple Silicon 机器上跑客户端和服务端。系统有 10 个逻辑核心，Go 1.26.12 设 `GOMAXPROCS=4`。wrk 4.2.0 用 2 个线程、32 条长连接连续请求 `GET /ping`，不设目标速率。服务端只返回 `pong` 和换行，没有数据库调用。

| 采样时长 | 客户端收完的响应 | 每秒成功数 |      P50 |      P99 | 套接字错误 |
| -------- | ---------------: | ---------: | -------: | -------: | ---------: |
| 6.001 秒 |        1,180,225 | 196,665.95 | 0.106 ms | 0.378 ms |          0 |

P50 是中位数，P99 是约 99% 的样本不超过的耗时。CPU 采样共 18.47 秒。沿连接处理函数往下看，写缓冲区的 `Flush` 累计 8.63 秒，读取器的 `Peek` 累计 7.67 秒。这里包含底层读写等子调用。多个核心可以同时消耗 CPU 时间，不能把这些秒数当成一个请求的延迟。

这条基线的用处是缩小排查范围。若 `/ping` 仍然快，换成需要借数据库连接的接口才变慢，优先测借连接、执行和归还各花了多久。一次短时本机测试没有覆盖 TLS、跨机网络和真实业务负载。下一篇给同一个服务接上 PostgreSQL，看每秒近万次响应中究竟完成了多少次业务操作。

**Go 高并发实战**　01 长连接 · [02 连接池](/posts/projects/go-concurrency-lab/02-pool-rate-limit) · [03 库存](/posts/projects/go-concurrency-lab/03-inventory-race) · [04 队列](/posts/projects/go-concurrency-lab/04-wal-replay)
