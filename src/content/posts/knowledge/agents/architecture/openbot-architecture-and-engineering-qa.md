---
title: "OpenBot 深度架构自问自答：18 个“为什么这样做”拆解本地优先多 Agent 平台的演进与工程优化"
description: "基于 openbot-hub/openbot（v0.96.4）一手架构文档、源码规范与实测 PR，以 18 个自问自答深入剖析其本地优先思想、多 CLI 封装、信任边界、Cloudflare 控制面百倍扩容、五层内存与缓存治理及 AI 协作工程纪律。"
ogImage: "./openbot-architecture-and-engineering-qa-assets/01-openbot-architecture.webp"
pubDatetime: 2026-12-26T00:04:00+08:00
featured: false
draft: false
type: knowledge
tags:
  - OpenBot
  - Agent 架构
  - 本地优先
  - 系统演进
  - 性能优化
  - 工程治理
---

如果你第一次打开 [openbot-hub/openbot](https://github.com/openbot-hub/openbot)，很容易产生一种错觉：这不就是一个把 Codex、Claude Code、Gemini 和 Grok 塞进同一个桌面窗口的套壳聊天客户端吗？

但只要你翻开它 4 个半月内合并的 **40,360+ 个 PR**、几十篇坦诚记录“线上怎么被打挂、当时为什么没那样做”的架构文档，以及近几周一路狂飙到 `v0.96.4` 的全栈性能优化记录，就会发现这其实是一份极罕见的**现代生产级 AI Agent 工程演进活化石**——它几乎踩遍了本地桌面软件、多模型运行时、SQLite 超大库、浏览器自动化、边缘控制面扩容与多 Agent 协作开发的所有暗坑，并且把每一次妥协与反悔都白纸黑字地写进了仓库。

为了把这套系统的设计逻辑真正学透，本文不按传统“功能清单”平铺直叙，而是采用**18 个自问自答（Socratic Q&A）**的方式展开。每一个问题都会刻意追问四件事：**为什么非要这样做？以前为什么不这样做（或旧做法在哪翻了车）？源码里怎么落地的？付出了什么代价？**

> [!note] 核查快照与实证口径说明
>
> - **核查版本**：`openbot-hub/openbot`（由波兰 Synthetify Labs / Norbert Bodziony 发起），快照时间为 **2026-12-25**，对应最新发版 **`v0.96.4`**（`main` 分支 `6188ed7a`，`19,362` Stars，`1,921` Forks，`PolyForm Noncommercial 1.0.0` 协议）。
> - **信源边界**：所有架构约束、生产事故数字（如 2026-11-27 单主 D1 撞墙与 Signal 断连风暴）均直接核对自仓库内 `AGENTS.md`、`docs/main-process-design-notes.md`、`docs/architecture/*.md` 及对应 PR 原始正文；各 PR 中的桌面端/Linux/macOS 基准测试数值以对应 PR 实测记录为准，未在本机全量重跑其内部 E2E 压测套件。

## Table of contents

## 全景问题账本：18 个追问串联 OpenBot 的全貌

开始逐题深挖前，先用一张总表交代这 18 个问题如何拼出 OpenBot 的“创建思想 → 整体架构 → 云端演进 → 性能实验与资源治理 → AI 时代研发纪律”完整拼图：

| 章节主题                       | 核心追问编号 | 聚焦的本质矛盾                                                              | 关键落地方案 / 证据锚点                                                                             |
| ------------------------------ | ------------ | --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| **一、创建思想与定位**         | Q1 – Q3      | 本地主权 vs 云端便利；复用 CLI vs 自研循环；开源传播 vs 商业护城河          | 本地 `openbot.db` 真相库；封装 10+ 外部 CLI/ACP；PolyForm Noncommercial 1.0.0                       |
| **二、整体架构与信任边界**     | Q4 – Q7      | 多端复用的耦合风险；Full Access 下的进程隔离；应用库 vs 业务库；Effect 边界 | 根仓库桌面包 + `@openbot/ui`；双解码器与 IPC 覆盖测试；独立可强杀 `agent-data.db`；Effect 4.0.0     |
| **三、云端控制面与穿透演进**   | Q8 – Q11     | 单主 D1 23k q/min 天花板；重启断连风暴；零停机分库；防火墙拦截 OAuth        | `HostState` + `AccountLive` DO；`SO_REUSEPORT` 蓝绿双波次排空；五态围栏 vs 自然排干；四级回调退避   |
| **四、实验方法与五层资源治理** | Q12 – Q16    | 纸面优化 vs 真实压测；C++ 黑盒泄漏；超大库卡顿；缓存负收益；O(N²) 与 tmpfs  | 真实 E2E + SQLite 模板画像；`private-session-pool`；15 ms 微切片；关闭单次 Prompt Cache；`/var/tmp` |
| **五、4 万 PR 时代的工程纪律** | Q17 – Q18    | AI 代码注释泛滥与文档歧义；多 Worktree 并行开发的端口与 CPU 踩踏            | 零注释铁律 + ASD-STE100 简化英语；代际原子锁 + 声明签名增量检查 + 4 核共享槽位                      |

---

## 一、创建思想与核心定位：为什么要造这样一个东西？

### Q1：云端 Multi-Agent 平台已经遍地开花，OpenBot 为什么要坚持“本地优先（Local-First）”，把聊天、文件和浏览器全留在本机？

**核心动机：真正的“数字员工”必须活在你的真实工作现场，而不是一个空荡荡的云端沙盒。**

如果一个 Agent 跑在云端容器里，你每次让它改本地代码、读桌面文档、查你已经登录好的内网网页、操作 macOS/Windows 上的原生软件，都要先上传文件、配隧道、重新交出账号密码。OpenBot 的立意很干脆：**让 Agent 直接住在你自己的电脑（或你独享的自托管 VPS）上，以你的系统账户工作**。在它的产品约束（`AGENTS.md`）里，有一条不可动摇的铁律：

- **数据归属**：工作区文件、对话历史、附件、浏览器 Cookie、团队会话全部留在运行 OpenBot 的主机上，唯一真相源是本地的 `openbot.db`（SQLite）。
- **云端退位**：Cloudflare 边缘层（`apps/auth-api`、Signal）只负责账号身份、成员关系、邀请、连接票据、计费与端到端加密（E2EE）的信令转发，**绝不持久化聊天记录、文件或命令**。即便是手机 App、Apple Watch 和浏览器客户端（`openbot.run/app`），也只是主机数据的加密只读缓存或远程遥控器，登出或移除主机即刻清除。

**以前为什么不这样做？** 早期 AI 产品的默认范式是 Web SaaS——因为浏览器开箱即用、零安装门槛，而且模型调用天生在云端。但当 Agent 从“陪聊”进化到“干活（改代码、控浏览器、跑定时任务、跨软件操作）”后，纯云端架构撞上了两堵墙：**一是隐私与凭据合规死结**（用户不敢把全盘文件和公司登录态交给第三方云），**二是环境割裂**（云端沙盒永远复刻不出你电脑里装好的几十个工具链和本地网络）。

**付出的代价**：本地优先立刻把复杂度甩给了“多端远程互联”和“本机资源治理”——电脑合盖怎么办？内网穿透怎么打通？主机跑几周内存泄漏怎么办？后面 Q8 到 Q16 的几乎全部重型工程，都是在为“本地优先”这个起点还技术债。

---

### Q2：为什么 OpenBot 不自己写一套大一统 Agent Loop，而是去封装 Codex、Claude Code、Gemini、Grok、Pi、Kimi 等十余个外部 CLI？

**核心动机：把“模型厂商最擅长的底层循环”外包给厂商自己，OpenBot 专注做“跨模型的持久化操作台与多 Agent 编排层”。**

OpenBot 并不试图用 OpenAI/Anthropic 的底层 HTTP API 重新发明一遍代码编辑工具、上下文压缩器和提示词缓存策略。相反，它直接托管并调度各家原生运行时：

- 本地常驻进程协议：OpenAI **Codex App Server**（单进程 stdio JSON-RPC）、**Claude Code SDK**；
- 标准化 **ACP（Agent Client Protocol）** 适配器：Gemini（Antigravity CLI）、Grok CLI、OpenCode、Cursor CLI、Cline CLI、Kimi Code CLI、Devin CLI、GitHub Copilot CLI、Mistral Vibe、Hermes Agent；
- 自托管与兼容端点：Ollama、LM Studio 及 OpenAI-compatible 端点（基于 Pi 运行时）。

**以前为什么不这样做（或自研单核 Loop 踩了什么坑）？**

1. **模型与工具链深度耦合**：各家顶级模型（如 Claude Code 的工具搜索与 Thinking 进度块、Codex 的本地沙盒与原生图像工具、Gemini 的原生多模态）都有高度定制的系统提示、工具格式和计费订阅通道。你如果自己写一套统一 HTTP 壳，永远追不上上游每周一次的协议更新，而且用户买好的 ChatGPT Plus / Claude Pro / Google AI Pro 订阅根本没法直接复用。
2. **避免“换模型就失忆”**：在 OpenBot 里，**Agent 的身份、本地工作目录、对话线程（`openbot.db`）、记忆、定时任务和共享数据表属于 OpenBot，不属于任何一家 CLI**。各 CLI 的 `~/.codex`、`~/.claude` 仅被视为私有登录与会话恢复状态。你可以今天让一个 Agent 用 Claude，明天切去 Codex，它的工作区、历史和人设完整保留，不会重置。

**付出的代价**：适配十几种脾气各异的 CLI 成了噩梦级“边界胶水工程”。在 `docs/architecture/providers.md` 里满屏都是真实踩坑补丁：例如 Claude 把某些工具放进延迟搜索后竟然找不到 `generate_video` 转而自己拿 `ffmpeg` 硬凑视频；Antigravity 和 Hermes 拒绝空回复导致静默定时任务无限重试（`#14939`、`#18813`）；Devin 在静默任务里不肯结束回合一直空转（`#25664`）。OpenBot 不得不维护一整套 **11 个直出工具 + 3 个发现工具（`tool_search` / `tool_describe` / `tool_call`）** 的分层目录，并在 CI 里用 `check:agent-context` 死盯系统提示词的字节预算。

---

### Q3：为什么开源协议选了 PolyForm Noncommercial 1.0.0，而不是常见的 MIT 或 Apache 2.0？

**核心动机：允许个人、高校、科研与非商业场景零门槛白嫖和二开，但把“直接拿去套壳卖钱或做竞品托管云”的口子锁死。**

查看仓库根目录 `LICENSE` 可知，OpenBot 采用的是 **PolyForm Noncommercial License 1.0.0**（版权归属波兰 `Synthetify Labs sp. z o.o.`），商业授权需单独联系官方。且 `AGENTS.md` 把“严禁引入协议不兼容依赖或修改协议”列为最高级 Non-negotiable 规则；连内置 WhatsApp 客户端（`packages/whatsapp`）都特意剥离了 Baileys 的 Copyleft 组件并采用净室实现的 Signal 协议代码。

**以前为什么很多开源项目选 MIT/Apache，如今却越来越谨慎？** 桌面+云端混合的 AI 工具研发投入极大（单看这 4 万个 PR 的工程量），而 AI 时代的“一键换皮云托管”成本极低。如果用宽松的 MIT，大厂或套壳商可以直接拉走整套桌面端 + Cloudflare 托管架构上线收费，原作者既留不住 hosted server 的付费转化，又承担着全部开源维护压力。

**付出的代价**：它严格来说属于“源码可用 + 非商业免费（Source-Available）”而非 OSI 定义的传统商业友好开源协议——个人折腾、学习源码、团队内部非商业实验完全合法，但企业若要直接商用或集成进付费产品，必须先评估授权成本。

---

## 二、整体架构与安全边界：一套复杂系统是如何防止自己烂掉的？

![OpenBot 本地优先四平面架构与信任边界](./openbot-architecture-and-engineering-qa-assets/01-openbot-architecture.webp)

_图 1：OpenBot 四平面本地优先架构与信任边界拓扑。用户数据与 Agent 执行完全留在本地主机（中上与右上），Renderer 与 Main 之间以红色虚线强制隔离 IPC 信任边界，而底部 Cloudflare 边缘层仅承担身份、路由、加密信令与静态发布，不落盘任何对话与工作区文件。_

### Q4：桌面、网页、手机、手表、插件和云端 Worker 全挤在一个 Monorepo 里，为什么桌面端死守根目录不搬进 `apps/desktop`？

打开仓库结构（`docs/architecture/structure.md`），这是一个基于 **Bun Workspace** 的超大单体仓库：

- `apps/`：`auth-api`（账号/计费/路由）、`landing`（官网）、`web`（`/app` 网页客户端）、`mobile`（Expo RN 手机+手表）、`browser-extension`（Chrome 侧边栏）、`obsidian-plugin`、`site-router`、`mobile-updates`；
- `packages/`：`@openbot/contracts`（零依赖跨边界契约）、`@openbot/ui`（SolidJS 共享组件库）、`@openbot/team-client`（WebRTC/重连/灵动岛状态）、`@openbot/i18n`、`@openbot/logging`、`@openbot/charts` 等；
- `remote/api/`：自托管 Bun Signal 信令服务；
- `src/`（根目录）：Electron 桌面主进程（`main`）、Agent 后端（`backend`）、预加载桥（`preload`）与 SolidJS 渲染层（`renderer`）。

**为什么不把桌面端挪进 `apps/desktop` 显得更“工整”？** 官方架构文档给了一个极其务实的答案：**根 `package.json` 的元数据直接就是 Electron Builder 和 GitHub Releases 的发版与代码签名真源**。强行挪进 `apps/desktop` 只会制造第二份版本号来源、平白增加 macOS/Windows 安装包签名链路断裂风险，却换不来任何实质性的运行时隔离收益。

**那怎么防止单体仓库演变成互相乱引用的“大泥球”？** OpenBot 用 **Biome 的 `noRestrictedImports` 与 `noNodejsModules`** 把依赖方向写成了硬编译门禁：

```text
renderer ──► @openbot/contracts ◄── preload ◄── main ──► backend
                    ▲                             │
                    └──────── auth-api ──────────┘
```

- `@openbot/contracts` 严禁依赖 Electron、Node.js、SolidJS、Provider 或 Cloudflare；
- 渲染层和共享 UI 严禁导入 `main`、`backend`、`preload`；
- Provider 适配器绝对不能直接写 UI 状态，必须向 `AgentService` 发事件，落盘 SQLite 投影后再由主进程推送给渲染层。

---

### Q5：既然 Agent 默认都有 Full Access（能直接改文件、跑终端命令），为什么还要死守 Electron 沙箱、IPC 校验和双份解码器？

这是一个极其容易把工程师绕晕的问题：**“我的 AI 都能 `rm -rf` 了，给 Electron 前端加沙箱不是脱裤子放屁吗？”**

`docs/main-process-design-notes.md` 给出了教科书级的回答：**Agent 有权限，不等于被恶意网页或受损渲染进程劫持的前端应该有权限！** 只要浏览器视图、网页预览或第三方渲染内容出了漏洞，一个被攻破的 Renderer 就能顺着松散的 IPC 直接接管主进程的完整 OS 权限。因此 OpenBot 做了三道极其变态的编译期+测试期防线：

1. **用 TypeScript 类型系统封杀“僵尸/漏注册 IPC”**：IPC 模块必须返回强类型 Handler 分组，漏掉端点直接报 `TS2741`，多写未声明端点报 `TS2353`；无载荷 `() => Result` 与有载荷 `(input: unknown) => Result` 类型互不兼容，强迫每一个入参在经过**发送方校验（sender validation）之后**才进入显式解码器——不可信的帧连解析器的门都摸不到。
2. **用源码审计测试锁死 `ipcMain` 的引用权**：`ipc-channel-coverage.test.ts` 直接扫描源码，禁止除 `trusted-ipc.ts` 之外的任何文件出现 `ipcMain` 标识符，防止有人偷偷起别名绕过发送方校验。
3. **双份解码器强制一一对应，严禁复用**：主进程里验证远程主机数据的 `decode*FromHost` 和 Preload 里验证主进程数据的 `decode*FromMain` 必须独立存在且名称双射，测试甚至会专门拒绝“把一个做成另一个的简单别名”——**因为它们的信任边界不同**，如果误把“信任本地主进程”的宽松校验拿去验“远端陌生主机”，就会撕开致命安全洞。

**顺带一提，它连构造和关机顺序都不按常理出牌**：`createApplicationServices` 刻意保持为一个长函数而不拆成多阶段子函数，靠 TypeScript 的控制流收窄让前面 `const` 构造完的非空实例直接喂给后面的构造函数，彻底消灭初始化顺序空指针；而关机顺序**并非经典后进先出（LIFO）**，而是大多按构造顺序（比如先关浏览器宿主再关画中画窗口、先停 Provider 运行时再停拥有它的 `AgentService`），并把销毁序号（teardown ordinals）直接写在构造代码旁边，防止日后改漏。

---

### Q6：为什么把 `openbot.db` 和 `agent-data.db` 彻底拆成两个 SQLite 文件，还要给后者单独起一个“可随时强杀的独立进程”？

在 OpenBot 里，所有 Agent 可以通过内置数据工具建表、查询、跨 Agent 联合统计（比如把客户、任务、实验结果持久化）。但作者没有把这些表放进应用主库 `openbot.db`，而是单独建了 `Shared/Data/agent-data.db`，并扔进一个**独立的、不能导入 Electron 也没有主库句柄的数据库宿主子进程（database host）**。

**为什么非要这样折腾？三个真实痛点：**

1. **防止 Agent 写一条死循环 SQL 拖死整个应用**：同步 SQLite 驱动一旦陷入笛卡尔积或超重查询，连 Effect 的 Fiber 中断都打不断阻塞中的 C 层调用。把 `agent-data.db` 隔离到独立进程后，监督进程（supervisor）可以直接 `SIGKILL` 杀掉卡死的查询进程，主界面和 `openbot.db` 毫发无损。
2. **保护应用升级迁移不被 Agent 乱建的表炸毁**：`openbot.db` 的每一版数据库迁移都是不可逆的（Non-negotiable 规则：升级前不做全量备份，必须无损兼容所有历史发版 Schema）。如果允许 Agent 在主库里随便 `CREATE TABLE`，应用自身的 Schema 校验、迁移回滚和版本追踪将彻底失控。
3. **用 SQLite 原生 Authorizer 而不是正则去防越权**：以前很多框架靠正则解析大模型写的 SQL 来拦危险语句，极易被注释和语法变体绕过。OpenBot 直接挂载 SQLite 底层 **Authorizer 回调**：所有 Agent 都能读写共享表，但 `openbot_metadata` 记录每张表的建表者（owner），**只有 owner 能 `DROP` / `ALTER` 或改索引与触发器**；同时直接禁止 Agent 创建 `VIEW`（因为 SQLite Authorizer 无法在建视图时提前告知它背后读了哪些表）并禁用手写 `PRAGMA`。

---

### Q7：为什么在服务端与桌面后端全线引入 Effect 4.0.0，却把渲染层、移动端和同步 SQLite 事务明确排除在外？

翻开 `AGENTS.md` 和 `docs/architecture/change-rules.md`，你会看到 OpenBot 在 Electron 主进程、Cloudflare Auth Worker、Site Router、Signal 服务和 `@openbot/team-client` 全部统一使用 **Effect 4.0.0**（`Effect.fn`、`Effect.gen`、`Context.Service`、`Schema.TaggedError`），用于编排复杂异步工作流、类型化错误、信号量保序、资源 Finalizer 回收和取消传播。

**以前纯 `Promise` / `try-catch` 踩了什么坑？** 在一个同时管着 WebRTC 连接、十几种 CLI 子进程、文件句柄、流式响应和超时取消的桌面系统里，裸 `Promise` 最大的问题是**错误类型全部丢失（`catch (e: unknown)`）**以及**取消后资源泄漏（句柄、临时文件、监听器和后台回调没法自动挂钩生命周期）**。Effect 把“预期业务错误”与“意外缺陷/中断”在类型层面彻底分开，并强制将每个资源绑定到获取它的作用域 Finalizer 上。

**为什么偏偏不搞“全栈 All-in Effect”？** 作者非常清醒地划了三条边界：

- **不碰 UI 与移动端原生回调**：SolidJS 的细粒度响应式图和 React Native 回调本来就有成熟的生命周期，强套 Effect 只会多一层无意义的抽象与心智负担；
- **不把同步 SQLite 强包成异步 Effect**：SQLite 本地同步事务本来就是原子且极快的，包进异步调度反而制造“锁跨越微任务让出导致交错”的隐患；
- **禁止“双套接口”**：一个异步服务方法只暴露一个 Effect 操作，绝不为了迁就旧代码同时写一套 Promise 外壳再反手包回 Effect。

---

## 三、云端控制面与网络穿透的演进：百倍扩容是如何被线上事故逼出来的？

![Cloudflare 控制面百倍扩容演进图](./openbot-architecture-and-engineering-qa-assets/02-d1-to-do-evolution.webp)

_图 2：OpenBot 云端控制面演进对比。左侧为 2026-11-27 单主 D1 撞墙现场（Signal 冷重启踢掉 43,877 条连接，24.5k q/min 瞬时击穿 23k q/min 报错 7429 天花板）；右侧为面向 100× 用户的三层卸载方案：Signal 蓝绿无损切换 + Per-Host/Per-User Durable Objects 边缘真相缓存 + 五库围栏分片。_

### Q8：为什么一开始所有控制面数据都放一张 Cloudflare D1 单库，后来却咬牙搬进 `HostState DO` + `AccountLive DO` + 五库分片？

**因为 2026 年 11 月 27 日，生产环境真的撞上了物理天花板。**

早期把账号、登录态、主机注册、成员关系、计费、站点、应用商店全塞进一个 `openbot-auth` D1 数据库是极其正确的选择——开发最快、跨表 `JOIN` 和原子批处理最省心。直到 2026-11-27 的真实生产采样把残酷的账单摊在桌上（见 `docs/architecture/host-state-durable-object.md`）：

- 全站单日查询量达到 **2,690 万次（26.9M/day）**，日常高峰约 **9,000 primary + 6,500 replica q/min**；
- 单个 D1 主库在 **~23,000 q/min** 附近就会开始直接拒绝请求（Cloudflare D1 **Error 7429**）；
- 当天一次 `signal1` 重启，瞬间把 D1 主库轰到了 **24,500 q/min** 并持续 3 分钟，Signal 被迫以 `1013` 踢掉了 **43,877 条连接**！

拆开 26.9M 次日查询一看，**真正把单主库打爆的只有两类高频热路径**：

1. **登录态校验（`auth_sessions JOIN users`）**：**7.9M/day（占 29.4%）**；
2. **按主机维度的凭证/会话/列表读取**：**约 5.0M/day（占 19%）**。

于是 OpenBot 启动了目标支撑 **100 倍用户量** 的三步手术：

- **第一步：给每台主机配一个 SQLite-backed `HostState` Durable Object**（按 `hostId` 路由），接管主机凭证与会话校验热路径，带 `generation` 代际号防慢读回写旧值、`300 ms` 读取超时熔断回退 D1、以及失败自动写 Outbox 60 秒重试。有趣的是，团队在 **2026-12-15 主动回撤了 `v1:listing` 缓存**——因为实测发现主机列表每次去扇出问每个 DO 反而产生额外 RPC 和填充写账单（DO 的 SQLite 行写入按 `$1.00 / 1M` 计费，才是 100× 规模下 `$8,500/月` 账单的大头），不如走 `AccountLive` 推送配合 D1 副本一条 SQL 读完。
- **第二步：给每个用户配一个 `AccountLive` Durable Object 接管 `SESSION_TRUTH`**（2026-12-12 切为生产真源），把占 29.4% 的登录态校验彻底从 D1 搬走。它甚至细抠到了**大洲级物理光速**：团队监控发现南美（圣保罗/里约）约 30% 请求因为 Cloudflare 不在南美/非洲建 DO、对象落在美东，光网络往返就 113–133 ms，于是把 `SESSION_TRUTH_READ_WAIT_MS` 从 150 ms 试降到 50 ms 翻车（58% 误触发了 D1 兜底读）后，果断按实测分位数调到了 `400 ms`，并对 `SA/AF` 大洲单独配置等待阈值。
- **第三步：剥离叶子表做 D1 多库分片**（`openbot-auth` 只留核心 880 q/min，拆出 `openbot-billing`、`openbot-apps`、`openbot-signin`、`openbot-hosts`），把单主库 10× 规模下的流量死死压在 `11,500 q/min` 红线以下。

---

### Q9：一次普普通通的 Signal 进程重启，怎么就演变成了 43,877 条连接的雪崩？后来是怎么做到“零断连热交接”的？

**以前为什么直接重启容器？** 单实例 `remote-api` 走 Docker 端口映射，部署新版本就是 `docker compose restart`，简单粗暴。但在几万条长连接在线时，冷重启等于在同一秒把所有桌面主机、手机客户端和 Slack/Discord/Telegram 入口全踢下线，大家在同一秒重连、同时向 Auth Worker 索要新票据，瞬间把 D1 打出 7429。

于是 `docs/architecture/signal-restart.md` 诞生了一套媲美电信级网关的 **Blue/Green 零缝隙热交接（`slots` 布局）**：

1. **宿主机体检门禁（吃过血亏才加的）**：2026-12-04 美国宿主机 CPU Steal 飙到 47%，新槽位在重连洪峰下卡死 50 秒导致双槽断联、868 个会话报 `auth_unavailable`。现在交接脚本启动前先测 5 秒宿主机 CPU，只要 **CPU Steal > 10%** 或 1 分钟负载超核数，直接拒绝启动热切换。
2. **`SO_REUSEPORT` 双槽并行 + 8 ms 分片密封快照**：新槽位（如 `green`）先不对外监听，通过 loopback 端口向旧槽位（`blue`）发起 `/handoff/join`；旧槽位把约 40 MB 的撤销清单、信任恢复令牌（不含任何明文密钥）按 **8 ms 时间片** 逐步 HMAC-SHA256 密封并流式传输给新槽位——之所以切片，是因为在 4 核线上机（而不是笔记本电脑的 300 ms 幻觉里）同步打包和验签要耗时 4–5 秒，会把旧槽位心跳卡超时。
3. **双波次限速排空 + 背压暂停**：旧槽位收到 `SIGTERM` 后停止接收新连接，同时启动两条互不阻塞的排空波次：
   - **入口连接（Ingress）限速 `10 条/秒` 温和排空**：因为 2026-11-29 实测 45 秒内关掉 5,800 条入口连接曾把 D1 从 4.7k 拉爆到 13.5k q/min；压到 `10/s` 后 D1 增量被钉死在 **< 3k q/min**。
   - **主机与客户端成对按 90 秒波次关闭（Close Code `1012`）**：客户端带着已在快照中同步给新槽位的 resume token 重连新槽位，**新槽位本地直接验通，0 次 D1 查询**！而且每发一波前都会检测新槽位心跳，一旦新槽位响应超过 1 秒，旧槽位立刻自动暂停排空（最长累计背压 120 秒）。

---

### Q10：同样是拆 D1 数据库，为什么 `openbot-apps` 要写一整套“五态围栏 + 双向 Outbox”，而 `openbot-signin` 却连历史数据都不迁？

这是最能体现“用业务物理特性换极致简单”的架构决策（见 `docs/architecture/main-d1-split-plan.md`）：

- **`openbot-apps`（站点 + 应用商店，16 张表）装的是永久状态**：历史站点部署记录、已上架技能与模板不能丢。所以必须采用跟计费库 `openbot-billing` 同款的**五态状态机（`off → shadow → compare → read → write`）**：先在主库挂触发器把变更抄进 Outbox，定时回填并连续 7 天做抽样比对（`compare`），切写时靠 `BEFORE` 触发器“关主库围栏（fence）”、排干 Outbox、做全表行数与键和校验，再原子切换真相指针；同时在 `APPS_DB` 挂反向 Outbox，随时支持无损回滚到主库。
- **`openbot-signin`（邮箱登录验证码 + 限流窗口，仅 2 张表）装的是短命状态**：验证码最多活 **60 分钟**，限流窗口只有 **15 分钟**！作者直接拍板：**零回填、零 Outbox、零围栏**。切到 `write` 模式后，新验证码写新库，校验时先查新库再查老库，限流计数把两库相加；**熬过 30–60 分钟等老库数据自然过期排干，关掉老库读取开关就大功告成了**。
- **为什么某些表坚决不拆？** 比如 `remote_auth_events`（53 q/min）和聊天路由表（75 q/min），因为它们跟成员变更、主人转移在同一个主库原子事务批里，硬拆会打破 Outbox 的强一致性保证；不如在前置加一个 30–60 秒的 Workers Cache API（`SIGNAL_ROUTE_CACHE`），成本低十倍。

---

### Q11：一个看似简单的 MCP OAuth 登录回调，为什么硬生生演变成了一套“四级自动退避状态机”？

如果你写过桌面端 OAuth，多半觉得“注册个自定义协议 `myapp://auth` 或起个 `localhost` 端口监听不就完了吗？”打开 `docs/main-process-design-notes.md`，你会看到真实互联网有多脏：

1. **第一级：`127.0.0.1:<随机空闲端口>`（RFC 8252 回环）**。为什么不再默认用 `openbot://mcp-auth`？因为 **Canva** 在动态客户端注册（RFC 7591）阶段欣然接受 `openbot://`，却在用户真正打开 `/authorize` 页面时冷冷甩出一句 `Invalid redirect URI`，且页面停在第三方域，OpenBot 根本看不见报错原因。
2. **第二级：同监听器的 `localhost:<同端口>`**。为什么 `127.0.0.1` 还不够？因为部分 MCP 授权服务严格按规范只认 `localhost` 字面量（`#5584`），更有甚者某些企业防火墙会在浏览器里直接拦截带 `127.0.0.1` 的授权跳转（`#6149`）。于是 OpenBot 只要检测到上一次打开浏览器却超时/取消无回调，下次重试就自动切换成同一个本地监听器的另一副名字。
3. **第三级：回退 `openbot://mcp-auth` 深链**。有些严格防火墙把 `127.0.0.1` 和 `localhost` 两个回环全封了（`#7230`）；而 **Octoparse** 更奇葩，它把回环回调塞进一个隐藏 `iframe` 里，直接被 Chrome/Edge 安全策略拦截（`#19918`），因此被列入专属名单，第一次 `127.0.0.1` 失败后直接跳过 `localhost` 走深链。
4. **第四级：云端托管中继 `https://openbot.run/oauth/mcp-callback`**。终极 BOSS 是 **TradingView**（`#16846`）：它的防火墙对 `127.0.0.1` 和 `localhost` 直接返回 `403`，注册接口又明文拒绝 `openbot://`！本地三条路全被堵死，OpenBot 只好为这类站点特设 `RELAY_RETURN_MCP_SERVERS` 白名单，经由官网 HTTPS 回调页在内存中把授权码转交回本地或远程客户端（不落盘、不打日志）。此外，如果用户不耐烦连点两次“Sign in”，OpenBot **绝不作废第一次的 `state` 和 PKCE 校验器**（`#10323`），两个页面各自独立生效，用户先填完哪个哪个赢，彻底消灭“输完密码却报 state 过期”的经典抓狂体验。

---

## 四、实验思路、性能实测与五层资源治理：如何把“慢和漏”量化并清零？

![OpenBot 五层内存、SQLite 与缓存 ROI 治理架构](./openbot-architecture-and-engineering-qa-assets/03-five-layer-resource-governance.webp)

_图 3：OpenBot `v0.90 → v0.96.4` 五层全栈资源治理防御图。左侧砖红色列标注线上真实暴露的根因病灶，右侧青绿色列标注对应 PR 的结构级解法与实测落点，覆盖从入口解码到操作系统临时目录的完整生命周期。_

### Q12：OpenBot 团队自己是怎么做“实验思路与性能验证”的？为什么仓库里几乎禁止写普通单元测试？

看 `AGENTS.md` 的 `Tests` 一节，第一句话就非常反主流：**“Use E2E tests only. Do not add unit tests.”（只用真实端到端测试，不要写普通单元测试！）** 只有四个“受保护红区”允许写 Vitest 单测：不可逆的数据库迁移、渲染到主进程的信任边界、密钥脱敏、以及 Lint/UI 静态规则夹具。

**为什么不按教科书追求 90% 单元测试覆盖率？** 在 AI 辅助高频迭代（日均上百 PR）的仓库里，大量 Mock 出来的单元测试既测不出真实 IPC/SQLite/CDP/WebRTC 交互故障，又在每次重构时疯狂碎裂，沦为拖慢演进的“测试泥潭”。相反，OpenBot 的实验方法论高度聚焦**“可复现的真实链路基准 + 生产观测先于拍脑袋”**：

1. **先造测量仪器，再动手术**：例如在优化 SQLite（`#31472`）前，先写 `scripts/sqlite-profile.ts` 与 `scripts/sqlite-operations-e2e.ts --benchmark`（`docs/sqlite-performance.md`），用 `4,096` 条消息、`2,048` 个定时触发器、`256` 条记忆、`50,000` 条删除 ID 构造合成大库，在两个 Git 版本间交替跑 4 轮（每操作 124 次采样）取中位数和 P95，并强制核验全部 1,047 个 SQL 调用点均被覆盖；优化前端流式卡顿（`#30390`）前，先造 `perf:long-transcript` 压测脚本量化 200/400/800 条消息的脚本耗时和掉帧数。
2. **改缓存策略前先做“影子实验（Shadow Observation）”**：在 `#36169` 里，生产数据显示 74% 的会话检查都是缓存未命中（约 1,350 次/分）。团队没有盲目把 TTL 从 10 分钟拍脑袋拉长到 1 小时，而是**让条目在内存多待 60 分钟，但超过 10 分钟照常拒用、只统计“这次未命中的条目到底过期了多久”**——用真实年龄直方图算准收益曲线后才敢改线上策略。
3. **跨库重构必走 `compare` 双跑对账**：无论是 `AccountLive` 会话真源还是 `openbot-apps` 分库，都必须经过 7–14 天抽样对账，确认 `diff == 0` 才允许切主。

---

### Q13：Electron 底层 C++ 的无痕 `Session` 压根不释放内存，OpenBot 是怎么把“长跑必漏”关进笼子里的？

长期在服务器或 Mac 上挂着跑几周的桌面端 Agent，最致命的不是突然崩溃，而是**慢性内存泄漏与入口瞬时尖峰**。OpenBot 在 `v0.90 → v0.96.4` 总结出两条极其硬核的铁律：

1. **底层黑盒释放不掉，就建“洗白复用池”**：Electron 底层 Chromium 的 `Session` 对象一旦创建就永不回收，每开一个无痕标签页、登录窗或人工接管窗，就会永久钉死约 `~1 MB` 内存。与其指望上游修 C++ 生命周期，`#38006` 直接在 `src/backend/private-session-pool.ts` 写了一个**私密会话复用池**：窗口关闭后，先彻底擦除该会话的全部 Cookie、本地存储、缓存、HTTP 认证、TLS Ticket 和连接（若有未完成下载则等待下载完再擦；任何一步擦除失败或仍有页面存活就永久废弃不复用），洗白后塞回池子里给下一个无痕窗口借用——把“随运行天数线性爆炸的泄漏”强行封顶为几个固定槽位。
2. **源头截流，绝不把大象请进客厅再减肥**：
   - **图片解码器入口限幅（`#37807`）**：以前手机发一张超 1 MB 的 JPEG/HEIC 大图，是先按几千万像素全尺寸解码成未压缩位图撑爆内存，再缩放到 `2048 px`；现在直接把 `2048 px` 上限塞给底层解码器，从源头砍掉瞬时内存峰值。
   - **长回复流式脱敏只留短尾巴（`#31160`）**：以前为了防止流式输出时密钥正好被切成两半漏脱敏，缓冲区保留了多份历史字符串；改为 `ReplyMask` 只缓存可能跨块截断的短尾部窗口，实测 **12.8 万字长回复跑完内存残留 `< 1 MiB`**。
   - **防卡死页面直接 `SIGKILL`（`#36695`）**：以前遇到无响应的浏览器页面会触发强制崩溃流程，顺带写一大堆 Crash Dump 拖慢宿主；现在直接向该页面进程发 `SIGKILL`，干净利落重启新进程。

---

### Q14：面对 `1.9 GB` 超大对话导入直接 OOM、`24.8 GB` 大库自检卡死 34 分钟，为什么作者宁愿让后台变慢 10 倍？

在 `#36695`、`#36857` 和 `#36157` 这组 SQLite 攻坚 PR 里，藏着三个极反直觉但含金量拉满的存储工程解法：

1. **用“后台总耗时拉长 10 倍”换“前台零卡顿与低堆水位”**：以前导入一个 `1.9 GB` 的 Codex/Claude 超大回合时，`compactImportedTurn` 在同一个事务里执行 `.all()` 把全回合文本一口气拉进 V8 堆，直接 `JavaScript heap out of memory` 崩盘；更惨的是崩溃回滚了“已导入”标记，下次启动继续死循环重导又崩（`#33501`）。`#36857` 改成**先提交“已导入”标记，再按 `≤ 256 行 / 4 MB / 15 ms` 切成微事务逐步清理，每片之间主动 `yield` 让出主线程**。结果：一个 `0.2 GB` 数据库的后台整理总时间从 `3.2 s` 故意拉长到了 `30 s`，但主进程最长阻塞从 **`190 ms` 暴跌至 `57.6 ms`（-69.7%）**，且能在 **`160 MB` 小堆里稳过超大回合导入**！
2. **为什么不把清理全推迟到导入结束再统一做？** 团队此前在被关闭的 `#34504` 里踩过坑：如果把清理留到全部导入结束，整轮 50 个回合会把 `openbot.db` 磁盘体积瞬间吹胖一大圈；坚持**单回合内紧跟微切片清理**，SQLite 就能把刚腾出来的空闲页原地复用给下一回合，实测 50 个回合跑完库文件只涨了 `3.4 MiB`。
3. **大库启动前先算一笔内存账，用顺序预读把 34 分钟压到 1 秒级（`#36157`）**：异常关机后 SQLite 的 `PRAGMA quick_check` 需要按 B-Tree 顺序随机读大量 `4 KB` 小页，在繁忙云盘上检查一个 `24.8 GB` 数据库足足让服务器离线了 **34 分钟**！解法堪称拍案叫绝：启动检查子进程先测一下——**如果数据库体积小于当前系统空闲内存的 80%**，就先以只读方式从头到尾顺序扫一遍文件把它塞进操作系统 Page Cache，再跑 `quick_check`。在限速 1,500 IOPS 的测试盘上，检查 `422 MB` 数据库的耗时从 **`54.8 s`（81,190 次磁盘读）骤降至 `1.0–1.1 s`（355–529 次磁盘读）**！同时为了避免 POSIX 下关闭第二个文件描述符意外释放主进程的 SQLite 锁，预读被严格放在独立检查进程里执行。

---

### Q15：为什么大模型 Prompt Cache 和业务缓存都不能“无脑全开”？（如何算清缓存的 ROI？）

很多团队做优化喜欢“万物皆可加缓存”，但 OpenBot 用两记实测数据给盲目缓存泼了冷水：

1. **单次旁路 LLM 检查果断关掉 Prompt Caching（`#37960`）**：每次主对话结束，OpenBot 会派一个小模型做一次“任务是否真的完成”的旁路检查（Finish Check）。排查发现，这种检查每次都是新开上下文只问一句就关，根本没有第二轮复用，结果白白给模型厂商交了 **1.25×–2× 的提示词缓存写入溢价**！于是团队给 Claude 的单次旁路调用显式加上 `DISABLE_PROMPT_CACHING`（保留多轮会议、搜索的缓存），同时剔除 Codex 纯文本旁路请求里用不上的技能列表与权限文本，把单次检查平均输入从 **`4,671` 压到 `3,733 tokens`（-20.1%）**，并将误触发多余续写回合从 `8/84`（Claude）和 `10/84`（Codex）压降到 `0/84` 和 `1/84`。
2. **低频键不要自己单开缓存，去“蹭”高频键的热值（`#36282`）**：客户端平时绝大多数请求都带短期 `access_token`，只有每 48 分钟换票时才带一次 `session_token`。以前两个 Key 各自独立缓存，导致 48 分钟才露面一次的 `session_token` 永远过期，独自贡献了全站大量 `AccountLive` 穿透读取！现在只要校验出 `token_hash` 与归属用户一致，就直接借用高频 `session` 键的热缓存，零风险砍掉大批穿透。

---

### Q16：为什么 800 条消息的流式聊天能让网页卡死 32 秒？还有 Linux `/tmp` 的 `systemd-oomd` 死循环是怎么破案的？

这两个都是极具迷惑性的“跨层暗坑”：

1. **响应式框架里隐蔽的 $O(N^2)$ 依赖爆炸（`#30390`）**：在 `@solidjs/signals` 里，聊天投影（`createProjection`）原本直接读取每条消息与行 Memo，导致整个投影挂上了与消息总数 $N$ 成正比的依赖边；每流式吐出 1 个新 Token，投影字段读取触发 `pullFamily -> feeds` 遍历全部 $N$ 条历史依赖，整轮回复变成 $O(N^2)$！实测 800 条消息下吐 100 个 Token 要消耗 **32.06 秒脚本时间**、产生 **99 帧超 50 ms 卡顿**。修法只有几行：把消息列表先收口进单个 `createMemo`，让投影只订阅这一个源头，按 `id` 增量更新当前流式行——脚本耗时瞬间从 **`32,055 ms` 掉到 `1,492 ms`（-95.3%）**，卡顿帧从 99 帧降到 2 帧。类似地，`#39596` 把流式渲染 60 KB HTML 块从 **`6.5 s` 压到 `54 ms`（-99.2%）**，把 100 行表格流式渲染从 **`10.2 s` 压到 `0.9 s`**。
2. **操作系统“假磁盘、真内存”的 OOM 重启死循环（`#36490`）**：多台托管云主机反复被 `systemd-oomd` 杀掉，重启几分钟后又被杀，查业务代码却找不到内存泄漏。最后破案：现代 Linux（Ubuntu 26.04）默认把 `/tmp` 挂载在 **`tmpfs`（内存 + zram 交换区）** 上。Agent 跑命令留下的大临时文件写进 `/tmp` 吃光了内存，`systemd-oomd` 杀掉了 OpenBot 主进程——**但杀进程根本不会删 `/tmp` 里的文件**！内存依然满着，重启几分钟后继续被杀。把托管主机环境变量 `TMPDIR` 显式指向真正落盘的 `/var/tmp`，一招斩断死循环。
3. **进程按压休眠与按需拆盘（`#36740`、`#22235`、`#31160`）**：把常驻主进程的 18 国语言包拆到磁盘 `out/main/languages/` 按需只读当前语种，主进程启动私有内存直接从 **`434 MB` 降至 `360 MB`（-17.1%）**；未使用的 Provider CLI 1 分钟闲置即停（下次 0.4 s 无感拉起），搜索子进程 10 分钟闲置即停（下次 302 ms 拉起），OpenCode 按目录启动的 MCP 副本从 60 分钟闲置缩到 **10 分钟卸载**（解决 27 个目录副本白占 3.2 GB 内存的问题），桌面低内存时后台标签页 5 分钟急休眠。

![OpenBot 实测优化降幅与 D1 日流量结构](./openbot-architecture-and-engineering-qa-assets/04-verified-benchmarks.webp)

_图 4：实证数据双联图。（a）基于 `openbot-hub/openbot` 合并 PR 原始基准测试绘制的 13 项关键耗时、内存、Token 与流量降幅（范围 `-17.1%` 至 `-99.4%`，统一按子系统着色）；（b）2026-11-27 生产采样单日 `26.9M` 次 D1 查询构成，直观解释了为何必须先用 `AccountLive` 与 `HostState` DO 卸载占比最高的 `29.4%` 登录态与主机热读。_

下表汇集了 `v0.90 → v0.96.4` 最具代表性的核验基准，便于按需检索对应 PR：

| 优化领域                 | 对应 PR                                                     | 优化前基准 |   优化后基准 |         降幅 / 倍率 | 核心机制                                        |
| ------------------------ | ----------------------------------------------------------- | ---------: | -----------: | ------------------: | ----------------------------------------------- |
| 消息搜索延迟             | [#39596](https://github.com/openbot-hub/openbot/pull/39596) |    `77 ms` |    `0.44 ms` |   `-99.4%` (`175×`) | 新建专用搜索索引                                |
| 启动中断回复恢复         | [#39596](https://github.com/openbot-hub/openbot/pull/39596) |   `485 ms` |       `3 ms` |   `-99.4%` (`162×`) | 迁移 `0089` 部分索引 `thread_messages_recovery` |
| 60 KB HTML 块流式渲染    | [#39596](https://github.com/openbot-hub/openbot/pull/39596) |    `6.5 s` |      `54 ms` |   `-99.2%` (`120×`) | 渲染与样式重排收敛                              |
| 422 MB 数据库冷盘自检    | [#36157](https://github.com/openbot-hub/openbot/pull/36157) |   `54.8 s` |  `1.0–1.1 s` |   `-98.1%` (`~52×`) | 空闲内存 `<80%` 先顺序预读热 Page Cache         |
| 记忆分页 SQLite 读取     | [#31472](https://github.com/openbot-hub/openbot/pull/31472) |  `9.62 ms` |    `0.24 ms` |    `-97.5%` (`40×`) | 51 次 N+1 查询合并为单条索引查询                |
| 下一次定时任务检索       | [#31472](https://github.com/openbot-hub/openbot/pull/31472) |  `2.07 ms` |  `0.0057 ms` |   `-99.7%` (`363×`) | 到期时间索引 + SQLite 内置 owner 过滤           |
| 远程主机线程同步流量     | [#39596](https://github.com/openbot-hub/openbot/pull/39596) |   `749 KB` |      `24 KB` |    `-96.8%` (`31×`) | Team API 协议 v10 线程增量变更同步              |
| 800 消息流式渲染脚本耗时 | [#30390](https://github.com/openbot-hub/openbot/pull/30390) |  `32.06 s` |     `1.49 s` |  `-95.3%` (`21.5×`) | `createMemo` 收口消除 $O(N^2)$ 投影扫描         |
| 151 版历史 Schema 校验   | [#39892](https://github.com/openbot-hub/openbot/pull/39892) |  `165.6 s` | `9.3–11.9 s` | `-93.6%` (`14–18×`) | 仅 `git cat-file` 抓依赖文件 + 单进程内存库     |
| 邮件线程缓存落盘内存     | [#39596](https://github.com/openbot-hub/openbot/pull/39596) |   `316 MB` |      `46 MB` |            `-85.4%` | 拆分为按哈希命名的独立加密线程文件              |
| 增量 TypeScript 检查内存 | [#38093](https://github.com/openbot-hub/openbot/pull/38093) |   `3.5 GB` |     `0.9 GB` |            `-74.3%` | 声明签名缓存 + 单检查器 Go 序                   |
| 主进程数据库清理最长阻塞 | [#36695](https://github.com/openbot-hub/openbot/pull/36695) |   `190 ms` |    `57.6 ms` |            `-69.7%` | 15 ms 微切片提交并主动让出事件循环              |
| 单次旁路检查输入 Token   | [#37960](https://github.com/openbot-hub/openbot/pull/37960) |    `4,671` |      `3,733` |            `-20.1%` | 裁剪无用工具列表 + 关闭无效 Prompt Cache        |
| 主进程启动私有内存       | [#36740](https://github.com/openbot-hub/openbot/pull/36740) |   `434 MB` |     `360 MB` |            `-17.1%` | 18 国语言包拆盘按需读取                         |

---

## 五、40,000+ PR 时代的 AI 协作工程治理：如何管住“写得比人快十倍”的代码库？

翻看 OpenBot 最近几个版本的 Release Notes，你会注意到一种极具未来感的开发密度：创始人 Norbert Bodziony 与自动化工程代理（如 `@Sniezka1927`）及多款前沿编码模型一起，一天就能推进几十上百个外科手术式 PR。在这种速度下，传统人类团队的研发规范会瞬间瓦解。最后两个问题，看它如何改造研发基建本身。

### Q17：仓库里竟然明文规定“严禁写任何代码注释”且全员用 ASD-STE100 简化英语，这不是反直觉吗？

打开 `AGENTS.md`，有两条规定几乎能让传统软件工程师下巴掉地上：

1. **零代码注释铁律（Never add comments）**：禁止在代码和配置文件里写任何行注释、块注释、JSDoc/TSDoc、JSX、HTML、CSS、SQL、YAML 或 Shell 注释（仅豁免 License 头、Shebang、`@ts-expect-error` 等工具必需标记），甚至要求“改到哪一行就把那一行的旧注释顺手删掉”。
2. **全仓库采用 ASD-STE100 简化技术英语**（航空航天维修手册用的受控英语标准）：所有文档、Commit、PR 描述、报错与评审意见必须极致精简、消除一词多义。

**以前放任写注释和自由文风踩了什么坑？** 在重度使用 Coding Agent 协作的超大仓库里，**大模型最爱干的事就是给显而易见的代码写满“废话注释（AI Slop）”，而且改逻辑时永远忘改旧注释**。过期注释不仅污染上下文窗口，还会误导下一轮来读代码的 Agent 做出错误修改。OpenBot 的做法非常决绝：

- **“做什么”** 必须完全靠命名、类型和短函数自解释，并配合仓库自研的 **Biome GritQL 反垃圾插件（`tools/biome/anti-slop`）** 自动拦截；
- **“为什么这样做”** 统一写进 Commit 信息、PR 说明和 `docs/` 架构文档——这也是为什么本文能从 `docs/` 里挖出那么多精确到日期、机器核数与失败原因的一手“破案记录”。

---

### Q18：同时开十几个 Git Worktree 让多 Agent 并行干活时，为什么端口总撞车、电脑 CPU 直接起飞？

当你只开一个仓库窗口开发时，`localhost:5173` 和全量 `tsc` 完全够用。但当你同时拉起十几个 Git Worktree 让不同 Agent 并行改代码、跑测试、启 Dev Electron 时，灾难接踵而至：

1. **端口检查与绑定之间的竞态（TOCTOU）**：两个并行启动的 Dev Runner 同时探测到 `5173` 空闲，几秒后一起去绑 `5173` 和默认 `OpenBot Dev` Profile，双双撞车。OpenBot（`docs/architecture/change-rules.md`）造了一套机器级**代际原子锁（generation lock）**：抢锁不是抢固定路径，而是用操作系统原子独占创建下一个递增编号文件，释放时用原子 `rename` 写入释放标记而非 `unlink`，彻底杜绝“删锁后旧计划拿到重复编号”；并且所有注册记录用“Worktree 路径 + 启动时间戳”联合校验身份（因为 OS 会复用 PID！），且严禁 `pkill -f electron` 误杀隔壁 Worktree。
2. **多 Worktree 并发类型检查拖垮整台机器（`#38093`）**：以前 `tsrs 0.16` 每次改一行函数体都要用 4 线程把整个项目重查一遍，多个 Worktree 叠加直接把宿主机跑爆。`#38093` 改成**缓存每个文件的声明签名（只重查受影响文件）+ 单线程 Go 检查顺序 + 每 4 个 CPU 核心共享 1 个 SQLite 槽位锁**（进程被 `SIGKILL` 时 OS 自动释放锁），在 12 核 Mac 上把改动单个函数体时的类型检查内存从 **`2.5–3.5 GB` 压到 `0.9 GB`**，CPU 时间从 `9–12.5 CPU-s` 压到 **`1.7 CPU-s`**，同时在 `AGENTS.md` 明文禁止在本地跑全仓检查，把全量构建与测试统统交给 CI 分片（`#39892` 顺手把 151 版历史 Schema 校验从 `165.6 s` 砍到 `9.3–11.9 s`）。

---

## 沉淀给自己的 5 条可迁移工程方法论

读完 OpenBot 这 18 个架构切片，真正最值得抄进自己未来项目里的，不是某段 Electron 或 Cloudflare 代码，而是这 5 条跨越语言和框架的底层工程直觉：

1. **把“真相源”和“派生投影”的物理边界画死**：数据主权归谁、谁只做只读缓存、谁能写哪张表，必须在架构第一天就用目录与静态检查锁死（而不是靠口头约定）。本地 `openbot.db` vs 云端元数据、应用库 vs Agent 独立进程库、Host 解码器 vs Preload 解码器，本质都是同一条原则。
2. **底层黑盒治不了就设硬边界池，大对象入堆前必先降维**：遇到 C++ 扩展不释放内存，就做洗白复用池封顶槽位；遇到大图、大压缩包、大 JSON、大 SQLite 事务，绝不放进内存后再处理，而是在解码器入口限幅、流式解单文件、按时间片/字节片微事务提交。
3. **一切缓存与优化先算 ROI，先上影子观测再拍板**：没有二次复用的单次 LLM 调用要果断关掉 Prompt Cache；调大缓存 TTL 前先留影子窗口统计真实未命中年龄；搬进 Durable Object 前先算清楚写入行数的单价账单（及时回撤负收益缓存）。
4. **用“渐进可回滚状态机”代替“祈祷式大迁徙”**：从 `off → shadow → compare → read → write` 的数据库切换，到 `SO_REUSEPORT` 限速双波次排空，再到短命数据直接自然排干——好的架构演进永远给每一步留好无损撤退键。
5. **在 AI 高频写代码时代，把纪律从“靠人自觉”变成“靠工具硬拦”**：用真实 E2E + 基准数据代替脆弱 Mock 单测，用 `noRestrictedImports` / GritQL / 类型全覆盖把架构红线写进编译器，把“为什么改”沉淀进文档而不是散落在容易腐烂的代码注释里。

---

## 一页纸：OpenBot 架构选型与排雷速查卡

| 你的使用或学习诉求                  | 结论与建议             | 必须提前盯紧的边界 / 风险                                                           |
| ----------------------------------- | ---------------------- | ----------------------------------------------------------------------------------- |
| **个人打造本地多 Agent 工作台**     | **强烈推荐上车**       | 默认 Agent 为 Full Access，高危任务务必切为 `Workspace only` 或 `Ask first`         |
| **学习生产级 Agent / 全栈工程架构** | **极佳一手教材**       | 重点精读 `docs/main-process-design-notes.md` 与 `docs/architecture/` 的事故复盘文档 |
| **企业集成或基于源码做商业 SaaS**   | **谨慎评估协议**       | 仓库采用 `PolyForm Noncommercial 1.0.0`，商用须联系官方获取商业许可                 |
| **自托管 VPS 长期挂机跑多 Agent**   | **注意 OS 与内存卫生** | 确保 `TMPDIR` 不落在 `tmpfs` 内存盘；升级至 `v0.95+` 获取会话池与微切片清理         |
| **接入多机协同与手机远程操控**      | **配合内网直连更佳**   | 远程走 Signal/WebRTC E2EE；弱网或代理环境注意放行直连规则避免绕路中继               |

---

## 一手信源核对清单

本文所有结构与实测结论均直接对照以下公开仓库文档与合并 PR 核验：

- **仓库主页与发版记录**：[openbot-hub/openbot](https://github.com/openbot-hub/openbot) · [Release v0.96.4 (2026-12-25)](https://github.com/openbot-hub/openbot/releases/tag/v0.96.4) · [LICENSE (PolyForm Noncommercial 1.0.0)](https://github.com/openbot-hub/openbot/blob/main/LICENSE)
- **顶层约束与工程纪律**：[AGENTS.md](https://github.com/openbot-hub/openbot/blob/main/AGENTS.md) · [docs/ARCHITECTURE.md](https://github.com/openbot-hub/openbot/blob/main/docs/ARCHITECTURE.md) · [docs/glossary.md](https://github.com/openbot-hub/openbot/blob/main/docs/glossary.md)
- **主进程边界与踩坑设计笔记**：[docs/main-process-design-notes.md](https://github.com/openbot-hub/openbot/blob/main/docs/main-process-design-notes.md) · [docs/architecture/structure.md](https://github.com/openbot-hub/openbot/blob/main/docs/architecture/structure.md) · [docs/architecture/change-rules.md](https://github.com/openbot-hub/openbot/blob/main/docs/architecture/change-rules.md)
- **云端百倍扩容与零断连演进**：[docs/architecture/host-state-durable-object.md](https://github.com/openbot-hub/openbot/blob/main/docs/architecture/host-state-durable-object.md) · [docs/architecture/session-truth.md](https://github.com/openbot-hub/openbot/blob/main/docs/architecture/session-truth.md) · [docs/architecture/main-d1-split-plan.md](https://github.com/openbot-hub/openbot/blob/main/docs/architecture/main-d1-split-plan.md) · [docs/architecture/signal-restart.md](https://github.com/openbot-hub/openbot/blob/main/docs/architecture/signal-restart.md) · [docs/architecture/signal-route-cache.md](https://github.com/openbot-hub/openbot/blob/main/docs/architecture/signal-route-cache.md) · [docs/architecture/hosted-server-d1-cuts.md](https://github.com/openbot-hub/openbot/blob/main/docs/architecture/hosted-server-d1-cuts.md)
- **子系统架构与存储压测**：[docs/architecture/providers.md](https://github.com/openbot-hub/openbot/blob/main/docs/architecture/providers.md) · [docs/architecture/browser.md](https://github.com/openbot-hub/openbot/blob/main/docs/architecture/browser.md) · [docs/architecture/agents.md](https://github.com/openbot-hub/openbot/blob/main/docs/architecture/agents.md) · [docs/sqlite-performance.md](https://github.com/openbot-hub/openbot/blob/main/docs/sqlite-performance.md)
- **关键实测优化 PR**：[#30390](https://github.com/openbot-hub/openbot/pull/30390) · [#31160](https://github.com/openbot-hub/openbot/pull/31160) · [#31472](https://github.com/openbot-hub/openbot/pull/31472) · [#22235](https://github.com/openbot-hub/openbot/pull/22235) · [#36157](https://github.com/openbot-hub/openbot/pull/36157) · [#36169](https://github.com/openbot-hub/openbot/pull/36169) · [#36282](https://github.com/openbot-hub/openbot/pull/36282) · [#36490](https://github.com/openbot-hub/openbot/pull/36490) · [#36695](https://github.com/openbot-hub/openbot/pull/36695) · [#36740](https://github.com/openbot-hub/openbot/pull/36740) · [#36857](https://github.com/openbot-hub/openbot/pull/36857) · [#37807](https://github.com/openbot-hub/openbot/pull/37807) · [#37960](https://github.com/openbot-hub/openbot/pull/37960) · [#38006](https://github.com/openbot-hub/openbot/pull/38006) · [#38093](https://github.com/openbot-hub/openbot/pull/38093) · [#39596](https://github.com/openbot-hub/openbot/pull/39596) · [#39892](https://github.com/openbot-hub/openbot/pull/39892)
