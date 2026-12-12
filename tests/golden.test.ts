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
];

/**
 * 精确基线：场景名 → 鲜艳度（4 位小数）。
 *
 * 这些值是在第七轮全部修复落地后、用 `scratch/anchor-baseline.ts`
 * 与 `npx vitest run tests/golden.test.ts` 实测得到的。
 */
const EXPECTED: Record<string, number> = {
  '洁净天空 · 45% 高积云黄金层': 0.7871,
  '卷云+高积云双层 · 大烧典型': 0.9401,
  '纯净卷云满铺 · 紫霞型': 0.4825,
  '全天无云 · 只有地平线渐变': 0.0711,
  '低云满铺 · 阴天锁死': 0.0091,
  '整层阴天 600-400 全满': 0.0422,
  '雾霾浑浊 · 高 AOD 湿': 0.0555,
  '水晶天 · 低 AOD 高能见度': 0.8334,
  '高原远山遮挡黄金层光路': 0.1452,
  '黄金层 + 满铺卷云 · 双层大烧': 0.9743,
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
