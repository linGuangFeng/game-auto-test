# CP 协议对照与单号约定

摘自 pggame-bf20260724 的 `.grok/skills/cp-game-integrate/SKILL.md`。下文“本仓库”指游戏服务端代码。测试分析以本次 game-project 快照为准，接入流程的操作说明不授予测试任务修改、提交或部署权限。

<!-- 原文 15-19 -->
## 0. 先找 demo 路径（不要问用户，不要去抓包）

CP 根按顺序试，能列到 `server-api/` 就停：

1. `Q:\cpgame`

<!-- 原文 21-71 -->

该游戏 demo：

- 主路径：`server-api/<id>-<name>/src`（Controller：`initialData` / `initRoom` / spin / history / historyDetail / SSR）
- 规则核心不在 controller 里时：`generator/<id>-<name>/src`

**不要进**：`captures/`、`fixtures/`、`_browser-profiles`、`origin-gap-fill`、`parallel-*`、本仓库 `gamedemo/`、`hd-pg-temp/`、`*.bak`。

**不要** `list_dir` CP 根。游戏目录未知时只列 `server-api/`，再按 ID / 英文名搜。找不到就停，不要编造，也不要改去翻抓包。

## 1. 对照 demo Java，再改本仓库

读 Controller 里组 JSON 的方法，把字段和嵌套摊平。本仓库落点：

- handler：`hd-pg-app/hd-pg-app-service/src/main/java/com/hd/pg/appservice/business/service/game/cp/`
- 独立 VO / RoundUtil / 规则核心：`hd-pg-app/hd-app-games/hd-pg-app-game-cp/src/main/java/com/hd/pg/appapi/business/vo/cpgame/<游戏名>/`
- 依赖平台的 SI、VO 和协议适配：`hd-pg-app/hd-pg-app-api/src/main/java/com/hd/pg/appapi/business/vo/cpgame/<游戏名>/`。厂商模块不得直接或间接依赖 common、game-base 或 API。
- CP 核心配套的 classpath 资源沿用 `hd-pg-app/hd-app-games/hd-pg-app-game-cp/src/main/resources/com/hd/pg/appapi/business/vo/cpgame/`。
- 不要在 `src/main/java/com/cpgame` 或 `com/hd/cpgame` 新建包；IDEA 里只保留 `vo/cpgame`。

## 2. 逐字段，每个接口都看

对每个接口把本仓库 JSON 和 demo Controller 的 JSON 对比：

| 差异 | 做法 |
| --- | --- |
| 本仓库多 | 在该游戏 handler 或专用 VO 里去掉；不要序列化公共 VO 带来的别名、默认空数组、兼容包装 |
| 本仓库少 | 在该游戏 VO / handler 里补；名字、类型、嵌套、null/缺省/空数组含义与 demo 一致 |
| 同名不同型或不同层 | 按 demo 改该游戏实现 |

接口都要看完：init / initialData / initRoom、spin / 续局、history list / detail、SSR / 免费步 / 购买免费。

公共 VO 会多字段（例如 `CpHisSimpleBaseVo.Info` 同时有 `ba` 和 `bet_amount`）。demo 没有这些键时，游戏自己组响应，**不要**改公共 VO。基类 `handleHis` / `handleHisDetail` / `handleSsrHis` 也会多键，对不上就在该游戏 handler override。

## 3. 不重复校验押注参数

项目公共入口和通用下注流程已经负责押注参数校验。该游戏 handler、规则核心、RoundUtil、SI/VO 只接收并使用校验后的参数：

- 不要重复校验押注额度、档位、币值、线数、组合值等参数的范围、枚举、白名单、合法性或总押注一致性。
- 不要自行截断、纠正、补默认值，也不要因重复校验抛出游戏专用错误。
- demo 即使包含类似校验，也不要复制到单游戏实现，以本仓库公共校验链路为准。
- 若协议存在公共链路未覆盖的特殊押注参数，先说明缺口、具体参数和影响范围，取得用户明确确认后再添加校验。

## 4. 单号统一使用平台通用单号（禁止拼接游戏 ID）

正常游戏单号以平台通用代码生成的 **`玩家id-雪花id`**（`GameTermUtil.generate(playerId)` / `PlayerGameRecord.term` / `GameTermUtil.toRoundId(record.getTerm())`）为准，单游戏代码不得自行生成、改写或拼接入库单号：

- 无论 spin 还是历史列表 / 详情（`ssrOrderLogList`、`ssrOrderLogView`、`handleHis`、`handleHisDetail`、`handleSsrHis`、`ResultUtil.buildHistory*` 等），`oid` / `order_id` / `rid` / `bid` 直接使用平台单号，**禁止拼接 `-游戏id`、`游戏id-`、`-bonus-init` 等前后缀**。
- 多步免费 / Bonus 局：根单号用 `GameTermUtil.toRoundId(record.getTerm())`，子步 `oid` 使用平台通用流程分配的当步 `si.getBid()`（`applySpin` 优先取 `si.getBid()`，不要用根 `si.getTransfer_id()` 覆盖子步单号），同样不拼 `-游戏id`。
- 即使 demo 或原厂历史样本带 `-游戏id`，接入本仓库时也必须去掉该拼接；查详情入口已通过 `token` 会话与 `gid` 路由，直接用 `GameTermUtil.snowflakePart(...)` + `dto.getGid()`，不写多余的 `-游戏id` 裁剪逻辑。

