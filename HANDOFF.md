# AetherGlow 交接

## 当前进度

第十三轮复审计完成（基 `f44ef37` → 提交 `cf79310`）。
第三方 12 条修复主张**逐条复核全部属实**，但引入 1 条 P1 回归与 1 条 P2 新缺陷，
均已修复。详见 [本轮审计](docs/AUDIT-2026-12-13-round2.md) 与
[第三方审计](docs/AUDIT-2026-12-13.md)。

本轮修的：
- **P1 缺测标量被当成有效 0**：`interpolateHourly.pickScalar` 用
  「缺标记即有效」，取值侧又 `?? 0` → 字段不存在被判成 0。
  生产路径显式写 `scalarValid` 所以只在**旧 localStorage 缓存**触发
  （TCWV 等后加字段）。后果：`boundaryLayerM=0` 让 `aboveBoundaryLayer`
  恒 false（高原霾否决失效，第七轮 P1-04 的回归路径）、TCWV=0 把
  `tcwvFactor` 钳到 0.8 下界、`scalarSources` 误标虚高置信度。
  改为三态判据；引擎侧 `weightedScalar` 同步加固。
- **P2 滑块跨模式钳制**：`setScrub` 优先用 `prediction.mode`（旧），
  切朝霞拖到 −40 会被拉回 −20。改为两个 mode 一致时才用 `prediction`。

保留标尺 1.32 与原有 golden 基线。

## 已验证通过

| 命令 / 检查 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过（0 错误） |
| `npm test` | **18 文件 / 427 项全通过**（第三方 418 + 本轮新增 9） |
| `npm run build` | 成功；index 233.05 kB（gzip 78.62）/ vendor-react 142.90 / vendor-chart 153.01；CSS 44.32（gzip 9.70） |
| `npm run audit:svg` | 10 个固定宽度 SVG 节点，0 个低于 11px |
| 缺测三态 | 旧缓存形态 / 显式缺测 / 主源有值 / 合法零值 四种情形全部正确 |
| `offsetAt` | 半时区（−3:30、+5:45、+13:45）、+14h、夏令时、未知名回退均精确 |
| 逐环归一覆盖率 | 全有效 0.946 → 仅 1 环 0.738 → 全缺 0.000，单调 |
| 高原霾否决 | 拉萨 3650m + vis 2km，BLH 有效/缺测均正确触发 `haze` |
| `peakWindow` | 孤立峰 0min、全达标 60min、分离亮段只看主峰 |
| `interp` 边界 | 首/中/末精确命中与左右越界 7 个用例全对 |

## 阻塞问题

- 无独立实测标签和固定起报批次，未跑联网 `validate`。会烧估计未校准。
- 观测光路臭氧比例（`0.1 × rayAirmass`）、多次散射、云厚度仍是经验假设。
- golden 夹具 `levelTempC` 全为空，相态逻辑端到端仍 0% 覆盖
  （第三方新增的合成剖面用例是单点，不是基线）。

## 下一步

1. 收集分提前量（T−24h / T−6h / T−1h）快照与独立相机标签，按站点与时间留出。
2. 复查日期变更线附近的首轮布点，以及集合部分时段缺测。
3. `interpolateHourly` 里 `levelTempC` / `levelHumidity` 仍靠 NaN 过滤而非
   `scalarValid`，判据与其它字段不统一（当前无缺陷，属一致性整理）。

## 上次会话

2026-12-13 · ZCode（本轮未使用子代理）

