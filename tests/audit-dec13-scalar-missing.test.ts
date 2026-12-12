/**
 * 第十三轮复审计（2026-12-13）—— 缺测标量的三态语义
 * ===========================================================================
 * 背景：第三方提交 `f44ef37` 把跨模型借值从数据层搬到引擎
 * （`parseVerticalCloudProfile` 的 `borrowScalar`），意图正确，但引入了一条
 * **回归路径**：
 *
 * `interpolateHourly` 的 `pickScalar` 用
 *   `samples.map((s) => s.scalarValid?.[field] ?? true)`
 * 把「没有有效性标记」一律当成**有效**，而取值侧是 `fn(s)` 里的 `?? 0`。
 * 两者合起来 = **字段不存在 → 有效值 0**。
 *
 * 生产路径里 `openMeteo` 对每个标量都显式写 `scalarValid`，所以只在
 * 「旧版 localStorage 缓存」上触发：`totalColumnWaterVapour` /
 * `boundaryLayerM` / `freezingLevelM` 是后来才加的字段，旧缓存里既没有键、
 * 也没有 `scalarValid` 条目。
 *
 * 实测后果（主源缺这三个字段、对照源有值）：
 *   · TCWV 当作 0 kg/m² → `tcwvFactor` 钳到 0.8 下界（最干端）
 *   · BLH 当作 0 → `aboveBoundaryLayer` 恒为 false
 *     → 高原站点霾/雾否决整条失效（第七轮 P1-04 的回归路径）
 *   · FLH 当作 0 → 云相态判据吃到假零度层
 *   · `scalarSources` 误标成主源，置信度按「主源自有数据」虚高
 */
import { describe, expect, it } from 'vitest';
import { parseVerticalCloudProfile, predictSunset } from '../src/engine/SunsetPhysicsEngine';
import { LEVEL_KEYS } from '../src/engine/constants';
import { buildScenario } from './calibrationScenarios';
import type { Scenario } from './calibrationScenarios';
import { resolveEvent, offsetAt } from '../src/data/openMeteo';

const EVENT_MS = Date.UTC(2026, 10, 3, 9, 5);
const BASE_SC: Scenario = { name: 'borrow', cover: { '600': 0.45 }, expect: [0, 2] };

/**
 * 构造「主源缺标量、对照源有值」的 bundle。
 *
 * @param mode 'legacy-cache' 模拟旧 localStorage：字段被删掉、scalarValid 为空
 *             'explicit-missing' 模拟新路径：字段有值但 scalarValid=false
 */
function bundleWithMissingScalars(mode: 'legacy-cache' | 'explicit-missing', primaryProvided = false) {
  const bundle: any = buildScenario(BASE_SC, 'ecmwf');
  bundle.models.gfs = buildScenario(BASE_SC, 'gfs').models.gfs;

  const donor = { visibilityM: 23000, boundaryLayerM: 900, freezingLevelM: 4000, totalColumnWaterVapour: 40 };
  for (const ring of bundle.models.gfs.rings) {
    for (const s of ring.samples) {
      Object.assign(s, donor);
      s.scalarValid = {
        visibilityM: true,
        boundaryLayerM: true,
        freezingLevelM: true,
        totalColumnWaterVapour: true,
      };
    }
  }

  for (const ring of bundle.models.ecmwf.rings) {
    for (const s of ring.samples) {
      if (mode === 'legacy-cache') {
        // 旧缓存：这些字段压根不存在
        delete s.visibilityM;
        delete s.boundaryLayerM;
        delete s.freezingLevelM;
        delete s.totalColumnWaterVapour;
        delete s.scalarValid;
      } else {
        // 新路径：字段有占位值，但显式标记缺测
        s.visibilityM = 0;
        s.boundaryLayerM = 0;
        s.freezingLevelM = 0;
        s.totalColumnWaterVapour = 0;
        s.scalarValid = {
          visibilityM: false,
          boundaryLayerM: false,
          freezingLevelM: false,
          totalColumnWaterVapour: false,
        };
      }
      if (primaryProvided) {
        s.visibilityM = 18000;
        s.boundaryLayerM = 500;
        s.freezingLevelM = 3000;
        s.totalColumnWaterVapour = 25;
        s.scalarValid = {
          visibilityM: true,
          boundaryLayerM: true,
          freezingLevelM: true,
          totalColumnWaterVapour: true,
        };
      }
    }
  }
  return bundle;
}

const BORROWABLE = ['visibilityM', 'boundaryLayerM', 'freezingLevelM', 'totalColumnWaterVapour'] as const;

describe('缺测标量的三态语义（不得把"字段不存在"当成有效 0）', () => {
  it('旧缓存缺字段时必须借对照源的值，并如实标注来源', () => {
    const profile = parseVerticalCloudProfile(bundleWithMissingScalars('legacy-cache'), 'ecmwf', EVENT_MS, 4);
    expect(profile.local.visibilityM).toBeCloseTo(23000);
    expect(profile.local.boundaryLayerM).toBeCloseTo(900);
    expect(profile.local.freezingLevelM).toBeCloseTo(4000);
    expect(profile.local.totalColumnWaterVapour).toBeCloseTo(40);
    for (const f of BORROWABLE) {
      expect(profile.local.scalarSources[f], `${f} 应标注借自 gfs`).toBe('gfs');
    }
  });

  it('显式标记缺测时也必须借值（新旧两条路径行为一致）', () => {
    const profile = parseVerticalCloudProfile(bundleWithMissingScalars('explicit-missing'), 'ecmwf', EVENT_MS, 4);
    expect(profile.local.boundaryLayerM).toBeCloseTo(900);
    expect(profile.local.totalColumnWaterVapour).toBeCloseTo(40);
    for (const f of BORROWABLE) expect(profile.local.scalarSources[f]).toBe('gfs');
  });

  it('主源自己有值时不借值，来源必须是主源', () => {
    const profile = parseVerticalCloudProfile(
      bundleWithMissingScalars('legacy-cache', true),
      'ecmwf',
      EVENT_MS,
      4,
    );
    expect(profile.local.boundaryLayerM).toBeCloseTo(500);
    expect(profile.local.totalColumnWaterVapour).toBeCloseTo(25);
    for (const f of BORROWABLE) expect(profile.local.scalarSources[f]).toBe('ecmwf');
  });

  /**
   * 真正合法的 0 必须被接受。
   *
   * `boundaryLayerM = 0` 在物理上对应「逆温贴地 / 夜间稳定边界层」，
   * 是真实观测而不是缺测。判据必须是「字段存在且为有限数」，
   * 不能写成 `> 0` —— 否则会把这个真实值误判为缺测去借别人的。
   */
  it('显式有效的 0 必须被当作真实观测，不得被借值覆盖', () => {
    const bundle = bundleWithMissingScalars('explicit-missing');
    for (const ring of bundle.models.ecmwf.rings) {
      for (const s of ring.samples) {
        s.boundaryLayerM = 0;
        s.scalarValid = { ...s.scalarValid, boundaryLayerM: true };
      }
    }
    const profile = parseVerticalCloudProfile(bundle, 'ecmwf', EVENT_MS, 4);
    expect(profile.local.boundaryLayerM).toBe(0);
    expect(profile.local.scalarSources.boundaryLayerM).toBe('ecmwf');
  });
});

describe('边界层高度缺测不得让高原霾否决失效', () => {
  /**
   * 这是上述缺陷最重要的下游后果，单列一条。
   *
   * `aboveBoundaryLayer = boundaryLayerM > 0 && observerAglM > boundaryLayerM + 150`。
   * 若缺测被当成 0，该式恒为 false，于是「观测者在边界层之上」永远不成立，
   * 反过来也意味着雾/霾的 `visEligible` 计算失去正确的分层依据。
   * 第七轮 P1-04 修的就是 MSL/AGL 混淆导致高原站点霾否决整条失效。
   */
  function lhasaPredict(blh: number, blhValid: boolean) {
    const bundle: any = buildScenario({ name: 'lhasa', cover: {}, expect: [0, 2] }, 'ecmwf');
    bundle.localElevationM = 3650;
    for (const t of bundle.terrain) t.elevationM = 3650;
    for (const ring of bundle.models.ecmwf.rings) {
      for (const s of ring.samples) {
        s.visibilityM = 2000;
        s.boundaryLayerM = blh;
        s.scalarValid = { visibilityM: true, boundaryLayerM: blhValid };
        for (const k of LEVEL_KEYS) s.levelHeightM[k] = (s.levelHeightM[k] ?? 0) + 3650;
      }
    }
    return predictSunset({
      point: { lat: 29.652, lon: 91.1721 },
      mode: 'sunset',
      observerHeightM: 0,
      bundle,
      primaryModel: 'ecmwf',
      timezoneOffsetSeconds: 8 * 3600,
      timezone: 'Asia/Shanghai',
      locationLabel: 'Lhasa',
      eventMs: EVENT_MS,
      daily: { sunriseMs: null, sunsetMs: EVENT_MS },
      compareModels: ['ecmwf'],
    });
  }

  it('地面站 + 2km 能见度必须触发 haze 否决（BLH 有效/缺测均如此）', () => {
    expect(lhasaPredict(900, true).veto.kind).toBe('haze');
    // 缺测时不能凭空变成"站在边界层之上" → 仍应否决
    expect(lhasaPredict(0, false).veto.kind).toBe('haze');
  });
});

describe('offsetAt：观测地民用时区', () => {
  it('半时区与非常规偏移必须精确', () => {
    const ms = Date.UTC(2026, 0, 15, 12);
    expect(offsetAt(ms, 'Asia/Kolkata', 0)).toBe(5.5 * 3600);
    expect(offsetAt(ms, 'America/St_Johns', 0)).toBe(-3.5 * 3600);
    expect(offsetAt(ms, 'Asia/Kathmandu', 0)).toBe(5.75 * 3600);
    expect(offsetAt(ms, 'Pacific/Kiritimati', 0)).toBe(14 * 3600);
  });

  it('夏令时切换前后取当天的真实偏移', () => {
    const winter = Date.UTC(2026, 0, 15, 12);
    const summer = Date.UTC(2026, 6, 15, 12);
    expect(offsetAt(winter, 'America/New_York', 0)).toBe(-5 * 3600);
    expect(offsetAt(summer, 'America/New_York', 0)).toBe(-4 * 3600);
    expect(offsetAt(summer, 'Europe/London', 0)).toBe(3600);
  });

  it('无法解析的时区名回退到传入偏移，不抛异常', () => {
    const ms = Date.UTC(2026, 0, 15);
    expect(offsetAt(ms, 'Not/AZone', 12345)).toBe(12345);
    expect(offsetAt(ms, undefined, 28800)).toBe(28800);
    expect(offsetAt(ms, '', 28800)).toBe(28800);
  });

  it('纽约春进当天：本地零点用冬季偏移、日落用夏令时偏移', () => {
    const event = resolveEvent({ lat: 40.71, lon: -74 }, '2026-03-08', 'sunset', -5 * 3600, 'America/New_York');
    // 3/8 00:00 EST = 05:00 UTC
    expect(event.localDayStartUtcMs).toBe(Date.UTC(2026, 2, 8, 5));
    // 3/8 的日落已进入 EDT（-4）
    expect(offsetAt(event.eventMs, 'America/New_York', -5 * 3600)).toBe(-4 * 3600);
    expect(event.exists).toBe(true);
  });
});
