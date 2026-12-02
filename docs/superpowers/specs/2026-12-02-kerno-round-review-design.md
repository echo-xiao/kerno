# Kerno · 轮次复习

日期：2026-12-02 · 状态：用户已定（对话里三条拍板 + 整体设计「写 spec 和 plan 吧」），待实现
上位规格：架构规格 §5.2（轮次复习）、§6（完成判定）、§7（每日计划）、§8（计划文件）

---

## 一句话

设置页「复习方式」里的「轮次复习」点亮：开一轮时把复习范围里做过的题按「最久没做的先」冻结成一张单，
「今天」每天从单子前面按上限取没做完的；全做完这一轮结束，第二天自动开下一轮。

## 已定的决定

| 决定 | 出处 |
|---|---|
| 一轮的题 = 开轮那一刻复习范围内、题库里所有做过的题（含待开始池的旧题） | §5.2「默认只纳入已做过、已入库的题」 |
| **轮内顺序：最久没做的先**（`lastAcceptedAt` 升序，没有时间的排最前；并列按题号升序），开轮时冻结 | 用户 2026-12-02 |
| **照旧混新题**：「每日新题」照常生效；新做出来的题入库，但不进当前这一轮，下一轮才纳入 | 用户 2026-12-02；§6「首次 AC 不塞进已冻结的当前轮次」 |
| **中途改范围：下轮生效**；另给一个「按现在的范围开新一轮」 | 用户 2026-12-02（替代 §5.2 原文「每次弹二选一」） |
| 本轮里没做完的任何一题出现 AC，就算这一轮做完了它 —— 不要求它在今天的队列里 | §6 表格第 181 行 |
| 本轮已做完的题再 AC：只归档，不再计数；同日去重照旧 | §6 第 182、193 行 |
| **每次轮次完成照样悄悄推进阶梯阶段 / 到期日** | 本设计。好处：切回阶梯复习不用重算，日期已经是新的。替代 §5.2「切回间隔时按完成次数重新生成阶段」—— 结果相同，少一套转换 |
| 一轮全做完 → 标记结束；下一轮最早**下一个当地日**开始，用那时的范围 | §5.2「避免同一天无限循环」 |
| 题读不到（题库里没了）→ 选题时跳过、进度里显示「N 道读不到」，不记成完成；算轮次是否结束时它不挡路 | §5.2 阻塞项。「移出本轮」按钮这一片不做，真碰上再加 |
| 轮次方式下「本题」的 1天 / 3天 / 7天隐藏；「今天」行上不显示「下次 MM-DD」、不按逾期排 | 下次什么时候由轮次决定 |

## 数据

**轮次快照** `plans/rounds/<roundId>.json`（§8 已留的路径），本地 kv `round` 存同一份：

```ts
interface Round {
  schemaVersion: 1;
  roundId: string;          // `round-<number>-<startedOn>`，确定性，不含随机数
  number: number;           // 第几轮，从 1 起
  startedOn: CivilDate;
  timezone: string;
  createdAt: UnixSeconds;
  policyVersion: string;
  scope: Scope;             // 开轮时的范围快照
  order: number[];          // 冻结的题号顺序 —— 开轮后永不改
  status: "active" | "finished" | "stopped";
  endedOn: CivilDate | null;
  done: number[];           // 投影：本轮已完成的题号（§8「完成集合是事件投影」）
}
```

- `order` / `scope` / `startedOn` 开轮后不改；变的只有 `status`、`endedOn`、`done`。
  所以轮次**不另存版本文件**：「重建」= 开新一轮（新 `roundId`），旧文件原样留着。
- `done` 是投影，真身是完成事件：`CompletionEvent` 新增可选字段 `roundId`，抵扣了轮次的那条带上它。
- 写仓库时 `done` 取远端和本地的**并集**，重复推送幂等。
- 策略 `PolicyParams.method` 扩成 `"interval" | "round"`；切方式 = 新 `policyVersion` + `PolicyActivated`，走现有那条「预览 → 应用」。
- 日计划快照的 `roundRef` 从恒为 `null` 改成当前 `roundId`（轮次方式下）。

## 流程

1. **切到轮次**：设置页点「轮次复习」→ 行下出现预览「第 N 轮 61 道，每天 20 道，约 4 天过完 · 取消 / 应用」
   → 应用：写新策略 + 开第 N 轮（今天开始）+ 重建今天的计划，同一次推送。
2. **每天**：换天排计划之前先看轮次 —— 上一轮已结束且结束日早于今天 → 开下一轮（编号 +1，用当前范围）。
   复习项 = `order` 里没做完、今天没做过、题库里还在的，按顺序取到上限。新题照旧从主线题单取。
3. **AC**：采集时题在本轮且没做完 → 记 `ReviewCompleted`（阶段照常推进），事件带 `roundId`，
   `done` 加上它；做完最后一题 → `status: finished`、`endedOn` = 活动日。
   完成日志、meta 调度、日计划、轮次快照进**同一个 commit**（§8）。
4. **改范围**：照常保存，今天的计划不按新范围重筛；进度行提示「范围改过了，下一轮生效」。
5. **按现在的范围开新一轮**：当前轮 `status: stopped`，开编号 +1 的一轮（今天开始），重建今天的计划。
   今天已做过的题不再排进今天（同日去重）。
6. **切回阶梯**：当前轮 `status: stopped`；到期日本来就一直在推进，不用重算。之后再切回轮次 = 开新一轮。

## 界面

- 「复习方式」两个选项都可点（没连仓库时整行禁用，同间隔阶梯）。
- 轮次方式下：「间隔阶梯」行换成「轮次进度　第 1 轮 · 18 / 61」，说明按优先级：
  「N 道读不到」>「范围改过了，下一轮生效」> 无；下面一行「开新一轮　按现在的范围开始」。
- 「本题」不显示 1天 / 3天 / 7天。
- 「今天」行的旗标、斑马纹、新题 `+` 都不变；复习行按计划顺序排，不显示下次日期。

## 代码放哪

| 层 | 文件 | 做什么 |
|---|---|---|
| 规则 | `practice/round.ts`（新） | `Round` 类型、`startRound`、`roundPending`、`creditRound`、`roundProgress` |
| 规则 | `practice/planToday.ts` / `rebuild.ts` | 复习候选来源：有轮次就取 `roundPending`，否则照旧；`roundRef` |
| 规则 | `practice/classify.ts` | `roundPending` 为真 → 不看到期，记完成 |
| 规则 | `practice/policyChange.ts`、`practice/policy.ts`、`domain/types.ts` | `method` 进策略参数和版本哈希；预览带「复习方式」 |
| 规则 | `practice/queueView.ts` | 轮次方式不显示下次日期、不按逾期排 |
| 后台 | `background/round.ts`（新） | `ensureRound`（换天开下一轮 / 切入开第一轮）、`restartRound`、`stopRound`，都排一条 `round` op |
| 后台 | `background/pipeline.ts` | 抵扣轮次、事件带 `roundId`、`round` op 与完成同一条 outbox |
| 后台 | `background/index.ts`、`router.ts` | `applyPolicy` 后开 / 停轮次；新消息 `restartRound`；改范围不再被挡；`setNextDue` 照挡 |
| 后台 | `background/state.ts` | `policy.method` 从策略读；`round` 进度 + `roundSize`（预览用，纯本地） |
| 同步 | `sync/outbox.ts`、`sync/commitPlan.ts`、`domain/paths.ts` | `round` op → `plans/rounds/<roundId>.json`，`done` 取并集 |
| 面板 | `panel/view.ts`、`panel/dom.ts` | 选项点亮、预览行、进度行、开新一轮、隐藏 1/3/7 天 |

## 网络

零新读。开轮、选题、预览都只用本地题库索引；写只多一个文件，和完成 / 计划进同一个 commit
（「never-risk-rate-limits」：没有新的请求路径）。

## 怎么验

**单测**
1. `round`：开轮顺序（最久没做的先、null 在前、并列按题号）、范围筛选、待开始池纳入；`roundPending` 跳过已做 / 读不到；`creditRound` 不在轮里 / 已做 / 非 active 返回 null，最后一题 → finished
2. `planToday` / `rebuild`：轮次方式复习项按 `order` 取到上限，`roundRef` 有值；新题照旧
3. `classify`：没到期但在本轮 → 完成；本轮已做 → notDue
4. `pipeline`：事件带 `roundId`；同一 outbox 条目里有 `round` op；全做完 → finished
5. `commitPlan`：`round` op 的路径、`done` 并集
6. `ensureRound`：没有轮 → 第 1 轮；结束日 = 今天 → 不开；早于今天 → 第 N+1 轮；阶梯方式 → 什么都不做
7. `router`：`restartRound`；轮次方式下改范围放行、改期被拒
8. `view` / `dom`：选项可点、预览文案、进度行三种说明、开新一轮、1/3/7 天隐藏

**真机**
1. 切到轮次 → 预览数对 → 应用 → 「今天」变成轮内最久没做的那几道，仓库里出现 `plans/rounds/round-1-….json`
2. 做一道轮内但没到期的题 → 行打 ✓，进度 +1
3. 改一个范围 → 今天的队列不变，进度行提示下一轮生效
4. 开新一轮 → 第 2 轮，今天的队列按新范围
5. 切回阶梯 → 那几道题的下次日期是新的

## 不做

- 「移出本轮」按钮、iOS 端轮次提醒、英文文案
- 本地 kv 丢了（重装）时从仓库恢复当前轮 —— 和日计划一样，这一片只从本地写出去
