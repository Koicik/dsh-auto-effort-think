# dsh-auto-effort-think

**Local-first, rule-based automatic reasoning effort for DeepSeek Harness, clamped to the model's declared vocabulary.**

本地规则判定的推理强度（思考档位）自动分配插件。不发送额外的评判请求，难度由本地规则依据最近一条用户文本分类，再钳位到模型自己声明的档位词表上。

## 特性

- **本地规则判级**：不调用额外的 judge / 评分模型，难度由本地正则规则与文本长度判定。
- **档位钳位**：每个最终下发的档位都来自模型声明的词表；模型未声明推理档位时，请求原样保留、不做改动。
- **显式选择透传**：用户在选择器里明确挑的具体档位原样放行，不会被覆盖。
- **子代理继承**：子代理会话的请求保持原有档位，不参与主会话规则判级。
- **廉价调用降档**：Harness 自身发起的廉价调用（会话标题、上下文压缩、自动回顾）可降到指定低档位。
- **本地偏好学习**：在自动档下，依据本机历史样本（同一类提问被重发的比例）做至多一档的保守上调；样本只存本机、可清空，不联网、不调用外部模型。
- **内置设置面板**：插件行配置与设置面板两处同一命名空间，改动即时生效，无需重启。

## 工作原理

插件只包裹 LLM 适配器注册表，在「能看到 provider 最终收到哪些选项」的适配器接缝上做两层处理：

1. **decorate**：在模型元数据的档位列表末尾补一个 `auto` 掩码，让宿主选择器提供 Auto 选项并通过宿主校验；本插件会在适配器见到请求前把它解析掉。
2. **translate**：在请求下发前，按本地规则把 `auto`（或未设置）解析为一个具体档位，再钳位到模型词表。

模型不携带推理词表、用户已显式选档、或当前属于子代理会话时，请求都不被改写。

## 安装

经 DSH 插件管理界面添加（npm 包 / Git 仓库 / 本地目录），或由 `cordis.patch.yml` 挂载进 profile。本包声明了 `dsh.bundle.patch`，可被 `dsh plugin add` 安装。

## 配置项

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `enabled` | boolean | `true` | 本地思考强度策略总开关。关闭后所有请求原样放行。 |
| `auxDowngrade` | boolean | `true` | 是否把 Harness 自身的廉价调用降到 `auxLevel`。 |
| `auxPurposes` | string[] | `["session-title", "compaction", "auto-review"]` | 视为廉价调用的请求目的（purpose）列表。 |
| `auxLevel` | string | `"low"` | 廉价调用使用的档位，按模型词表钳位。 |
| `trace` | boolean | `false` | 调试开关。开启后把每条决策写入调试日志，默认关闭。 |
| `learnEnabled` | boolean | `true` | 是否启用本地偏好学习。 |
| `learnMinSamples` | number | `20` | 单类样本达到该数量后，学习才开始生效。 |
| `learnRetryRatio` | number | `0.35` | 同类提问被重发的占比达到该阈值时，上调一档。 |
| `learnMaxShift` | number | `1` | 学习上调的最大档数（0–3）。 |
| `learnMaxSamples` | number | `500` | 本地样本滚动保留上限。 |

设置面板暴露常用开关（启用、廉价调用降档及其目的/档位、调试日志、学习总开关）；`learnMinSamples`、`learnRetryRatio`、`learnMaxShift`、`learnMaxSamples` 为高级参数，面板不提供控件，需在补丁配置（`cordis.patch.yml` 或 profile 覆盖）中调整。

## 本地判级规则

在剥离围栏代码块与行内代码之后，对自然语言文本匹配：

| 档位 | 触发条件 |
| --- | --- |
| `xhigh` | 命中架构 / 根因 / 并发 / 选型 / 权衡等硬性多因素信号（如「架构、方案、权衡、利弊、根因、泄漏、死锁、并发、选型、多方案、取舍、瓶颈、重新设计、改造、可行性」，及 `architecture / design / trade-off / root-cause / leak / deadlock / concurrency / bottleneck / feasibility / selection / redesign`）。 |
| `high` | 命中分析 / 调试 / 编码类信号（如「为什么、原因、分析、报错、原理、代码、实现、重构、对比、配置、调试、优化、排查、异常、解释」等），或剥离代码后文本长度 ≥ 200。 |
| `low` | 其余情况。 |

补充约定：

- **代码不计意图**：围栏代码块与行内代码先被移除再匹配，避免变量名、贴入的英文片段被当成任务类型。
- **纯跟进保留默认**：短文本（≤20 字符）且是「继续、接着、然后、同上、再来、往下、补充一下、按你、你刚才、刚才说」等跟进语气时，不压到最低档，保留路由默认值。
- **无缓存文本**：一轮首拍尚未拿到用户文本时，不强行给最便宜档位，保留路由默认值。

## 调试日志

开启 `trace` 后，每条决策（provider / model / purpose / 原始选择 / 是否子代理 / 解析结果）会写到：

```
~/.dsh/profiles/<profile>/data/auto-effort-think-debug.log
```

日志有 64 KiB 上限，达到上限后重置而非无限增长；trace 关闭时不产生写入。

## 本地学习样本

学习只采集主对话的本地决策记录（文本长度、是否含代码、规则桶、最终档位、事后是否重发/出错），写到：

```
~/.dsh/profiles/<profile>/data/auto-effort-think-learn.json
```

样本按 `learnMaxSamples` 滚动保留。DSH 没有显式点赞/点踩通道，因此学习只依据「重发」这一隐式行为信号做保守上调，不判断回答质量；清空学习数据直接删除该文件即可。

## 兼容性与限制

- 依赖 DSH 提供的适配器注册表、`configForms`、`slots` 等宿主接口；旧版本 DSH 可能缺少对应能力。
- 判级主干是本地规则（关键词 + 长度），不做语义理解；学习只在自动档路径做至多一档的偏移，不覆盖手动选档、廉价调用与子代理。
- 只调整推理强度档位，不修改消息内容、不注入指令、不发起网络请求。
- 英文关键词按词边界匹配，复数形式（如 `Bugs`、`Architectures`、`Errors`）不会命中对应单数规则，可能落到较低档位；中文规则不受影响。

## 许可

[MIT](./LICENSE) © 2026 Koicik
