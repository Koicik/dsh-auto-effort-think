# dsh-auto-effort-think

**Local-first, rule-based automatic reasoning effort for DeepSeek Harness, clamped to the model's declared vocabulary.**

本地规则判定的推理强度（思考档位）自动分配插件。不发送额外的评判请求，难度由本地规则依据最近一条用户文本分类，再钳位到模型自己声明的档位词表上。

## 特性

- **本地规则判级**：不调用额外的 judge / 评分模型，难度由本地正则规则与文本长度判定。
- **档位钳位**：每个最终下发的档位都来自模型声明的词表；模型未声明推理档位时，请求原样保留、不做改动。
- **关闭思考档（`off`）**：寒暄类短句（你好/谢谢/收到/ok）直接下发 `off`，不产生推理内容，延迟最低。
- **编程意图地板**：函数、脚本、正则、算法、实现、报错等代码类问句至少 `high`，避免短编程题落到 `low`。
- **显式选择透传**：用户在选择器里明确挑的具体档位原样放行，不会被覆盖。
- **子代理继承**：子代理会话显式选的档位保持不动；子代理如果也挂在「自动」上，落到模型默认档，不会被写空（模型一旦声明 `off`，写空的请求会被网关当成「关闭思考」）。
- **廉价调用降档**：Harness 自身发起的廉价调用（会话标题、上下文压缩、自动回顾、时间线报告、翻译）可降到指定低档位。
- **本地偏好学习**：在自动档下，依据本机历史样本（同一类提问被重发的比例）做至多一档的保守上调；样本只存本机、可清空，不联网、不调用外部模型。
- **工具调用泄漏修复**：模型先写正文、再把 `<tool_call>` 块接到后面时，某些提示式解析器会漏掉整块，整段 XML 落进正文。插件在官方 `llm/stream` 瀑布上把这种块重新发成真的工具调用，并把它从正文里裁掉；对于不声明任何工具的辅助调用（标题、压缩、时间线报告、摘要），改为把包裹剥掉、只把里面那段完整 JSON 交出去。
- **内置设置面板**：插件行配置与设置面板两处同一命名空间，改动即时生效，无需重启。

## 工作原理

插件只包裹 LLM 适配器注册表，在「能看到 provider 最终收到哪些选项」的适配器接缝上做两层处理：

1. **decorate**：在模型元数据的档位列表末尾补一个 `auto` 掩码，让宿主选择器提供 Auto 选项并通过宿主校验；本插件会在适配器见到请求前把它解析掉。
2. **translate**：在请求下发前，按本地规则把 `auto`（或未设置）解析为一个具体档位，再钳位到模型词表。

模型不携带推理词表、用户已显式选档、或当前属于子代理会话时，请求都不被改写。

## 安装

经 DSH 插件管理界面添加（npm 包 / Git 仓库 / 本地目录），或由 `cordis.patch.yml` 挂载进 profile。本包声明了 `dsh.bundle.patch`，可被 `dsh plugin add` 安装。

## 兼容性

| 项 | 要求 |
| --- | --- |
| DSH 运行时 | `>=0.4.0-alpha.2`（`package.json` 的 `engines.dsh`），作者本机实测版本即 **DeepSeek Harness 0.4.0-alpha.2** |
| Node | `>=20` |
| 宿主块 | `@deepseek-ai/dsh-client-locale`、`-ui-layout`、`-ui-plugin-manager`、`-ui-settings` |

DSH 0.4.0 目前是预发布版（`alpha.x`），加载器对 `engines.dsh` 的判定会把预发布版本纳入比较：低于声明的版本会被拒绝加载，需要的话用 `dsh plugin allow-version <package@version> --dsh-version <runtime> --accept-risk` 做精确版本豁免。DSH 升级到新的 `0.4.0-alpha.x` 后不需要改动本包；如果跳到 `0.5.x` 这类新 tuple，请把 `engines.dsh` 一并放宽后再安装。

## 配置项

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `enabled` | boolean | `true` | 本地思考强度策略总开关。关闭后所有请求原样放行。 |
| `auxDowngrade` | boolean | `true` | 是否把 Harness 自身的廉价调用降到 `auxLevel`。 |
| `auxPurposes` | string[] | `["session-title", "compaction", "auto-review", "timeline-report", "translation"]` | 视为廉价调用的请求目的（purpose）列表。 |
| `auxLevel` | string | `"off"` | 廉价调用使用的档位，按模型词表钳位；模型未声明 `off` 时自动退到最低档。 |
| `trace` | boolean | `false` | 调试开关。开启后把每条决策写入调试日志，默认关闭。 |
| `learnEnabled` | boolean | `true` | 是否启用本地偏好学习。 |
| `learnMinSamples` | number | `20` | 单类样本达到该数量后，学习才开始生效。 |
| `learnRetryRatio` | number | `0.35` | 同类提问被重发的占比达到该阈值时，上调一档。 |
| `learnMaxShift` | number | `1` | 学习上调的最大档数（0–3）。 |
| `learnMaxSamples` | number | `500` | 本地样本滚动保留上限。 |
| `repairToolCalls` | boolean | `true` | 是否修复「工具调用被当正文」：把接在正文末尾的 `<tool_call>` 块重新发成真的工具调用；无工具的辅助调用则只剥掉包裹、交出里面的 JSON。只在证据明确（名字能解析 / 载荷就是一个完整 JSON）时才改写；PTC 会话里不带 `tools.` 前缀的裸名同样会被包成 `run_code` 程序；同一条消息里已有真实调用时，末尾重复的字面块会被裁掉，不再显示成正文。 |

设置面板暴露常用开关（启用、廉价调用降档及其目的/档位、调试日志、学习总开关）；`learnMinSamples`、`learnRetryRatio`、`learnMaxShift`、`learnMaxSamples` 为高级参数，面板不提供控件，需在补丁配置（`cordis.patch.yml` 或 profile 覆盖）中调整。

> **优先级提醒**：bundle 自带 `cordis.patch.yml` 里这一行的 `config` 会覆盖代码里的 `DEFAULT_CONFIG`。想让某个默认值生效，两处要一起改——只改代码不改补丁行，运行时仍是补丁行里的值（`auxLevel`/`trace` 就踩过这个坑）。


## 本地判级规则

在剥离围栏代码块与行内代码之后，对自然语言文本匹配：

| 档位 | 触发条件 |
| --- | --- |
| `off` | 纯寒暄短句（≤12 字符且整句只是「你好、您好、在吗、谢谢、收到、好的、嗯、哈、hi、hello、ok、thanks」等，允许「呀 / 呢 / 哈 / 啦 / 哇 / 呗」等语气词后缀），不做任何思考；模型未声明 `off` 时落到最低档。 |
| `xhigh` | 命中架构 / 根因 / 并发 / 选型 / 权衡等硬性多因素信号（如「架构、权衡、利弊、根因、泄漏、死锁、并发、选型、多方案、取舍、瓶颈、重新设计、改造、可行性」，及 `architecture / design / trade-off / root-cause / leak / deadlock / concurrency / bottleneck / feasibility / selection / redesign`）。 |
| `high` | 命中代码意图（「函数、脚本、单元测试、正则、算法、手写、写一个、代码、实现」等）、分析 / 调试类信号（如「为什么、原因、分析、报错、原理、重构、对比、配置、调试、优化、排查、异常、解释」等），或不点名「重构 / 代码」的代码接缝问题（如「嵌套太深、循环依赖、重复逻辑、可读性、参数太多、回调、单例、微服务、缓存层、怎么合并」等），或剥离代码后文本长度 ≥ 200。 |
| `low` | 其余情况。 |

补充约定：

- **代码不计意图**：围栏代码块与行内代码先被移除再匹配，避免变量名、贴入的英文片段被当成任务类型。
- **纯跟进保留默认**：短文本（≤20 字符）且是「继续、接着、然后、同上、再来、往下、补充一下、按你、你刚才、刚才说」或英文 `continue` / `then` / `again` / `follow up` / `go on` 等跟进语气、且**本身不含任务词**时，不压到最低档，保留路由默认值。「继续写一个完整的脚本实现」「接着排查一下这个报错」这类自带任务的句子按任务词重新判级，不会借跟进语气绕过判级。
- **无缓存文本**：一轮首拍尚未拿到用户文本时，不强行给最便宜档位，保留路由默认值。
- **小预算直接关思考**：调用方允许写出的 token 很少（`maxTokens ≤ 64`）时，思考会吃光输出预算、回复为空，这类请求直接给 `off`（模型未声明 `off` 时退到最低档），优先级高于廉价调用与显式档。
- **兜底档位**：无缓存文本、纯跟进、子代理挂自动等未分类调用落到路由默认档；模型默认声明为 `off`（非思考档）时，兜底优先取 `high`，没有 `high` 才退到最高档，避免短追问吃到不限预算。

## 与本机 Strata 预算对齐

本机 Strata 用配置键 `reasoning_budget_by_effort` 按档位下发思考预算，档位词表恰好是四档：

| 档位 | 思考预算 | 说明 |
| --- | --- | --- |
| `off` | — | 关闭思考，`enable_thinking=false`，不产生推理内容。 |
| `low` | 512 token（本机当前值） | 闲聊、短事实问句。 |
| `high` | 1500 token（本机当前值） | 日常主力档。 |
| `xhigh` | 不限（`0`） | 长文、法务、深度分析。 |

**插件只下发档位名，不下发 token 数。** 上表的 512 / 1500 是 Strata 配置里的当前值，要调整就改 `reasoning_budget_by_effort` 并重启引擎，与本插件版本无关；所以面板里的档位说明只讲快慢和用途，不写死预算数字——写死必然与你机器上的实际配置不同步。

插件的判级与钳位都以这四档为上限：面板不再提供 `medium`，`off` 只在模型声明后才下发。

## 调试日志

开启 `trace` 后，每条决策（provider / model / purpose / 原始选择 / 是否子代理 / 解析结果）会写到：

``
~/.dsh/profiles/<profile>/data/auto-effort-think-debug.log
``

日志有 64 KiB 上限，达到上限后重置而非无限增长；trace 关闭时不产生写入。

除此之外，进程里第一次有模型流经过 `llm/stream` 瀑布时会无条件写一行 `repair: llm/stream armed at …`——这是确认「修复真的挂上了」最快的一手证据，不需要打开 `trace`。

## 工具调用泄漏修复

有些提示式工具调用后端（例如本机 Strata + Qwen4 的 `openai-completions` 适配器）在模型先输出一段正文、再把 `<tool_call>` 块接在后面时，只会解析「正文之前」的调用块，导致后面整块 XML 变成正文的一部分，工具实际没有执行。DSH 侧没有内置兜底解析，服务端也改不了，所以修复做在插件里：

- 挂 `llm/stream` 瀑布，缓存一条消息的文本增量，直到 `block-end`。
- 只在三条同时成立时改写：块在正文末尾（`</tool_call>` 之后只有空白）、每个 `<function=…>` 名字都能解析、本条消息本来没有任何真工具调用。
- 名字解析分两条路：声明表里有（剥掉 `tools.` 前缀后比对）→ 直接合成同名工具调用；声明表里没有、但请求声明了 `run_code`（PTC 会话只声明这一个元工具）→ 合成一条 `run_code` 程序 `inspect(await tools.read({...}))`，走 PTC 既有链路执行模型本想发起的调用。
- 命中时：正文裁成前导语、按调用发 `block-start`/`tool-call-delta`/`block-end`，并把 `finish` 的 `stop` 改成 `tool-calls`。
- 不命中就原样回放，代码示例、讨论这个格式的文字都不动；`repairToolCalls: false` 可整体关掉。
- 判定结果（armed、恢复成功、保留原文及原因）无条件写入调试日志，不依赖 `trace` 开关。

### 无工具请求：只剥壳、不合成

会话标题、上下文压缩、时间线报告、摘要这类宿主自发的辅助调用**不声明任何工具**，所以既不能合成工具调用（网络层没声明过这个名字），也常常要求输出 JSON。模型一旦在开头写了 `<tool_call>` 块，调用方的 `JSON.parse` 就被开头的 `<` 顶掉（真机现场：时间线报告草稿因 `'<tool_call'` 前缀校验失败）。

这类请求走另一条更窄的路径：

- 只认一种形态：块位于文本开头（前面只允许空白），去掉 `<tool_call>`、`<function=…>`、`<parameter=…>` 包裹后**恰好剩一个完整 JSON 值**（对象或数组），才把它交出去。
- 块里有多个参数时，唯一能解析成 JSON 的那个胜出；出现两个及以上 JSON 视为歧义，原样保留。
- 其余一律逐字节保留：块前有正文、载荷不是 JSON、载荷后面还有文字、JSON 被截断。
- 触发条件严格限定在「本次请求没有声明任何工具」，声明了工具（包括 PTC 只声明 `run_code`）的请求仍走上面的改写路径，行为不变。

回归测试用本机历史会话里 15 段真实泄漏文本做夹具：`npm test`。

## 本地学习样本

学习只采集主对话的本地决策记录（文本长度、是否含代码、规则桶、最终档位、事后是否重发/出错），写到：

``
~/.dsh/profiles/<profile>/data/auto-effort-think-learn.json
``

样本按 `learnMaxSamples` 滚动保留。DSH 没有显式点赞/点踩通道，因此学习只依据「重发」这一隐式行为信号做保守上调，不判断回答质量；清空学习数据直接删除该文件即可。

## 兼容性与限制

- 依赖 DSH 提供的适配器注册表、`configForms`、`slots` 等宿主接口；旧版本 DSH 可能缺少对应能力。
- 判级主干是本地规则（关键词 + 长度），不做语义理解；学习只在自动档路径做至多一档的偏移，不覆盖手动选档、廉价调用与子代理。
- 只调整推理强度档位，不修改消息内容、不注入指令、不发起网络请求。
- 英文关键词按词边界匹配，复数形式（如 `Bugs`、`Architectures`、`Errors`）不会命中对应单数规则，可能落到较低档位；中文规则不受影响。

## 发布（维护者）

发版走 tag 触发，不手工 `npm publish`：

``bash
# 1. 改 package.json 版本 + CHANGELOG
# 2. 提交并推 main
git push origin main
# 3. 打同名 tag 推上去，工作流自动发布
git tag v0.1.9 && git push origin v0.1.9
``

`.github/workflows/publish-npm.yml` 做的事：校验 tag 与 `package.json` 版本一致（不一致直接失败）→ `npm run check` 语法检查 → `npm pack --dry-run` 打印待发布文件 → `npm publish --access public --provenance`（带 provenance 签名）。手动触发时可选 dry-run。

前置条件：仓库 secret `NPM_TOKEN` 是一个 granular access token，权限 Read and write，**必须勾选 Bypass two-factor authentication**——npm 现要求所有包发布带 2FA 证明，没有这个勾选项 CI 会 403<RichMediaReference>["https://docs.npmjs.com/staged-publishing"]</RichMediaReference>。首次发布曾因 npm 的暂存发布（staged publishing）机制先进暂存区、再由维护者带 2FA 批准才上线。

## 许可

[MIT](./LICENSE) © 2026 Koicik
