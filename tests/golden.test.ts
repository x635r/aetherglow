/**
 * 数值回归基线（golden snapshot）
 * ===========================================================================
 * 为什么必须有这个文件（第七轮 P1-09）：
 *
 * 现有的 `calibration.test.ts` 只断言「落在 ±20–30% 的宽区间内」——
 * 实测 0.901 / 0.914 / 0.963 都能"通过"。任何 10% 级别的物理回归
 * 都会静默溜过去。六轮修复全靠人工跑 `scratch/*-probe.ts` 复核，
 * 一旦漏跑，回归就看不见。
 *
 * 这里冻结**精确值**（4 位小数）。任何物理常数改动都会让它失败 ——
 * 这是刻意的：改物理就必须显式更新基线，并在提交信息里说明理由。
 *
 * 更新基线：
 *   1. 跑 `npx vitest run tests/golden.test.ts` 看 diff
 *   2. 确认新值符合物理预期（跑 scratch/anchor-baseline.ts 看锚点区间）
 *   3. 更新本文件的 EXPECTED 表，并在 `GOLDEN_CHANGELOG` 里记一行原因
 */
import { describe, expect, it } from 'vitest';
import { SCENARIOS, run } from './calibrationScenarios';

/**
 * 基线变更记录 —— 每次改 EXPECTED 必须加一行。
 *
 * 格式：`日期 · 原因 · 影响范围`
 */
const GOLDEN_CHANGELOG = [
  '2026-11-19 · 建立基线（第六轮 3fafd82 之后）',
  '2026-11-28 · 第七轮：臭氧气团改弦长积分（P0-01）、层带改中线分界（P0-02）、'
    + 'BLH 用 AGL（P1-04）、能见度缺测用真实 AOD（P1-03）、'
    + 'PM/dust 缺测不判水晶天（P1-05）、漫射通道补 phase/cot（P1-06）、'
    + 'purity 改连续 logistic（P1-01）→ 重标定 VIVIDNESS_SCALE 1.31→1.32',
  '2026-12-05 · 第八轮：Path 1/2 共用最佳环代表云块，云量汇总有效零值参与一致性校验；'
    + '测试夹具的低/中/高汇总改由对应等压面派生；不调 VIVIDNESS_SCALE',
  '2026-12-11 · 第九轮：beamAirmass 跨 α=0 C0 衔接与负切点单调有界（≤380）、'
    + 'ozoneShellAirmass 负仰角平滑单调、cloudLitFactor 正仰角单调与散射尾平滑渐入、'
    + 'cloudPhaseTauFactor 仅衰减冰相且按相对基准半径缩放、远环球面局地太阳角、'
    + 'Path 2 AGL 气溶胶子柱与地形否决 600hPa 主层/纯高云分流；不调 VIVIDNESS_SCALE',
  '2026-12-11 · 第九轮复审修复：主引擎 cloudPhaseTauFactor 接入 LEVEL_MICROPHYSICS baseReffUm（P1-2），'
    + 'Path 2 subColAirmass 改为 C∞ 指数路径积分并以地平切线气柱封顶（P1-3），'
    + 'beamAirmass 正仰角贴地分支修正（P1-1）；不调 VIVIDNESS_SCALE',
  '2026-12-12 · 第十轮独立复审计：修正 cloudPhaseTauFactor 的相态方向反转'
    + '（targetReff 原先写死 10µm 起点，导致 400/300/250/200hPa 卷云 factor>1、τ 被放大 '
    + '1.22–1.5×；改为以 baseReffUm 为起点向 22µm 过渡，任意层 factor ≤1）；'
    + 'cloudLayerDirectTransmittance 的 c≥1 分支补 1e-12 下限（原会下溢成 Infinity）。'
    + '仅「黄金层+满铺卷云」受影响 1.1113→1.1108 与「低云满铺」0.0091→0.0092，'
    + '其余 8 项因夹具无温度剖面而不经过相态分支；不调 VIVIDNESS_SCALE',
];

/**
 * 精确基线：场景名 → 鲜艳度（4 位小数）。
 *
 * 这些值是在第七轮全部修复落地后、用 `scratch/anchor-baseline.ts`
 * 与 `npx vitest run tests/golden.test.ts` 实测得到的。
 */
const EXPECTED: Record<string, number> = {
  '洁净天空 · 45% 高积云黄金层': 0.8095,
  '卷云+高积云双层 · 大烧典型': 0.9685,
  '纯净卷云满铺 · 紫霞型': 0.4893,
  '全天无云 · 只有地平线渐变': 0.0711,
  '低云满铺 · 阴天锁死': 0.0092,
  '整层阴天 600-400 全满': 0.0434,
  '雾霾浑浊 · 高 AOD 湿': 0.0307,
  '水晶天 · 低 AOD 高能见度': 0.8561,
  '高原远山遮挡黄金层光路': 0.1372,
  // 2026-12-12：相态方向修复后实测 1.1108117。原基线 1.1113 与该值相差
  // 4.9e-4，已贴住 5e-4 容差（余量仅 2%），属危险的「侥幸通过」。
  '黄金层 + 满铺卷云 · 双层大烧': 1.1108,
};

/** 允许的绝对偏差。取 5e-4 —— 比 4 位小数的舍入误差略大，但远小于任何物理改动。 */
const TOLERANCE = 5e-4;

describe('数值回归基线（golden）', () => {
  it('GOLDEN_CHANGELOG 必须在改基线时同步更新', () => {
    expect(GOLDEN_CHANGELOG.length).toBeGreaterThan(0);
  });

  for (const sc of SCENARIOS) {
    const expected = EXPECTED[sc.name];
    it(`${sc.name} → ${expected?.toFixed(4) ?? '未登记'}`, () => {
      if (expected === undefined) {
        throw new Error(
          `场景「${sc.name}」没有基线值。新增场景时必须先在 EXPECTED 里登记，` +
            `否则它就游离在任何回归保护之外。`,
        );
      }
      const actual = run(sc);
      expect(
        Math.abs(actual - expected),
        `${sc.name}: 实际 ${actual.toFixed(6)}，基线 ${expected.toFixed(4)}。` +
          `若这是有意的物理改动，请更新 EXPECTED 并在 GOLDEN_CHANGELOG 记一行原因。`,
      ).toBeLessThanOrEqual(TOLERANCE);
    });
  }

  it('基线表不得包含已删除的场景（防止陈旧条目掩盖新场景）', () => {
    const liveNames = new Set(SCENARIOS.map((s) => s.name));
    for (const name of Object.keys(EXPECTED)) {
      expect(liveNames.has(name), `EXPECTED 里的「${name}」已不在 SCENARIOS 中`).toBe(true);
    }
  });

  /**
   * **灵敏度自检**：证明这套基线真的能抓到漂移。
   *
   * 这条测试故意在一个已知场景上施加 1% 扰动，断言它会被检测到。
   * 若将来有人把 TOLERANCE 放大到失去意义，这条会先失败。
   */
  it('基线灵敏度：真实引擎的定标参数 +1% 必须可被检测', () => {
    const sc = SCENARIOS.find((s) => s.name.includes('水晶天'))!;
    const baseline = run(sc);
    const drifted = run(sc, 0, 1.32 * 1.01);
    expect(Math.abs(drifted - baseline)).toBeGreaterThan(TOLERANCE);
    expect(drifted / baseline).toBeCloseTo(1.01, 6);
  });
});
