# AetherGlow — 「博物学暮光图鉴」Archival Cloud Atlas 前端设计规范

> **版本**：v2.0 · Archival Monograph Edition (2026-12-11)  
> **美学原型**：19 世纪 Luke Howard《云的演变》博物图鉴 × *Monocle* / 瑞士印刷网格 × 日本建筑专著纸本排印  
> **核心价值**：在户外日落前 1–2 小时强阳光环境下具备极致可读性，同时以博物馆级纸本印刷质感承载大气光学与辐射传输数据。

---

## 1. 色彩系统（Archival Paper & Mineral Pigments）

所有前景色与背景色严格满足 **WCAG 2.1 AA（正文 ≥ 7:1 AAA，次要信息 ≥ 4.5:1 AA）**：

| 令牌名 | Hex / RGBA | 用途 | 对比度基准（对 `#FAF7F1`） |
| --- | --- | --- | --- |
| `--paper-ground` | `#F6F2EA` | 页面底色（温润档案棉纸） | — |
| `--paper-vellum` | `#FAF7F1` | 卡片主表面（浅羊皮纸） | — |
| `--paper-limestone` | `#EDE7DC` | 次级底面、表头、控件槽（石灰岩纸） | — |
| `--paper-inset` | `#E5DED0` | 凹槽背景、进度轨道底色 | — |
| `--ink-primary` | `#1C1B19` | 主标题、核心大数字、正文（浓墨炭黑） | **16.5 : 1 (AAA)** |
| `--ink-secondary` | `#46433D` | 说明段落、次级标签、图例（松烟灰墨） | **9.4 : 1 (AAA)** |
| `--ink-muted` | `#69645B` | 辅助注释、时间戳、坐标（淡墨） | **5.5 : 1 (AA+)** |
| `--rule-strong` | `#1C1B19` | 报头双线、图版主外框（1.5px / 1px） | — |
| `--rule-medium` | `rgba(28, 27, 25, 0.22)` | 卡片边框、图版内框、分栏竖线 | — |
| `--rule-hairline` | `rgba(28, 27, 25, 0.12)` | 表格横线、刻度线、弱分隔 | — |
| `--pigment-vermilion` | `#B23A1A` | 核心强调色、大烧/极品、活跃态、主曲线（矿物朱红） | **5.6 : 1 (AA+)** |
| `--pigment-vermilion-soft` | `rgba(178, 58, 26, 0.10)` | 朱红淡洗底色、高亮印章底 | — |
| `--pigment-ochre` | `#8B5613` | 黄金层、中烧、警告、次级高光（矿物赭金） | **5.7 : 1 (AA+)** |
| `--pigment-ultramarine` | `#274472` | 天空/臭氧/集合概率/交互次主色（暮光群青） | **9.1 : 1 (AAA)** |
| `--pigment-verdigris` | `#236B5E` | 实测正常、高置信度、适合出发（矿物石绿） | **5.9 : 1 (AA+)** |
| `--pigment-crimson` | `#A92B3A` | 否决阻断、地形遮挡、报错（矿物胭脂红） | **6.4 : 1 (AA+)** |

---

## 2. 排印系统（Editorial Serif × Technical Mono）

- **衬线展示体（`--font-serif`）**：`'Iowan Old Style', 'Palatino Linotype', 'Songti SC', 'STSong', 'Noto Serif CJK SC', Georgia, serif`
  - 用于报头刊名 `AetherGlow`、章节标题、城市主标题、Hero 巨型鲜艳度指数（`56px–72px`，`line-height: 0.96`）、拍摄判断印章与图版题注。
- **正文无衬线体（`--font-sans`）**：`'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', 'Inter', system-ui, sans-serif`
  - 用于说明文案、战术建议、按钮与表格内容，最小字号严格不低于 `11.5px`（正文 `13px–14px`，行高 `1.6`）。
- **精密等宽体（`--font-mono`）**：`'JetBrains Mono', 'SFMono-Regular', 'Cascadia Code', ui-monospace, monospace`
  - 强制 `font-variant-numeric: tabular-nums`，用于一切经纬度、时刻、太阳高度角、方位角、AOD、hPa 与图版编号（`PLATE I`、`FIG. 02`）。

---

## 3. 版面架构与图版语法（Monograph Grid & Plate Grammar）

1. **彻底告别圆角毛玻璃（`border-radius: 20px` + `blur`）**：
   - 全站采用瑞士印刷图版容器 `.atlas-plate`：`background: var(--paper-vellum)`、`border: 1px solid var(--rule-medium)`、`border-radius: 2px`（极微纸边倒角）、极克制纸面投影 `0 1px 2px rgba(28,27,25,0.04)`。
   - 重要章节与刊头使用**古典双线法则**（`.double-rule-top` / `.double-rule-bottom`：`2px solid #1C1B19` + `3px` 间距 + `1px solid #1C1B19`）。
2. **紧凑单层刊头（`TopBar`）**：
   - 顶部为经典博物刊报头：左侧铜版画观测台徽章（`observatory-emblem.webp`）+ `AetherGlow 穹霞` 衬线刊名 + `METEOROLOGICAL TWILIGHT ATLAS` 副标；右侧实时数据状态徽记 + 朝霞/晚霞切换器。
   - 下方紧贴一条极简细线控制栏（地点搜索弹窗、日期选择与“今天”快切、ECMWF/GFS/ICON 模型选择与强制刷新），总高度压缩且不显臃肿。
3. **首屏博物馆级三栏跨页（`HeroScore`）**：
   - **左栏（约 42%）**：装裱式石版画暮光图版（`hero-twilight-plate.webp`），外加古典细线坐标刻度边框（仰角刻度 + 方位标尺），并通过轻量混合层映射引擎实时计算的 CIE 1931 光谱色调与太阳高度角，底部附 `PLATE I · TWILIGHT HORIZON STUDY` 题注。
   - **中栏（约 31%）**：城市大标题、鲜艳度指数巨型衬线读数（`0.84`）配矿物朱红/石绿/淡墨判定印章（`值得出发` / `到场观察` / `暂缓出发`）、十阶细线刻度尺、综合评分与会烧概率并列账簿。
   - **右栏（约 27%）**：墨线表格化的《观测时刻与几何遥测表》（最佳拍摄时刻大读数、可拍时长、二烧概率与窗口、日落方位、峰值太阳高度、预测置信度环）。
4. **三大章节图版流**：
   - **CHAPTER I · PLATE II–III（光的路径与云属剖面）**：`RayMarchCard`（石版画风格 Canvas 大气光路剖面 + 精密刻度滑块）+ `CloudProfileCard`（嵌入卷云/高积云/层积云 3 幅定制博物图鉴石版画缩略图 + 墨线云量与透过率双层条 + 气溶胶表盘）。
   - **CHAPTER II · PLATE IV–V（时序曲线与外拍手账）**：`TimelineCard`（纸面墨线 Chart.js 强度曲线，朱红→群青光谱渐变填充 + 日出/日落对称时间轴）+ `TacticalCard`（铜版画风格罗盘 SVG + 焦段/曝光/滤镜外拍参数表）。
   - **CHAPTER III · PLATE VI–VIII（光谱证据、多源比对与 450km 极坐标天图）**：`DiagnosticsStudio`（光谱通量图版 + 逐层贡献墨线表 + 多模型离散区间）+ `SkyMapCard`（铜版画 450km 极坐标天图，保证全部 SVG 文字渲染尺寸 ≥ 11px）+ `MethodCard`（简明方法论脚注）。

---

## 4. 定制博物图鉴插图资产（`public/illustrations/`）

由 NanoBanana 绘制并经无损/高质量优化落盘至 `public/illustrations/`（严格本地同源加载，符合 CSP `img-src 'self' data:`）：
- `observatory-emblem.webp` — 报头铜版画浑天仪日落徽章
- `hero-twilight-plate.webp` — 首屏暮光地平线手绘石版画主图版
- `cloud-cirrus.webp` — 高空卷云（Cirrus）博物图版
- `cloud-altocumulus.webp` — 中层高积云黄金层（Altocumulus）博物图版
- `cloud-stratus.webp` — 低空层积云幕（Stratocumulus）博物图版

---

## 5. 工程与质量不可妥协底线

1. **零功能回归**：保留全部物理引擎、数据管线、Store 状态、极昼极夜 `!eventExists` 降级、日出 `[-40, +20]` 与日落 `[-20, +40]` 对称性、键盘可访问性与错误边界。
2. **测试与门禁**：`npm run typecheck` 0 错误、`npm test` 370/370 全绿、`npm run build` 0 警告、`npm run audit:svg` 0 警告（所有固定宽度 SVG 文字渲染字号 ≥ 11px）、`dist/illustrations/` 与 `dist/_headers` 完整随构建输出。
