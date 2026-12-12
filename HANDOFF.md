# aetherglow · 交接状态（HANDOFF.md）

> 跨会话、跨 Harness 的状态凭据；里程碑完成时覆写，全文约 40 行以内。

## 当前进度

第十二轮已完成：**独立复审计**（未使用任何子代理），修 2 个 P1 + 3 个 P2，
撤回 3 条此前误报。基线 `0ed2229` → 提交 `0a7750f`。
详见 `docs/AUDIT-2026-12-12-round2.md`。

本轮修的五条：
- **P1 `meanHue` 暗帧污染**：`colorChroma` 三通道 underflow 时返回 hue=0
  （语义是"无信息"），旧实现按 vividness 加权平均 → 实测这些帧占权重
  16.9%–53.6%（「全天无云」53.6%）。改用 `weightedCircularHue`：
  跳过不可测帧、按饱和度加权、圆弧均值（算术均值跨 0° 会跑到色环对侧）。
- **P1 `skyTheme` 标签语义**：`>32° → 紫粉烈焰` 名不符实（HSV 32–60°
  是黄橙）。实测 85781 组网格 hue 上限 211°，紫（270–330°）出现 0 次 ——
  物理可证（复合色是两个单调消光谱之积，550nm 夹在 610/465 之间）。
  改为按实际可达区间分档，蓝端单列「群青蓝调」。
- **P2 `selectTwilightPlate` 崩**：缺 `veto`/`tactical`/`rings` 任一即抛
  TypeError → `AppErrorBoundary` 白屏。改为统一存在性判定。
- **P2 大烧误配「二烧紫霞」**：第 7 步无条件复用该图版，而它 alt 明写
  「太阳位于地平线下方时」。加 `sunAltitudeDeg < 0` 守卫。
- **P2 6a 死门槛**：`afterglowProbability >= 0.58` 永不成立（实测上限
  0.433），改 0.45 与 UI 侧判据对齐；测试原用 0.72 这个不可达值当输入。

`VIVIDNESS_SCALE` 保持 **1.32**，未调标尺；10 项 golden 基线**全部未变**。

## 已验证通过

| 命令 / 检查 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过（0 错误） |
| `npm test` | **16 文件 / 406 项全通过**（原 376 + 新增 30） |
| `npm run build` | 成功；index 232.39 kB（gzip 78.20）/ vendor-react 142.90 / vendor-chart 153.01；CSS 44.06（gzip 9.67） |
| `npm run audit:svg` | 10 个固定宽度 SVG 节点，0 个低于 11px |
| 30 幅状态图版 | 30 个 webp 与声明一一对应；**定向探针验证 30/30 全部可达**（上一轮报的 17/30 是网格覆盖不足的低估） |
| 误报撤回 | `cloudLevelBands` 595m 空隙＝层间晴空，非缺陷；`meanHue`「紫粉不可达」实为标签语义错；`god-rays` 与 6c 不互斥但不矛盾 |
| 退化输入 | `selectTwilightPlate` 在缺 8 个字段 + veto.kind 越界 + vividness=NaN 下均不抛异常 |
| NaN/Inf | 320 组 AOD×PM×dust×RH 组合，0 组产生 NaN/Inf |
| 日出/日落镜像 | 同构型 vividness 差 0.00e+0，峰值帧太阳高度完全一致 |
| pigments 单一性 | `sectionRenderer` 复制表与 `cloudRoleColors.ts` 6 个色值全一致 |
| UI 色调名 | 全量 grep，无任何硬编码的旧标签 |

## 阻塞问题

- 仍无真实观测标签；`dual.calibration` 仍为 0，golden 只防漂移不证明准确率。
- **golden 夹具 `levelTempC` 全为空**（780/780 样本）→ 云相态逻辑在 golden 中
  0% 覆盖。补温度剖面会重算全部 10 个基线，需单独提交。
- 未执行 `npm run validate`（需外网 + 真实标签）。
- 分段云场消光、漫射覆盖率、空间一致积分、COT 重叠与多重散射未做算法消融。

## 下一步

1. 给 golden 夹具补温度剖面，让相态逻辑进入端到端基线（会整体重算基线，需单独提交）。
2. `Path 2` 的 `o3Airmass = 0.1 × rayAirmass` 缺物理推导（Path 1 用 20–25km
   球壳弦长积分）。改它会动所有含臭氧的基线，需单独评估。
3. 把 `sectionRenderer.ts` 的复制颜料值改成 import `cloudRoleColors.ts` 单源。
4. 修正 `AUDIT.md` / `AUDIT-2026-12-05.md` 中过期的行数与构建数字。
5. 建立真实标签集，用 rolling-origin 评估；再考虑二流/DISORT。

## 上次会话

- 日期：2026-12-12
- Harness：ZCode
- 备注：本轮按要求**未召唤子代理**，全部结论来自本机独立探针
  （`D:/dev/scratch/agprobe/probe1.ts` … `probe31.ts`）。dev 端口 5199。
