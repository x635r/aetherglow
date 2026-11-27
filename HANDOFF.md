# aetherglow · 交接状态（HANDOFF.md）

> 跨会话、跨 Harness 的状态凭据；里程碑完成时覆写，全文约 40 行以内。

## 当前进度

全量代码审查（子代理读完全部源码）给出 2 P0 + 9 P1 + 13 P2，
**已修复 21 项**；2 项实测驳回、1 项误报（理由见 `CHANGELOG-physics.md` 第七轮）。

- 分支 `main`
- 生产站 https://aetherglow.pages.dev（部署后核对 `index-*.js` 哈希）
- **GitHub 推送不会自动触发 Pages 构建**，仍需手动 `wrangler pages deploy dist`

## 已验证通过

| 命令 | 结果 |
| --- | --- |
| `npm.cmd test` | 11 文件 / **323** 项，全通过 |
| `npm.cmd run typecheck` | 通过（已开 `noUnusedLocals` / `noUnusedParameters`） |
| `npm.cmd run build` | 成功；JS 452.59 kB / gzip 157.88 kB |
| `tsx scratch/anchor-baseline.ts` | 10 个锚点全部在区间内，与 golden 基线一致到 4 位 |
| golden 灵敏度 | `VIVIDNESS_SCALE` +1% → 10 项全部失败（证明能抓漂移） |
| 浏览器 1280px | 最小字号 11px、InfoTip 无裁剪、ARIA tabs + 方向键生效、无横向溢出 |

## P0 修复要点（详见 `CHANGELOG-physics.md` 第七轮）

1. **P0-01** 臭氧气团方向反转（正午恒 13.42、黄昏反而更低）→ 改球壳弦长积分，
   正午 1.00 / 地平线 13.55。DU 220 vs 550 现在差 18%（此前 0%）。
2. **P0-02** 相邻等压面厚度带 9 组**全部重叠**（最多 3750m）→ 改相邻层中线分界。

## 阻塞问题

- 仍无真实历史观测标签；golden 基线只保证「不再漂移」，不证明准确率。
- **P1-03 未彻底解决**：能见度缺测时 AOD 0.5–0.9 的霾仍不触发 veto
  （AOD 0.9 反演 4.31km > 3000m 阈值）。这是阈值标定问题，需真实标签才能定。
- Open-Meteo 免费额度是真瓶颈（单次 106.5 单位，5000/小时 ≈ 46 次）。

## 下一步

1. **阶段一（最高优先）**：照片 EXIF → 标签采集 → 样本外校准。
   在此之前所有物理改进都无法被证明是改进。
2. 引擎拆分（`SunsetPhysicsEngine.ts` 仍 3300+ 行）+ Worker 化。
3. 二次散射替代 `skyOpening`；DEM 视域替代 6 环线采样。

## 上次会话

- 日期：2026-11-28
- Harness：ZCode
- 备注：第七轮全量审查修复 21 项。P2-01「微物理被 D≤L 吞掉」实测驳回
  （全液态 vs 全冰差 10.31%，非审查所称 1.0%）；P2-04 为误报。
  purity 改连续 logistic 后重标定 VIVIDNESS_SCALE 1.31→1.32，
  上限实测从 1.2088 回落到 1.0665。
