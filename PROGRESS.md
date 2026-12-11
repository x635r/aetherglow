# PROGRESS.md · 会话中断快照（2026-12-11 20:25）

> 用户关机，会话中止。本文记录**此刻的真实状态**，供下次接力。
> 完整审计结论见 `docs/AUDIT-2026-12-11.md`（19,539 B，已写完）。

---

## 1. 当前进度

**本次任务**：他人改动了项目（35 个文件 + 4 个新文件，全部**未提交**），
要求「先打包 zip 供他人审计，同时自己详细审计」。

**已完成**：

| 项 | 状态 |
| --- | --- |
| 打包工作树为审计 zip | ✅ `D:/dev/artifacts/aetherglow-audit-20261211-bf6c9a2.zip` |
| 干净目录解包验证 | ✅ typecheck 0 错误 / 348 测试 / build hash 一致 |
| 独立审计（物理主链） | ✅ 完成，5 个 P1/P2 已定位并复现 |
| 浏览器实测 UI | ✅ 1440px / 375px 截图 + 字号 + 溢出 + ARIA 键盘 |
| 写审计报告 | ✅ `docs/AUDIT-2026-12-11.md` |
| 两个子代理（数据层 / UI） | ⚠ **未返回结果，已随关机丢失** |

**未做**：未修复任何问题、未提交、未推送、未部署。工作树保持他人留下的原状。

---

## 2. 已修改的文件

**我没有修改任何源码。** 工作树里的改动全部是他人留下的。

我在审计过程中**新增**了一个文件：

- `docs/AUDIT-2026-12-11.md`（未跟踪，19,539 B）—— 本次独立复审计报告

**临时产物（可删）**：

| 路径 | 说明 |
| --- | --- |
| `D:/dev/scratch/ag-verify-20261211/` | 解包验证目录（含 node_modules junction） |
| `D:/dev/scratch/ag-base-556c3da/` | 556c3da 的 git worktree（用于交叉验证基线） |
| `D:/dev/scratch/ag-fix-probe/` | 打过「层带修复」补丁的副本（含 node_modules junction） |
| `D:/dev/scratch/agold` | worktree，标记 prunable，可 `git worktree prune` |

> 清理时注意：三个目录都有 `node_modules` junction，
> 必须先 `cmd //c "rmdir node_modules"` 再删目录，否则报「Device or resource busy」。

**他人留下的改动（保持不变）**：

- 已修改 35 个文件：`src/engine/{optics,SunsetPhysicsEngine,types,astro,constants}.ts`、
  `src/data/openMeteo.ts`、`src/state/store.ts`、`src/ui/**`（11 个）、
  `src/render/sectionRenderer.ts`、`src/styles/index.css`、`src/App.tsx`、
  `tests/**`（7 个）、`tools/validate.ts`、文档 4 个、scratch 3 个
- 未跟踪 4 个：`docs/AUDIT-2026-12-05.md`、`docs/AUDIT-2026-12-11.md`（我的）、
  `tests/audit-2026-12.test.ts`、`tests/cache-models.test.ts`

---

## 3. 验证结果（会话退出前实测）

```
npm.cmd run typecheck  → 0 错误
npm.cmd test           → 13 文件 / 348 项全通过
npm.cmd run build      → index-CwNq6Oqj.js 450.63 kB / gzip 157.95 kB
                         index-DzIp07tH.css 41.87 kB / gzip 10.03 kB
node scratch/svg-font-audit.mjs → 0 个低于 11px
```

**审计包**：`D:/dev/artifacts/aetherglow-audit-20261211-bf6c9a2.zip`
- 435,938 B / 98 文件
- SHA256 `6319826cb82e74cf31210ba6546059c037f9d8e30ea01b0571e8b2bb8514c8d4`
- 打包时点是 `docs/AUDIT-2026-12-11.md` **写入前**，所以包里没有这份报告。
  若要连带报告一起给别人，需重新打包（`git archive` 只打包已跟踪文件，
  该报告是未跟踪状态，需先 `git add` 或用临时索引）。

---

## 4. 审计发现（摘要，详见报告）

### P1（3 项）

| 编号 | 问题 | 位置 |
| --- | --- | --- |
| P1-01 | `meanHue` 三档色相标签物理不可达：峰值 hue 20.2° 却标「紫粉烈焰」；真紫色在 52920 组扫描里仅 0.15% 可达 | `SunsetPhysicsEngine.ts:2497/:3348` |
| P1-02 | 层带中线划分留下 595 m 无主高度带，α=−1.5° 丢 16.6% 掠射光路（44.7km） | `SunsetPhysicsEngine.ts:148` |
| P1-03 | 平坦地面上地影被判成 `blockedAtKm`（8/46 个角度），触发「远山遮蔽」veto 与 ×0.22 | `SunsetPhysicsEngine.ts:935-944` |

### P2（6 项）

| 编号 | 问题 |
| --- | --- |
| P2-01 | golden 2 项基线漏更新（0.0091→0.0095、0.1452→0.1449），靠 5e-4 容差侥幸通过 |
| P2-02 | `cloudLayerTau` 在 `cover=1` 时下溢 `Infinity`（13% 参数组合） |
| P2-03 | 置信度公式：加一个分歧模型反而比单源更自信（+4.5pp） |
| P2-04 | 构建数字文档与实测不符（CHANGELOG / AUDIT.md / AUDIT-2026-12-05） |
| P2-04b | P(会烧) 在 V ≥ 0.55 后恒为 97%，5 个不同等级同值 |
| P2-05 | AUDIT.md 行数/探针数全部过期 |

### 已验证正确（12 项）

`cloudState` 三态、90min 时效、光谱同源、代表云块、afterglowWindow 判空、
`refLevel` 透传、站点降水 τ、`noUnusedLocals`、字号 11px、无横向溢出、
ARIA tabs 键盘、竞态守卫 —— 全部通过，报告第 3 节有证据。

---

## 5. 下一步

**接力开场**：先读 `AGENTS.md` + `HANDOFF.md` + `docs/AUDIT-2026-12-11.md`。

**立即可做（改动小、已验证方案）**：

1. **P1-03 地影误判** —— 用已存在但零消费者的 `RayStation.status` 分流：
   只有 `terrain-blocked` 进 veto / ×0.22，`ground-shadow` 只影响后续采样站。
2. **P1-02 层带间隙** —— `cloudLevelBands` 里 `hi: Math.min(ceil, levelH + halfM)`
   改为 `hi: ceil`。已在副本验证：golden 9/10 过，`卷云+高积云双层` 0.9401→0.9395
   需同步基线。
3. **P2-01** —— 改两个 golden 数字 + 一行 `GOLDEN_CHANGELOG`。
4. **P2-02** —— `cloudLayerTau` 的 `c>=1` 分支补 `clamp(..., 1e-12, 1)`。

**需要设计决策（不要仓促改）**：

5. **P1-01 hue 三档** —— 当前是死路。换成峰值 hue 也只能得到橙红到淡金，
   得不到紫色。若产品要「紫粉」，必须引入 `b/g` 比值或 afterglow 通道。
6. **P2-03 置信度** —— 乘性竞争是设计问题：多一个模型到底该加分还是只该减分？
7. **P2-04b P(会烧)** —— 饱和本身合理，是 UI 语义错位。改成分档或换 `gradeIfBurn`。

**务必确认后再做**：提交 / 推送 / 部署（用户未授权本次改动）。

---

## 6. 上次会话

- 日期：2026-12-11
- Harness：ZCode
- 备注：用户关机中断。两个审计子代理未返回结果。
  所有审计结论均由我独立复现，不依赖子代理。
