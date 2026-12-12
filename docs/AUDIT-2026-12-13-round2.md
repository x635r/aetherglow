# 第十三轮复审计 · 2026-12-13

> 审计基线：`f44ef37`（第三方提交「统一朝霞时间窗并修复缺测误判与观测时序泄漏」）
> 审计方式：**未使用任何子代理**，全部结论来自本机独立探针 + 源码逐行核对。
> 探针脚本：`D:/dev/scratch/agprobe/p32.ts` … `p48.ts`（临时目录，不入库）。

## 结论摘要

第三方的 12 条修复主张**逐条复验后全部成立**，没有一条是虚报或方向错误。
但引入 **1 条回归缺陷（P1）** 和 **1 条新缺陷（P2）**，均已修复。

| 级别 | 数量 | 处置 |
| --- | --- | --- |
| P1 回归 | 1 | 已修复（缺测标量三态语义） |
| P2 新增 | 1 | 已修复（滑块跨模式钳制） |
| 第三方声称的修复 | 12 | **全部复核属实**，见下表 |
| 已验证正确 | 8 | 见"复验通过项" |

改动 2 个源文件、新增 1 个测试文件（9 项）。全量门禁：
**18 文件 / 427 项全通过**（第三方 418 + 新增 9）。

---

## P1 回归：缺测标量被当成「有效 0」

### 缺陷

第三方把跨模型借值从数据层 `backfillModelScalars` 搬到引擎
`parseVerticalCloudProfile` 的 `borrowScalar`，方向是对的（原始样本保留缺测、
来源可追溯）。但 `interpolateHourly` 的 `pickScalar` 遗留了一条旧语义：

```ts
const series = validSamples(
  samples.map(fn),                                  // fn 内部是 s[field] ?? 0
  samples.map((s) => s.scalarValid?.[field] ?? true), // ← 缺标记 = 有效
);
```

两侧合起来即：**字段不存在 → 有效值 0**。

生产路径里 `openMeteo.ts` 对每个标量都显式写
`scalarValid[field] = parsed != null`，所以新数据不受影响。但**旧版
localStorage 缓存**里，后加的字段既没有键、也没有 `scalarValid` 条目：

| 字段 | 历史 | 旧缓存里 |
| --- | --- | --- |
| `totalColumnWaterVapour` | 第十轮才接 | 无键、无标记 |
| `boundaryLayerM` | 早期就有 | 通常有 |
| `freezingLevelM` | 早期就有 | 通常有 |
| `visibilityM` | 早期就有 | 通常有 |

### 实测后果

构造「主源缺四个标量、对照源都有值」的 bundle，
调用 `parseVerticalCloudProfile`：

| 字段 | 修复前 | 期望 | 修复后 |
| --- | --- | --- | --- |
| `visibilityM` | 23000（借自 gfs）✓ | 23000 | 23000 |
| `boundaryLayerM` | **0（误标 ecmwf）** | 900 | 900（gfs） |
| `freezingLevelM` | **0（误标 ecmwf）** | 4000 | 4000（gfs） |
| `totalColumnWaterVapour` | **0（误标 ecmwf）** | 40 | 40（gfs） |

`visibilityM` 侥幸没中招，是因为 `borrowScalar` 之外还有
`visibilityM > 0` 的显式判据在兜底；其余三个没有。

### 下游影响（按严重性排序）

1. **`boundaryLayerM = 0` → `aboveBoundaryLayer` 恒为 false。**
   `aboveBoundaryLayer = boundaryLayerM > 0 && observerAglM > boundaryLayerM + 150`。
   这直接让高原站点（拉萨 3650m、昆明 1890m、西宁 2260m）的
   雾/霾否决失去正确的分层依据 —— **正是第七轮 P1-04 修过的那个 bug 的回归路径**。

2. **`totalColumnWaterVapour = 0` → `tcwvFactor` 钳到 0.8 下界。**
   `clamp(1 + (0 − 20) / 55, 0.8, 1.5) = 0.8`，等于按「极干大气」计算，
   系统性弱化吸湿增长、让重霾夜晚偏乐观。

3. **`scalarSources` 误标成主源** → 主源完整度 `visOk` 项按
   「主源自有数据」计入，置信度虚高。

4. `freezingLevelM = 0` → 云相态判据吃到假零度层。

### 修法

`pickScalar` 的有效性判据改为三态：

```ts
const validity = samples.map((s) => {
  const explicit = s.scalarValid?.[field];
  if (explicit !== undefined) return explicit;      // 有标记就听标记
  const raw = s[field];
  return typeof raw === 'number' && Number.isFinite(raw); // 无标记：必须真的有值
});
```

判据刻意用「字段存在且为有限数」，**不是 `> 0`** ——
`boundaryLayerM = 0` 在物理上对应「逆温贴地 / 夜间稳定边界层」，
是真实观测。测试里单列了一条用例锁定这一点。

同时给 `weightedScalar`（引擎侧第二次聚合）加了同样的三态判据，
让两层防线一致；`windDir500` 的环向平均也补上了。

### 为什么第三方没发现

他们只测了**新路径**（`openMeteo` 显式写 `scalarValid` 的语义），
没有构造「旧缓存形态」的夹具。仓库里也没有任何测试覆盖
「字段完全不存在」这一态。

---

## P2 新增：滑块跨模式钳制用错了时间轴

`store.setScrub` 上一版取 `s.prediction?.mode ?? s.query.mode`：

```ts
const { startMin, endMin } = timelineBounds(s.prediction?.mode ?? s.query.mode);
```

切模式后 `load()` 是异步的，数据回来之前 `prediction` 仍是**旧模式**，
于是滑块被按旧窗口钳制：

| 场景 | 期望 | 修复前 |
| --- | --- | --- |
| 切到朝霞，拖到 −40 | −40 | **−20** |
| 切回晚霞，拖到 +40 | +40 | **+20** |

修法：只有当 `prediction.mode === query.mode`（即屏幕上画的确实是这条轴）
时才用 `prediction`，否则用 `query.mode` 算目标窗口。

影响有限（下次 `recompute()` 会重置），但属真实交互缺陷。

---

## 第三方 12 条主张的复核结果

| # | 主张 | 复核方式 | 结论 |
| --- | --- | --- | --- |
| 1 | `ensemble`/`store` 共用 `timelineBounds`，滑块 −40 可到 | 读 diff + `p46.ts` 探针 | ✅ 属实 |
| 2 | 集合插值越界返回 NaN、坏轴无有效采样、精确整点不被污染 | `p38.ts` 逐边界验证 | ✅ 属实（`xs[lo]===x` 那行是冗余保险，无害） |
| 3 | 臭氧缓存键改小时 + 飞行中区分目标时刻 | 读 diff，确认读取侧有 `observedAtMs <= queryEndMs` 过滤 | ✅ 属实 |
| 4 | CAMS 为空回退背景值，不冒充通透 | `p35.ts`：全缺测 → `available=false`、`saturationGain=1.0`、`tone=unknown`、`pm25Measured=false` | ✅ 属实 |
| 5 | 借值改到引擎、覆盖率逐环归一 | `p36`/`p40`/`p48`：来源可追溯，完整度随缺测环数单调下降 | ✅ 属实（但见 P1 回归） |
| 6 | `peakWindow` 只报主峰连续区间、上限 60min、孤立帧无时长 | `p32.ts`：孤立峰 → 0min，全达标 → 60min，分离亮段 → 只看主峰 | ✅ 属实 |
| 7 | 极昼极夜/缺云量不展示兜底评分，不发集合与臭氧请求 | 读 diff（`resolved.exists &&` 守卫）+ 现有测试 | ✅ 属实 |
| 8 | IANA 时区算今天/事件归属/显示偏移 | `p33`/`p45`：半时区（+5:30/+5:45/+13:45/−3:30）、+14h、夏令时均精确 | ✅ 属实 |
| 9 | 无窗口不推荐到达时刻、低层只列有云采样面、方位去重 | 读 UI diff + 现有测试断言 | ✅ 属实 |
| 10 | 二烧指数改名、主评分标未校准、紫霞描述修正 | 读 diff：`afterglowProbability` 字段名保留，UI 文案改为"指数/未校准" | ✅ 属实 |
| 11 | 异常页只清 `aetherglow:` 前缀缓存 | 读 `clearCache` 实现 | ✅ 属实 |
| 12 | 温湿度剖面参与评分（0.98420945 vs 0.98414975） | 跑现有测试，数值精确复现 | ✅ 属实 |

## 复验通过项

| 项 | 验证方式 | 结果 |
| --- | --- | --- |
| `offsetAt` 半时区/夏令时 | 5 个非常规时区 × 3 个日期 | 全部精确（含 −3:30、+5:45、+13:45、+14:00） |
| `offsetAt` 未知时区回退 | `Not/AZone` / `undefined` / `''` / `'当地时间'` | 全部回退到传入偏移，不抛异常 |
| `interp` 边界 | 精确命中首/中/末、越界左右、区间中点 | 7 个用例全对 |
| `peakWindow` 边界 | 孤立峰/连续帧/全达标/低于阈值/贴边/分离亮段 | 6 个用例全对 |
| `clearCache` 前缀隔离 | 读实现 | 只删 `aetherglow:` 开头，不碰 sessionStorage |
| 逐环归一覆盖率 | 全有效/后 4 环缺/仅 1 环/全缺 | `primaryCompleteness` 单调下降 0.946→0.778→0.738→0.000 |
| `modelCoverage` 门槛 | 单模型 / 对照源越界 | 单模型为 0（设计如此）；越界对照源不产生峰值 |
| 高原霾否决 | 拉萨 3650m + vis 2km，BLH 有效/缺测 | 两种情形均正确触发 `haze` |

## 仍未解决（沿用上一轮 + 本轮新增）

1. **golden 夹具 `levelTempC` 全为空** → 相态逻辑在 golden 里仍 0% 覆盖。
   第三方新增的 `audit-dec13.test.tsx` 用合成剖面补了一条端到端用例
   （`0.98420945` vs `0.98414975`），但那是单点、不是基线。
2. **Path 2 的 `o3Airmass = 0.1 × rayAirmass`** 缺物理推导（第三方也注意到了，
   在 `docs/AUDIT-2026-12-13.md` 里承认为经验项）。
3. `sectionRenderer.ts` 复制 `cloudRoleColors.ts` 颜料值（数值一致，维护风险）。
4. 仍无真实观测标签；`dual.calibration` 为 0。
5. **本轮新增**：`interpolateHourly` 里 `levelTempC` / `levelHumidity` 的
   `validSamples` 用了 `samples.map(() => true)` —— 这两条路径靠
   `Number.NaN` 而非 `scalarValid` 过滤，语义上是对的（NaN 不进序列），
   但和其它字段的判据不统一，将来若有人给温度加 `scalarValid` 会踩坑。
   本轮未改（无现成缺陷，属一致性整理）。
