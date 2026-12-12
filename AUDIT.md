# AetherGlow（穹霞）· 审计指南

> 给审计者的入口文档。目标：**30 分钟内你能独立跑起来、知道每块代码在做什么、
> 并且知道该质疑哪里**。产品介绍见 `README.md`，物理修复史见 `CHANGELOG-physics.md`。

---

## 0. 一页速览

| 项 | 值 |
| --- | --- |
| 代码状态 | 第十三轮复审计后（`main @ cf79310`） |
| 类型 | 纯前端（无后端、无数据库、无 Key） |
| 代码量 | `src/` 15,719 行（主引擎 3,850 行）；文件清单以 `git ls-files` 为准 |
| 测试 | 18 文件 / **427 项**，全通过 |
| 构建 | JS 528.96 kB（index 233.05 + vendor-react 142.90 + vendor-chart 153.01）/ gzip 178.14 kB；CSS 44.32 kB / gzip 9.70 kB |
| 技术栈 | React 18 + TypeScript 5.6 + Vite 6 + Tailwind 3 + Zustand 5 + Chart.js 4 |
| 部署 | Cloudflare Pages（`wrangler pages deploy dist`） |
| 运行时依赖 | 4 个（chart.js / react / react-dom / zustand），**零私有包** |

### 最新的审计报告

- `docs/AUDIT-2026-12-13-round2.md` —— 第十三轮独立复审计（**当前有效**）
- `docs/AUDIT-2026-12-13.md` —— 第三方审计（发现 12 条，本轮已复核）
- `docs/AUDIT-2026-12-12-round2.md` —— 第十二轮独立复审计
- `docs/AUDIT-2026-12-12.md` —— 第十轮复审计
- `docs/AUDIT-2026-12-05.md` —— 第九轮，已过期

### 它做什么

输入一个经纬度 + 日期，输出「今天/明天傍晚的晚霞会有多好看」，
以及**为什么**：逐层云量与受光、光路透过率、光谱色温、拍摄建议。

物理链路：太阳位置 → 沿太阳方位铺 6 个距离环采样气象场 →
逐层算破碎云透射 → 沿光路做曲率切线积分 → 分通道算 Rayleigh/气溶胶/臭氧消光 →
合成 RGB 与鲜艳度。

### 它不是什么

- **不是**气象预报：气象数据来自 Open-Meteo（ECMWF/GFS/ICON），本引擎只做光学解释。
- **不是**校准过的统计模型：`dual.calibration === 0`，概率估计是启发式。
- **没有**真实观测标签集。**这是本项目最大的未解问题**，见第 5 节。

---

## 1. 五分钟跑起来

本机约束：**没有外网**（`npm install` 会卡住）。若 `node_modules/` 已存在则直接可用。

```bash
cd aetherglow

# 1) 基本检查（不需要网络）
npm run typecheck         # 预期：无输出，exit 0
npm test                  # 预期：18 files / 427 passed
npm run audit:svg         # 预期：0 个低于 11px
npm run build             # 预期：dist/ 生成

# 2) 本地起服务
npm run dev               # http://127.0.0.1:5199（见 vite.config.ts）

# 3) 复核校准锚点（10 个合成场景，需要 ~10s）
npx tsx scratch/anchor-baseline.ts
```

**有外网时**才能做的事：
```bash
# 单点预测（会真实请求 Open-Meteo，仅确定性预报 106.5 单位；近 3 天启用集合为 198.3 单位）
npm run validate -- labels.example.csv
```

### 数字对不上时的排查顺序

1. `npm test` 是否 427 全绿？少一个文件说明 `vitest.config` 或文件没被识别。
2. 先读 `docs/AUDIT-2026-12-12-round2.md`（当前有效）与 `HANDOFF.md`。
   历史报告里的哈希描述的是当时的代码状态，不能用来描述当前实现。
3. 跑 `scratch/anchor-baseline.ts`，10 个值必须与 `tests/golden.test.ts` 的
   `EXPECTED` 表**一致到 4 位小数**。不一致说明工作区被改动过。

---

## 2. 代码地图

按「读的顺序」排列，不是按目录。

### 必读（理解主链路，约 5,000 行）

| 文件 | 行数 | 职责 |
| --- | --- | --- |
| `src/engine/types.ts` | 469 | **先读这个**。所有输入/输出契约都在这里 |
| `src/engine/constants.ts` | 178 | 10 个等压面的角色、分级标尺、颜色主题 |
| `src/engine/astro.ts` | 372 | NOAA 太阳位置、大圆几何、平流滞后 |
| `src/engine/optics.ts` | 1,509 | **核心物理**。气柱、云微物理、光谱、臭氧 |
| `src/engine/SunsetPhysicsEngine.ts` | 3,779 | **主引擎**。五步管线 + 评分 |
| `src/data/openMeteo.ts` | 1,161 | 请求构造、解析、缓存、时区 |
| `src/data/ensemble.ts` | 602 | 集合预报概率（91.8 单位/次） |
| `src/data/ozone.ts` | 203 | NASA POWER 臭氧柱量 |

### 主引擎的五步（`SunsetPhysicsEngine.ts`）

`predictSunset()` 是唯一入口，内部按顺序：

```
Step 1  光路采样网格       generateLightPathGrid()      6 环 × 31 帧
Step 2  垂直剖面解析       parseVerticalCloudProfile()  弯气溶胶/地形/地下层
Step 3  曲率切线光追       rayMarchingTransmittance()   ← 物理核心，最该审
Step 4  光谱消光           calculateSpectralExtinction() Rayleigh/Angström/Chappuis
Step 5  综合量化           evaluateSnapshot() → vividnessOf()
```

**审计重点在 Step 3 和 Step 5**。Step 3 的 `effectiveIllumination()`
（直射 + 散射两个通道）是六轮审查里出问题最多的地方；
Step 5 的 `vividnessOf()` 是「物理量 → 0–1.6 评分」的唯一换算点。

### 值得单独看的方法学

| 名字 | 位置 | 为什么重要 |
| --- | --- | --- |
| `cloudLayerDirectTransmittance` | optics.ts | 破碎云的唯一透射口径（含云隙） |
| `combinedCloudCover` | optics.ts | 指数-随机重叠，消除重复计面积 |
| `coverAtObserverDistance` | SunsetPhysicsEngine.ts | 持续性外推 —— **被实测驳回改成衰减的设计** |
| `inferCloudOpticalDepthFromRadiation` | optics.ts | 从 SW/TOA 反演 COT，唯一免费拿云厚度的途径 |
| `ozoneShellAirmass` | optics.ts | 球壳弦长积分（第七轮刚修正方向） |

### 次要（了解即可）

```
src/render/sectionRenderer.ts   815 行   Canvas 剖面图（纯绘制，无物理）
src/ui/                       4,931 行   11 个组件 + 9 张卡片
src/state/store.ts              479 行   Zustand store（含请求竞态守卫）
tools/validate.ts               873 行   联网重算与离线指标
tests/                        6,068 行   427 项
scratch/                        853 行   29 个一次性探针（非测试，可复现证据）
```

---

## 3. 审计者最该质疑的地方

这一节是**自我批评清单**，按「如果我是审计者，我会先查什么」排列。

### 3.1 没有真实观测标签 —— 这是根本性缺陷

`dual.calibration` 恒为 `0`。所有概率、权重、阈值都是**启发式**，
只被「合成场景落在行业直觉区间」和「物理不变量成立」两条约束锁住。

具体后果：
- `burnProbability` 的逻辑斯蒂系数（center 0.42 / slope 0.17）没有拟合依据。
- `VIVIDNESS_SCALE = 1.32` 的取值是为了让 10 个锚点落进区间，**不是最小二乘**。
- 分级标尺（无烧/小烧/中烧/大烧…）对齐的是 SunsetBot 的口径，但没验证过。

`tests/golden.test.ts` 只保证「不再漂移」，**不证明准确率**。
这是自觉的局限，写在 `HANDOFF.md` 的阻塞项里。

### 3.2 单次散射 + 经验散射权重

`effectiveIllumination()` 的散射通道是「云隙连通性 × 半球平均透过率」，
**不是多次散射求解**。真实黄昏色需要有限次多重散射（Haber et al. 2005）。
当前用 `diffuseWeight(α)` 这个经验函数在直射与散射之间插值。

审计要点：`diffuseWeight` 的基线（α≥8° → 0.12，α≤−4° → 0.95）是经验式的，
唯一的物理锚是「用实测 direct/diffuse 辐射比做下限」。这条理由成立但很弱。

### 3.3 云的三维结构是虚构的

每个环的 `samples` 是模式在该**点**的时间序列，不是空间场。
沿方位角只有 6 个采样点，环间线性插值 → 云场被当作「轴对称的均匀幕布」。

已知的两个后果：
- `coverAtObserverDistance` 在超出最远环后必须**持续性外推**，否则分辨率不变性
  会破（2 环 vs 6 环给出不同 τ）。代价是单点模式下「本地云量被克隆到 900km」。
  **这是刻意的权衡，不是 bug** —— `CHANGELOG-physics.md` 第六轮 NEW-02 有实测记录。
- 无法表达「云洞 / 云墙」的空间结构，只能用覆盖率统计量近似。

### 3.4 启发式常数的分布

`src/engine/constants.ts` 和各处的魔法数字：

| 类别 | 有依据 | 纯调参 |
| --- | --- | --- |
| 云微物理（LWP / r_eff） | ✅ 文献典型值（ISCCP 等） | — |
| 云块特征尺度（30/40/60/120 km） | ✅ 有消融证据（加州数据 Spearman 0.26→0.44） | — |
| 层带半厚度 `LEVEL_THICKNESS_M` | ⚠ 按云属估计 | 具体数值无实测 |
| 角色权重 `ROLE_WEIGHT` | — | ❌ 纯调参 |
| 否决惩罚系数（0.18 / 0.26 / 0.58…） | — | ❌ 纯调参 |
| `VIVIDNESS_SCALE = 1.32` | — | ⚠ 为锚点落区间而调 |
| `diffuseWeight` 基线 | ⚠ 有辐射比作下限 | 基线本身经验 |

审计建议：把「纯调参」这类集中到一个 `TUNING` 对象，标注 `// 无实测依据`。

### 3.5 已开启的自动防线（可以信的部分）

- `tsconfig.json` 开了 `noUnusedLocals` / `noUnusedParameters` —— 死代码会在
  typecheck 阶段红掉。
- `tests/golden.test.ts` 冻结 10 个场景到 4 位小数，容差 5e-4。已验证：
  把 `VIVIDNESS_SCALE` 改 +1% 会让 10 项全部失败。
- `tests/invariants.test.ts` 锁了 48 项物理不变量（单调性、量纲、边界）。

---

## 4. 已知问题清单（第七轮审查后仍未解决的）

按严重度排列。这些**不是**「待修 bug 列表」，而是「已知的、有理由暂不修的局限」。

| 编号 | 问题 | 状态 |
| --- | --- | --- |
| GAP-1 | **无真实观测标签**，calibration 恒 0 | 阻塞，需要外部数据 |
| GAP-2 | 能见度缺测时 AOD 0.5–0.9 的霾不触发 veto（AOD 0.9 → 4.31km > 3000m 阈值） | 阈值需标定 |
| GAP-3 | 单次散射 + 经验散射权重，非多重散射 | 需二流近似或 DISORT |
| GAP-4 | 云场无三维结构（6 环轴对称插值） | 需随机场或 DEM 栅格 |
| GAP-5 | `SunsetPhysicsEngine.ts` ≈3,500 行单文件 | 需拆成 5 段管线 |
| GAP-6 | 滑块重算 1.6s 在主线程（已加 180ms 防抖，但仍同步） | 需 Web Worker |
| GAP-7 | 无 CI / 无 ESLint | 需 workflow + config |
| GAP-8 | Chart.js 部分刻度仍在 canvas 上（已升 11px 但审计脚本覆盖不到） | 可接受 |
| GAP-9 | 时区与经度差 >2h 的地区（萨摩亚等）事件日期可能错一天 | 罕见，未修 |
| GAP-10 | 无依赖 CVE 扫描（本机无外网，`npm audit` 不可用） | 未验证 |

### 已被实测驳回、不算问题（避免重复报告）

审计时请先读 `CHANGELOG-physics.md` 对应章节，这些是**刻意的设计**：

| 看起来像 bug | 实测结论 | 出处 |
| --- | --- | --- |
| `coverAtObserverDistance` 在远端恒返回最远值 | 改成线性衰减会破坏「环透过率随距离单调不增」（T 从 0.75 跳回 1.00） | 第六轮 NEW-02 |
| 同层自消光不分段求和 | 分段会把 τ 按段数放大（29.8km→3.00，拆两段→5.99） | 第五轮 P1-5 |
| `maxRangeKm` 不截断到 `450−ringKm` | 截短会丢掉合法遮挡，整层阴天从 faint 被抬成 minor | 第五轮 P1-6 |
| `skyOpening` 用 `smoothstep(0.70,1.00,c)` 而非全量封堵 | 全量封堵把「黄金层+卷云」从 0.91 打到 0.79 | 第六轮 NEW-01 |
| `cloudLayerDirectTransmittance` 的 `D≤L` 分支「吞掉」微物理 | 实测全液态 vs 全冰差 10.31%（不是审查称的 1.0%）；`(1−c)+c·e^(−βD)` 是正确的破碎云物理 | 第七轮 P2-01 |
| `combinedCloudCover` 按角色内合成而非全层 | 不同角色在视野中上下叠加，全层并集是错的 | 第四轮 P1 |

---

## 5. 怎么验证「它是不是真的在算物理」

这是本项目最想被验证的问题。三条独立路径：

### 路径 A：物理不变量（离线，无需观测数据）

```bash
npx vitest run tests/invariants.test.ts   # 48 项
npx vitest run tests/golden.test.ts       # 10 项精确基线
```

可质疑点：这些不变量是我自己写的，可能「锁住了一个错误的方向」。
建议审计者**独立推导** 3–5 条应该成立的单调性/量纲关系，看代码是否满足。

### 路径 B：与独立实现对比（需要外网/离线数据）

| 对比对象 | 能验证什么 |
| --- | --- |
| `libRadtran` / DISORT 离线跑 20 组 | 二流近似与参考解的反射率 RMSE（目标 < 0.05） |
| MODIS / VIIRS COT 产品 | `inferCloudOpticalDepthFromRadiation` 的真实精度 |
| AERONET AOD | CAMS AOD 的偏差订正 |
| 实拍照片色温 | `theme.toneName` 的 hue 判定是否对（**唯一能验证 P1-01 的方法**） |

### 路径 C：数值审计（可用探针复现）

`scratch/` 下有 28 个 `.ts` 探针（另 1 个 `.mjs` 是字号审计脚本），
每个都可独立运行（`npx tsx scratch/xxx.ts`），对应一条结论。
它们**不在测试套件里**，是留给审计者的证据副本。

最值得跑的几个：

| 探针 | 验证什么 |
| --- | --- |
| `anchor-baseline.ts` | 10 个校准锚点的精确值（应与 `golden.test.ts` 一致到 4 位） |
| `ceiling-probe.ts` | 特定网格内的鲜艳度最大值，不能外推为全局上限 |
| `r7-p201.ts` | 全液态 vs 全冰的相态影响（10.31%） |
| `r7-ozone.ts` | 臭氧气团的角度依赖（90°→1.00，0°→13.55） |
| `r4-probe.ts` | 单层满铺密云的有效照明度（应 ≈ 0） |
| `r4-rings.ts` | 各环 station T 的取值（第七轮 P1-02 修复后已同源） |
| `tools/svg-font-audit.mjs` | SVG viewBox 缩放与 fontSize 的换算检查（`npm run audit:svg`） |

> 注：第五轮论证「同层自消光不能分段求和」的 `additivity-probe.ts` 未保留。
> 该结论的实测数字（29.8km→3.00 / 拆两段→5.99 / 拆三段→8.99）记录在
> `CHANGELOG-physics.md` 第五轮 P1-5，可据此重写探针复核。

---

## 6. 审计产出建议

如果你要写一份审计报告，希望它包含：

1. **数值复现**：你跑出来的测试数/构建大小/锚点值，与本文档的差异。
2. **物理推导**：对我给出的公式做独立推导，特别是
   `cloudLayerDirectTransmittance`、`ozoneShellAirmass`、`combinedCloudCover`。
3. **边界攻击**：极区、高海拔、缺测、NaN、0/1 极限。
4. **口径一致性**：同一个物理量在不同函数里是否用了同一套算法。
   历史上 7 轮审查里最高频的问题就是这一类。
5. **可复现的问题**：给出「跑这条命令 → 看到这个数 → 应该是那个数」。

**不需要**报告的事：格式化、命名风格、注释密度 —— 这些不构成风险。

---

## 7. 打包内容说明

本包（`aetherglow-core-<日期>-<commit>.zip`）包含：

```
✅ 全部源码（src/）
✅ 全部测试（tests/）与探针（scratch/）
✅ 工具（tools/）
✅ 配置（package.json / tsconfig.json / vite.config.ts / tailwind.config.ts / wrangler.toml）
✅ 文档（README / AGENTS / HANDOFF / CHANGELOG-physics / AUDIT / LICENSE）
✅ labels.example.csv（校准标签格式示例）

❌ node_modules/     （离线无法重装，故不打包；审计者需自备或联网 npm ci）
❌ dist/             （可复现产物，打包时排除；验证方式见第 1 节）
❌ .git/             （体积；commit 号已写在文件名里）
```

**自检脚本**：解压后在干净目录执行
```bash
npm ci && npm run typecheck && npm test && npm run audit:svg && npm run build
```
三者全过 + 427 项测试 = 包完整。

---

## 8. 版本与历史

| 轮次 | 审查方 | 问题数 | 修复 | 关键发现 |
| --- | --- | --- | --- | --- |
| 第一~三轮 | 外部 | 20+ | 全修 | 光路/云隙双重计算、环 T 口径分裂 |
| 第四轮 | 外部 | 20 | 全修 | COT 时间窗、风场符号、地下等压面 |
| 第五轮 | 外部 | 20 | 19（1 驳回） | 集合 `mid×0.3` 使阴天否决永不触发 |
| 第六轮 | 外部 | 12 | 11（1 改注释） | `skyOpening` 漏本层、朝霞 COT 高估 5° |
| 第七轮 | 子代理全量 | 24 | 21（2 驳回 1 误报） | **臭氧气团方向反转**、层带全重叠 |
| 第八轮 | 全量复核 | 9 P1 + 10 P2 + 测试/文档问题 | 已实施确定性修复；算法消融留待独立参考解 | 模型子集缓存、缺测三态、代表云块、光谱同源 |

每一轮的完整推导、实测数字、以及**被驳回的建议及其理由**都在
`CHANGELOG-physics.md`。这是本项目最有价值的文档 ——
它记录了「哪些看起来该改的地方，实测证明不能改」。

---

*本文档描述第八轮修复工作树，审查基线为 `main @ 556c3da`。
提交后请以最新 `git log`、`HANDOFF.md` 与实际跑测为准。*
