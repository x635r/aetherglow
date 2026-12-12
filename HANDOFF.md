# aetherglow · 交接状态（HANDOFF.md）

> 跨会话、跨 Harness 的状态凭据；里程碑完成时覆写，全文约 40 行以内。

## 当前进度

第九轮已完成：物理/数据/UI 全栈深度修复 + 「博物学暮光图鉴」前端重写。
审查基线为打包快照 `aetherglow-archival-atlas-20261211.zip`（97 文件，无 .git）。

第十轮（本次）并入「30 幅状态图版」前端更新：Hero 主视觉改为按预测结果动态选图
（`src/ui/shared/twilightPlates.ts`，30 个 id 分 5 类：8 否决态 / 2 极地 /
7 特殊现象 / 5 晴空微烧 / 8 中烧到大烧），并给 `/illustrations/*` 加 24h 缓存头。

此外完成两项独立复审计修复：
- **P1 云相态方向反转**：`cloudPhaseTauFactor` 的 `targetReffUm = 10 + iceFrac*12`
  写死 10µm 起点，而 400/300/250/200hPa 的 `LEVEL_MICROPHYSICS.reffUm` 已是
  22–30µm（本来就是冰晶值）→ 比值 >1 → 卷云 τ 被放大 1.22–1.5 倍，
  与函数自身契约（`<1 = 偏冰云更透明`）和「冰云是画布、水云是灰幕」相反。
  改为以 `baseReffUm` 为起点向 22µm 过渡，任意层 factor 恒 ≤1。
- **P2 τ 溢出**：`cloudLayerDirectTransmittance` 的 `c >= 1` 分支缺 `1e-12` 下限，
  `β·D` 大时 exp 下溢成 0 → `cloudLayerTau` = Infinity。实测 cover 0.999→1.000
  时 opticalDepth 从 27.63 跳到 Infinity。已与另两支统一 clamp。

`VIVIDNESS_SCALE` 保持 **1.32**，未调标尺。

## 已验证通过

| 命令 / 检查 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过（0 错误） |
| `npm test` | 15 文件 / **376** 项全通过 |
| `npm run build` | 成功；vendor-react 141.78 / vendor-chart 153.00 / index 210.00 kB（gzip 45.42 / 53.75 / 73.47），CSS 44.08 / gzip 9.68 |
| `npm run audit:svg` | 10 个固定宽度 SVG 节点，0 个低于 11px |
| 30 幅状态图版 | 30 个 webp 与声明一一对应（3.25 MB），bundle 含全部 30 路径；golden 10 场景 + 日出 4 场景命中 13 个 id |
| 独立数值探针 | beamAirmass 跨 α=0 连续、臭氧全区间单调、subColAirmass 50m 无断崖、cloudLitFactor 正仰角恒 1、sunrise/sunset 时间轴完美镜像（`sunset(-20)=2.94 == sunrise(+20)=2.94`） |
| 退化输入 | 7 种残缺 bundle（空 rings / 全 NaN / 全 null / 无气溶胶 / 无地形）均返回有限值 |
| 跨日正确性 | 上海/波特兰/奥克兰/纽约/雷克雅未克 10 个事件全部落在本地目标日期 |
| 极圈边界 | 北极点/南极/朗伊尔城/特罗姆瑟/中山站冬至均正确判为无事件 |

## 阻塞问题

- 仍无真实观测标签；`dual.calibration` 仍为 0，golden 只防漂移不证明准确率。
- **golden 夹具 `levelTempC` 全为空**（780/780 样本）→ 云相态逻辑在 golden 中 0% 覆盖，
  这是上述相态 bug 能长期存活的原因。仅有定向单测覆盖，端到端仍无带温度的基线。
- 未执行 `npm run validate`（需外网 + 真实标签）。
- 分段云场消光、漫射覆盖率、空间一致积分、COT 重叠与多重散射未做算法消融。

## 下一步

1. 给 golden 夹具补温度剖面，让相态逻辑进入端到端基线（会整体重算基线，需单独提交）。
2. 修正 `AUDIT.md` / `README` 中过期的行数与构建数字；`AUDIT-2026-12-05.md` 已被
   `AUDIT-2026-12-11.md` 取代。
3. 补 `CloudRoleColors` 在 `sectionRenderer.ts` 里的单一数据源（当前是数值一致的复制）。
4. 建立真实标签集，用 rolling-origin 评估；再考虑二流/DISORT。

## 上次会话

- 日期：2026-12-12
- Harness：ZCode
- 备注：修复均在解包副本 `D:/dev/scratch/ag-atlas-audit/` 上进行；本地 dev 端口见 `vite.config.ts`（5199）。
