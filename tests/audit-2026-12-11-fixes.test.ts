import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  aerosolImmersionFactor,
  beamAirmass,
  cloudLitFactor,
  cloudPhaseTauFactor,
  directBeamAirmass,
  ozoneShellAirmass,
  viewPathRgb,
} from '../src/engine/optics';
import { apparentAltitudeDeg, sunEvent } from '../src/engine/astro';
import { evaluateSpectral } from '../src/engine/spectral';
import {
  generateLightPathGrid,
  predictSunset,
} from '../src/engine/SunsetPhysicsEngine';
import { clearCache, loadForecastBundle } from '../src/data/openMeteo';
import { fetchOzoneColumn } from '../src/data/ozone';
import { useStore } from '../src/state/store';
import { dateGroupedCV } from '../tools/validate';
import { buildScenario, type Scenario } from './calibrationScenarios';
import type { EnsembleProbability } from '../src/data/ensemble';
import type { ModelId } from '../src/engine/types';

class MemoryStorage {
  private values = new Map<string, string>();
  get length() { return this.values.size; }
  clear() { this.values.clear(); }
  getItem(key: string) { return this.values.get(key) ?? null; }
  key(index: number) { return [...this.values.keys()][index] ?? null; }
  removeItem(key: string) { this.values.delete(key); }
  setItem(key: string, value: string) { this.values.set(key, String(value)); }
}

const scenario = (patch: Partial<Scenario>): Scenario => ({
  name: 'audit-2026-12-11',
  cover: {},
  expect: [0, 2],
  ...patch,
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('2026-12-11 回归：光学气柱、臭氧与受光连续性', () => {
  it('beamAirmass 在负切点区间单调不减且严格有界（≤380）', () => {
    for (const h of [780, 4200, 9200]) {
      for (const H of [8, 1.5]) {
        let prev = 0;
        for (const alpha of [5, 1, 0, -0.5, -1, -2, -3, -5, -8, -12]) {
          const m = beamAirmass(h, alpha, H);
          expect(Number.isFinite(m)).toBe(true);
          expect(m).toBeGreaterThanOrEqual(prev - 1e-9);
          expect(m).toBeLessThanOrEqual(380);
          prev = m;
        }
      }
    }
    // 跨 α=0 连续（无阶跃）
    const mPlus = beamAirmass(4200, 0.001, 8);
    const mZero = beamAirmass(4200, 0, 8);
    const mMinus = beamAirmass(4200, -0.001, 8);
    expect(Math.abs(mPlus - mZero)).toBeLessThan(0.05);
    expect(Math.abs(mMinus - mZero)).toBeLessThan(0.05);
  });

  it('ozoneShellAirmass 在负仰角下随太阳下沉单调递增且跨 0° 连续', () => {
    const alts = [30, 10, 2, 0, -0.5, -1.5, -3, -4.5, -6];
    let prev = 0;
    for (const alt of alts) {
      const m = ozoneShellAirmass(4200, alt);
      expect(m).toBeGreaterThanOrEqual(prev - 1e-9);
      expect(m).toBeLessThanOrEqual(60);
      prev = m;
    }
    expect(ozoneShellAirmass(4200, -4)).toBeGreaterThan(ozoneShellAirmass(4200, 0));
    expect(Math.abs(ozoneShellAirmass(4200, 0.001) - ozoneShellAirmass(4200, -0.001))).toBeLessThan(0.05);
  });

  it('朝霞时间轴采用 [-40, +20] 对称窗口，与晚霞 [-20, +40] 镜像', () => {
    const riseGrid = generateLightPathGrid(31.23, 121.47, Date.UTC(2026, 10, 3, 22, 15), 'sunrise');
    const setGrid = generateLightPathGrid(31.23, 121.47, Date.UTC(2026, 10, 3, 9, 5), 'sunset');
    expect(riseGrid.samples).toHaveLength(31);
    expect(riseGrid.samples[0].offsetMin).toBe(-40);
    expect(riseGrid.samples[riseGrid.samples.length - 1].offsetMin).toBe(20);
    expect(setGrid.samples[0].offsetMin).toBe(-20);
    expect(setGrid.samples[setGrid.samples.length - 1].offsetMin).toBe(40);
  });

  it('cloudLitFactor 在正仰角区间单调不减，不会随太阳升高反而变暗', () => {
    for (const h of [780, 4200, 9200]) {
      let prev = 0;
      for (const alt of [0, 0.5, 1, 2, 5, 10, 30]) {
        const lit = cloudLitFactor(h, alt, 'golden');
        expect(lit).toBeGreaterThanOrEqual(prev - 1e-9);
        expect(lit).toBeLessThanOrEqual(1);
        prev = lit;
      }
    }
  });

  it('cloudPhaseTauFactor：干空气不虚增透明度，高湿冰云光学厚度低于暖水云', () => {
    const humidIce = cloudPhaseTauFactor(-30, 90);
    const dryCold = cloudPhaseTauFactor(-30, 25);
    const dryWarm = cloudPhaseTauFactor(15, 25);
    const humidWarm = cloudPhaseTauFactor(15, 90);
    expect(dryCold).toBeCloseTo(1, 6);
    expect(dryWarm).toBeCloseTo(1, 6);
    expect(humidWarm).toBeCloseTo(1, 6);
    expect(humidIce).toBeLessThan(0.5);
    expect(humidIce).toBeLessThan(dryCold);
    // 传入 300hPa 静态冰晶基准半径 26µm 时不双重削减
    const cirrusRel = cloudPhaseTauFactor(-35, 90, 26);
    expect(cirrusRel).toBeGreaterThan(0.9);
    // **方向断言**（旧断言只能锁住「≥0.9」，1.18 和 1.0 都通过）：
    // 契约是「<1 = 偏冰云更透明」，任何层的 factor 都不得 >1。
    // 修复前 300hPa(26µm) 给 1.444、250hPa(30µm) 给 1.5 —— 冰云反而更厚。
    for (const baseReff of [10, 12, 16, 22, 26, 30]) {
      for (const [t, rh] of [[-50, 95], [-30, 80], [-15, 70], [0, 60], [20, 80]] as const) {
        const f = cloudPhaseTauFactor(t, rh, baseReff);
        expect(f, `baseReff=${baseReff}µm T=${t}°C → factor=${f} 不得 >1`).toBeLessThanOrEqual(1 + 1e-9);
      }
    }
    // 卷云层（base 已是冰晶半径）在任意温度下都恰好为 1，不应被放大
    expect(cloudPhaseTauFactor(-50, 95, 26)).toBeCloseTo(1, 9);
    expect(cloudPhaseTauFactor(-50, 95, 30)).toBeCloseTo(1, 9);
    // 低层暖水云在冰相时仍必须获得透明化增益（不能被上面的修复抹平）
    expect(cloudPhaseTauFactor(-40, 90, 10)).toBeLessThan(0.5);
  });

  it('Path 2 视线消光使用 AGL 气溶胶子柱：拉萨高原（3650m）同高度差消光显著强于按 MSL 误算', () => {
    // 拉萨地面 3650m，观测者 3650m，云在 4200m MSL（仅 550m AGL，深处气溶胶边界层内）
    const lhasaAgl = viewPathRgb(30, 4200, 3650, 0.4, 1.3, 55, 300, 3650);
    // 若误传 groundMslM=0（把 3650m 当高空），气溶胶按 exp(-3.65/1.5) 低估 >10 倍
    const wrongMsl = viewPathRgb(30, 4200, 3650, 0.4, 1.3, 55, 300, 0);
    expect(lhasaAgl.rgb.b).toBeLessThan(wrongMsl.rgb.b * 0.7);
    expect(lhasaAgl.rgb.r).toBeLessThan(wrongMsl.rgb.r * 0.8);
  });

  it('aerosolImmersionFactor 在 AOD=0 处连续且无突变', () => {
    const atZero = aerosolImmersionFactor(300, 0, 0);
    const nearZero = aerosolImmersionFactor(300, 1e-4, 0);
    expect(atZero).toBe(1);
    expect(Math.abs(atZero - nearZero)).toBeLessThan(1e-4);
    // 重霾贴地应显著削弱
    expect(aerosolImmersionFactor(300, 0.9, 6000)).toBeLessThan(0.6);
  });

  it('[P1-1] beamAirmass 在 cloudMslM <= 0 / hAglM === 0 且正仰角时使用正仰角公式且无跳变', () => {
    expect(beamAirmass(0, 45, 8)).toBeCloseTo(1.412, 2);
    expect(beamAirmass(0, 90, 1.5)).toBeCloseTo(1.000, 2);
    expect(Math.abs(beamAirmass(0, 45, 8) - beamAirmass(0.001, 45, 8))).toBeLessThan(1e-4);
    // 拉萨贴地云（3650m MSL, ground=3650m → hAglM=0）在 +15° 仰角下与 3651m 连续
    const a0 = directBeamAirmass(3650, 15, 900, 3650).aerosol;
    const a1 = directBeamAirmass(3651, 15, 900, 3650).aerosol;
    expect(a0).toBeLessThan(5);
    expect(Math.abs(a0 - a1)).toBeLessThan(0.05);
    // cloudMslM=0 跨 α=0 保持连续
    expect(Math.abs(beamAirmass(0, 0.001, 8) - beamAirmass(0, -0.001, 8))).toBeLessThan(0.1);
  });

  it('[P1-3] subColAirmass 在 100km 远距低仰角 49m→50m 处无 63x 阶跃，且保持高原 AGL 不变性', () => {
    const v49 = viewPathRgb(100, 49, 0, 0.3, 1.3, 55, 300, 0);
    const v50 = viewPathRgb(100, 50, 0, 0.3, 1.3, 55, 300, 0);
    expect(Math.abs(v49.rgb.r - v50.rgb.r)).toBeLessThan(0.02);
    expect(Math.abs(v49.rgb.g - v50.rgb.g)).toBeLessThan(0.02);
    expect(Math.abs(v49.rgb.b - v50.rgb.b)).toBeLessThan(0.02);
    // 同样 550m AGL 高度差：拉萨 3650m→4200m 气溶胶衰减仍显著强于误按 MSL=0 计算
    const lhasa = viewPathRgb(30, 4200, 3650, 0.4, 1.3, 55, 300, 3650);
    const seaLevelWrong = viewPathRgb(30, 4200, 3650, 0.4, 1.3, 55, 300, 0);
    expect(lhasa.rgb.b).toBeLessThan(seaLevelWrong.rgb.b * 0.7);
  });

  it('[P2-1] cloudLitFactor 在 alphaDeg <= -20°（含 -90° 奇点）直接返回 0', () => {
    expect(cloudLitFactor(9200, -90, 'high')).toBe(0);
    expect(cloudLitFactor(9200, -45, 'high')).toBe(0);
    expect(cloudLitFactor(9200, -20, 'high')).toBe(0);
    expect(cloudLitFactor(4200, -90, 'golden')).toBe(0);
  });

  it('[P2-2] apparentAltitudeDeg 在 [-2°, -1°] 平滑过渡，消除 -1.0° 处 0.65° 阶跃', () => {
    expect(apparentAltitudeDeg(-2.0)).toBe(-2.0);
    expect(apparentAltitudeDeg(-3.0)).toBe(-3.0);
    // -1.0° 两侧连续（无 0.65° 跳变）
    expect(Math.abs(apparentAltitudeDeg(-0.999) - apparentAltitudeDeg(-1.001))).toBeLessThan(0.01);
    // -2.0° 两侧连续
    expect(Math.abs(apparentAltitudeDeg(-1.999) - apparentAltitudeDeg(-2.001))).toBeLessThan(0.01);
    // 跨 [-2.5°, 5°] 严格单调递增
    let prev = -Infinity;
    for (let a = -2.5; a <= 5.0; a += 0.1) {
      const app = apparentAltitudeDeg(a);
      expect(app).toBeGreaterThan(prev);
      prev = app;
    }
  });

  it('[P1-2 & P2-3] 主引擎传入 baseReffUm 避免冰云双重削减，且 veto.penalty 报告实际平滑守卫因子', () => {
    // P1-2：300hPa 满铺冰云（-35°C, RH 85%）传入 baseReffUm=26 后，光学厚度不被双重压低
    const coldCirrus = buildScenario(scenario({ cover: { '300': 0.85 } }));
    const warmCirrus = buildScenario(scenario({ cover: { '300': 0.85 } }));
    for (const r of coldCirrus.models.ecmwf.rings) {
      for (const s of r.samples) {
        s.levelTempC['300'] = -35;
        s.levelHumidity = { ...s.levelHumidity, '300': 85 };
      }
    }
    for (const r of warmCirrus.models.ecmwf.rings) {
      for (const s of r.samples) {
        s.levelTempC['300'] = -2;
        s.levelHumidity = { ...s.levelHumidity, '300': 85 };
      }
    }
    const coldPred = predictSunset({
      point: { lat: 31.23, lon: 121.47 },
      mode: 'sunset',
      observerHeightM: 0,
      bundle: coldCirrus,
      primaryModel: 'ecmwf',
      timezoneOffsetSeconds: 28800,
      timezone: 'Asia/Shanghai',
      locationLabel: 'cold-cirrus',
      eventMs: Date.UTC(2026, 10, 3, 9, 5),
      daily: { sunriseMs: null, sunsetMs: Date.UTC(2026, 10, 3, 9, 5) },
      compareModels: ['ecmwf'],
    });
    const warmPred = predictSunset({
      point: { lat: 31.23, lon: 121.47 },
      mode: 'sunset',
      observerHeightM: 0,
      bundle: warmCirrus,
      primaryModel: 'ecmwf',
      timezoneOffsetSeconds: 28800,
      timezone: 'Asia/Shanghai',
      locationLabel: 'warm-cirrus',
      eventMs: Date.UTC(2026, 10, 3, 9, 5),
      daily: { sunriseMs: null, sunsetMs: Date.UTC(2026, 10, 3, 9, 5) },
      compareModels: ['ecmwf'],
    });
    // 300hPa 的 base reff 已经是冰晶半径 26µm —— τ_full 本来就按冰云算过。
    //
    // **上一版这里断言的是「冷卷云比暖卷云更厚」**（注释写 factor≈1.18），
    // 那是错的方向：卷云只可能是冰云，把温度降到 −35°C 不该让它变得更不透明。
    // 1.18 来自 `targetReffUm = 10 + iceFrac*12` 写死 10µm 起点，
    // 当 base=26 时 target=22 < base，比值 >1，等于「冰云比水云更厚」。
    //
    // 修复后：卷云层 factor 恒为 1.0（τ 不再被放大），因此冷/暖卷云的
    // 自身透过率应当相等；而**低层**冰相仍然获得透明化增益。
    const coldT = coldPred.layers.find((l) => l.key === '300')!.transmittance;
    const warmT = warmPred.layers.find((l) => l.key === '300')!.transmittance;
    expect(coldT).toBeCloseTo(warmT, 6);

    // P2-3：lowDeck=81% 处于平滑过渡带内，veto.penalty 必须报告实际平滑因子（>0.3 且 <1），而非硬编码 0.3
    const transitionLow = predictSunset({
      point: { lat: 31.23, lon: 121.47 },
      mode: 'sunset',
      observerHeightM: 0,
      bundle: buildScenario(scenario({ cover: { '925': 0.81, '600': 0.45 } })),
      primaryModel: 'ecmwf',
      timezoneOffsetSeconds: 28800,
      timezone: 'Asia/Shanghai',
      locationLabel: 'low-transition',
      eventMs: Date.UTC(2026, 10, 3, 9, 5),
      daily: { sunriseMs: null, sunsetMs: Date.UTC(2026, 10, 3, 9, 5) },
      compareModels: ['ecmwf'],
    });
    expect(transitionLow.veto.kind).toBe('low-cloud-lock');
    expect(transitionLow.veto.penalty).toBeGreaterThan(0.35);
    expect(transitionLow.veto.penalty).toBeLessThan(0.95);
  });
});

describe('2026-12-11 回归：天文窗口、光谱、地形分流与端到端边界', () => {
  it('sunEvent 在 24h 本地窗口内正确定位波特兰、上海与极区', () => {
    // 波特兰 (UTC-8)，本地 2026-11-03 00:00 = 2026-11-03T08:00Z
    const portlandDay = Date.UTC(2026, 10, 3, 8, 0);
    const portlandSet = sunEvent(portlandDay, 45.52, -122.68, 'sunset');
    const portlandRise = sunEvent(portlandDay, 45.52, -122.68, 'sunrise');
    expect(portlandSet).not.toBeNull();
    expect(portlandRise).not.toBeNull();
    expect(portlandSet!).toBeGreaterThanOrEqual(portlandDay);
    expect(portlandSet!).toBeLessThan(portlandDay + 86400000);
    expect(portlandRise!).toBeGreaterThanOrEqual(portlandDay);
    expect(portlandRise!).toBeLessThan(portlandDay + 86400000);

    // 上海 (UTC+8)，本地 2026-11-03 00:00 = 2026-11-02T16:00Z
    const shanghaiDay = Date.UTC(2026, 10, 2, 16, 0);
    const shanghaiSet = sunEvent(shanghaiDay, 31.23, 121.47, 'sunset');
    expect(shanghaiSet).not.toBeNull();
    expect(shanghaiSet!).toBeGreaterThanOrEqual(shanghaiDay);
    expect(shanghaiSet!).toBeLessThan(shanghaiDay + 86400000);

    // 斯瓦尔巴极夜 (78.22°N, 12月)：返回 null
    const polarNight = sunEvent(Date.UTC(2026, 11, 21, 0, 0), 78.22, 15.63, 'sunset');
    expect(polarNight).toBeNull();
  });

  it('spectral.ts：颗粒物缺测屏蔽 cleanBoost，洁净海风微量扬尘不误判 dusty', () => {
    const unmeasured = evaluateSpectral(0.06, 0, 0, 45, 35, true, undefined, 300, false, false);
    const measured = evaluateSpectral(0.06, 5, 4, 45, 35, true, undefined, 300, false, true);
    expect(unmeasured.crystal).toBe(false);
    expect(unmeasured.saturationGain).toBeLessThan(measured.saturationGain);

    // 洁净空气（AOD=0.10, PM2.5=2, dust=8）：虽 dust/(pm+dust)=0.8，但绝对浓度低，不得误判 dusty
    const cleanBreeze = evaluateSpectral(0.10, 2, 8, 50, 30);
    expect(cleanBreeze.tone).not.toBe('dusty');
  });

  it('地形否决：600hPa 黄金层被远山切断时准确否决，600hPa 无云的纯 300hPa 高云不被误杀', () => {
    const blockedGolden = predictSunset({
      point: { lat: 31.23, lon: 121.47 },
      mode: 'sunset',
      observerHeightM: 0,
      bundle: buildScenario(scenario({
        cover: { '600': 0.5, '500': 0.45 },
        terrain: [4, 6000, 3400, 2800, 4200, 5000],
      })),
      primaryModel: 'ecmwf',
      timezoneOffsetSeconds: 28800,
      timezone: 'Asia/Shanghai',
      locationLabel: 'golden-blocked',
      eventMs: Date.UTC(2026, 10, 3, 9, 5),
      daily: { sunriseMs: null, sunsetMs: Date.UTC(2026, 10, 3, 9, 5) },
      compareModels: ['ecmwf'],
    });
    expect(blockedGolden.veto.kind).toBe('terrain');
    expect(blockedGolden.vividness).toBeLessThan(0.45);

    const pureHighCirrus = predictSunset({
      point: { lat: 31.23, lon: 121.47 },
      mode: 'sunset',
      observerHeightM: 0,
      bundle: buildScenario(scenario({
        cover: { '300': 0.75 },
        terrain: [4, 6000, 3400, 2800, 4200, 5000],
      })),
      primaryModel: 'ecmwf',
      timezoneOffsetSeconds: 28800,
      timezone: 'Asia/Shanghai',
      locationLabel: 'high-cirrus-clear',
      eventMs: Date.UTC(2026, 10, 3, 9, 5),
      daily: { sunriseMs: null, sunsetMs: Date.UTC(2026, 10, 3, 9, 5) },
      compareModels: ['ecmwf'],
    });
    expect(pureHighCirrus.veto.kind).toBe('none');
    expect(pureHighCirrus.vividness).toBeGreaterThan(0.25);
  });

  it('南半球（悉尼）与极夜 eventExists=false 端到端 predictSunset 均稳定有限', () => {
    const sydneyEvent = sunEvent(Date.UTC(2026, 10, 2, 13, 0), -33.87, 151.21, 'sunset')!;
    expect(sydneyEvent).not.toBeNull();
    const sydneyBundle = buildScenario(scenario({ cover: { '600': 0.45, '500': 0.4 } }));
    const shiftSyd = sydneyEvent - Date.UTC(2026, 10, 3, 9, 5);
    for (const r of sydneyBundle.models.ecmwf.rings) {
      r.point = { lat: -33.87, lon: 151.21 };
      for (const s of r.samples) s.timeMs += shiftSyd;
    }
    for (const r of sydneyBundle.models.ecmwf.aerosol) {
      r.point = { lat: -33.87, lon: 151.21 };
      for (const s of r.samples) s.timeMs += shiftSyd;
    }
    const sydPred = predictSunset({
      point: { lat: -33.87, lon: 151.21 },
      mode: 'sunset',
      observerHeightM: 0,
      bundle: sydneyBundle,
      primaryModel: 'ecmwf',
      timezoneOffsetSeconds: 11 * 3600,
      timezone: 'Australia/Sydney',
      locationLabel: 'Sydney',
      eventMs: sydneyEvent,
      eventExists: true,
      daily: { sunriseMs: null, sunsetMs: sydneyEvent },
      compareModels: ['ecmwf'],
    });
    expect(Number.isFinite(sydPred.vividness)).toBe(true);
    expect(sydPred.vividness).toBeGreaterThan(0.4);

    // 极夜 eventExists: false（78.22°N 12 月）
    const polarFallbackMs = Date.UTC(2026, 11, 21, 11, 0);
    const polarBundle = buildScenario(scenario({ cover: { '600': 0.5 } }));
    const shiftPolar = polarFallbackMs - Date.UTC(2026, 10, 3, 9, 5);
    for (const r of polarBundle.models.ecmwf.rings) {
      r.point = { lat: 78.22, lon: 15.63 };
      for (const s of r.samples) s.timeMs += shiftPolar;
    }
    for (const r of polarBundle.models.ecmwf.aerosol) {
      r.point = { lat: 78.22, lon: 15.63 };
      for (const s of r.samples) s.timeMs += shiftPolar;
    }
    const polarPred = predictSunset({
      point: { lat: 78.22, lon: 15.63 },
      mode: 'sunset',
      observerHeightM: 0,
      bundle: polarBundle,
      primaryModel: 'ecmwf',
      timezoneOffsetSeconds: 3600,
      timezone: 'Arctic/Longyearbyen',
      locationLabel: 'Longyearbyen',
      eventMs: polarFallbackMs,
      eventExists: false,
      daily: { sunriseMs: null, sunsetMs: null },
      compareModels: ['ecmwf'],
    });
    expect(Number.isFinite(polarPred.vividness)).toBe(true);
    expect(polarPred.vividness).toBeLessThan(0.15);
  });
});

describe('2026-12-11 回归：数据层缓存、臭氧钳制、Store 与交叉验证', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', new MemoryStorage());
  });

  it('openMeteo.ts：过期缓存子集刷新不损坏 modelsPresent', async () => {
    const apiName: Record<ModelId, string> = {
      ecmwf: 'ecmwf_ifs025', gfs: 'gfs_seamless', icon: 'icon_seamless',
    };
    const forecastResp = (models: ModelId[]) =>
      Array.from({ length: 6 }, (_, ring) => {
        const hourly: Record<string, unknown> = { time: ['2026-11-03T17:00'] };
        for (const m of models) {
          hourly[`cloud_cover_600hPa_${apiName[m]}`] = [40];
          hourly[`geopotential_height_600hPa_${apiName[m]}`] = [4200 + ring];
        }
        return {
          latitude: 31.23, longitude: 121.47, elevation: 4,
          timezone: 'Asia/Shanghai', utc_offset_seconds: 28800, hourly,
        };
      });
    const airResp = () =>
      Array.from({ length: 6 }, () => ({
        utc_offset_seconds: 28800,
        hourly: { time: ['2026-11-03T17:00'], aerosol_optical_depth: [0.15] },
      }));

    const fetchMock = vi.fn((url: string) => {
      if (url.includes('/forecast?')) {
        const models = (Object.keys(apiName) as ModelId[]).filter((m) =>
          new URL(url).searchParams.get('models')?.split(',').includes(apiName[m]),
        );
        return Promise.resolve(new Response(JSON.stringify(forecastResp(models)), { status: 200 }));
      }
      if (url.includes('air-quality-api')) {
        return Promise.resolve(new Response(JSON.stringify(airResp()), { status: 200 }));
      }
      return Promise.resolve(new Response(JSON.stringify({ elevation: [4, 5, 6, 7, 8, 9] }), { status: 200 }));
    });
    vi.stubGlobal('fetch', fetchMock);
    clearCache();

    const base = { point: { lat: 31.2304, lon: 121.4737 }, dateISO: '2026-11-03', mode: 'sunset' as const };
    // 先加载 ecmwf+gfs 写入缓存
    await loadForecastBundle({ ...base, models: ['ecmwf', 'gfs'] });

    // 人为把缓存时间戳改老（模拟过期）
    const cacheKey = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!)
      .find((k) => k.startsWith('aetherglow:v'));
    expect(cacheKey).toBeDefined();
    const cachedObj = JSON.parse(localStorage.getItem(cacheKey!)!);
    cachedObj.t = Date.now() - 8 * 3600 * 1000;
    localStorage.setItem(cacheKey!, JSON.stringify(cachedObj));

    // 只请求子集 ['ecmwf'] 触发过期刷新，随后再请求 ['ecmwf', 'gfs'] 应补拉 gfs 而非误以为已存在
    const refreshed = await loadForecastBundle({ ...base, models: ['ecmwf'] });
    expect(refreshed.bundle.models.ecmwf.rings[0].samples).toHaveLength(1);

    const callsBefore = fetchMock.mock.calls.length;
    const withGfs = await loadForecastBundle({ ...base, models: ['ecmwf', 'gfs'] });
    expect(fetchMock.mock.calls.length).toBeGreaterThan(callsBefore);
    expect(withGfs.bundle.models.gfs.rings[0].samples).toHaveLength(1);
  });

  it('ozone.ts：未来日期请求钳制到当前 UTC 且过滤未来时刻不泄露', async () => {
    const now = Date.now();
    const futureMs = now + 7 * 86400000;
    const todayIso = new Date(now).toISOString().slice(0, 10).replace(/-/g, '');
    const pastHourKey = new Date(now - 2 * 3600000).toISOString().slice(0, 13).replace(/[-T:]/g, '');
    const futureHourKey = new Date(now + 4 * 3600000).toISOString().slice(0, 13).replace(/[-T:]/g, '');

    let requestedUrl = '';
    const fetchMock = vi.fn((url: string) => {
      requestedUrl = url;
      return Promise.resolve(new Response(JSON.stringify({
        properties: {
          parameter: {
            TO3: {
              [pastHourKey]: 315,
              [futureHourKey]: 499, // 未来泄露哨兵值，必须被过滤
            },
          },
        },
      }), { status: 200 }));
    });
    vi.stubGlobal('fetch', fetchMock);

    const res = await fetchOzoneColumn({ lat: 31.23, lon: 121.47 }, futureMs, undefined, true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const parsedUrl = new URL(requestedUrl);
    expect(parsedUrl.searchParams.get('end')).toBe(todayIso);
    expect(parsedUrl.searchParams.get('time-standard')).toBe('UTC');
    expect(res).not.toBeNull();
    expect(res!.totalColumnDu).toBe(315);
    expect(res!.observedAtMs).toBeLessThanOrEqual(now);
  });

  it('store.ts：recompute() 保留已有 ensemble 结果且不重复拉取网络', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const b = buildScenario(scenario({ cover: { '600': 0.5, '500': 0.45 } }));
    const fakeEnsemble: EnsembleProbability = {
      probability: 0.72,
      members: 50,
      p10: 0.4,
      p50: 0.68,
      p90: 0.92,
      source: 'ecmwf-ensemble',
      peakOffsetP10: -4,
      peakOffsetP50: 0,
      peakOffsetP90: 6,
    };

    useStore.setState({
      query: {
        point: { lat: 31.23, lon: 121.47 },
        label: 'Shanghai',
        dateISO: '2026-11-03',
        mode: 'sunset',
        observerHeightM: 0,
        primaryModel: 'ecmwf',
        models: ['ecmwf'],
      },
      bundle: b,
      resolved: {
        eventMs: Date.UTC(2026, 10, 3, 9, 5),
        azimuthDeg: 250,
        exists: true,
        mode: 'sunset',
        localDayStartUtcMs: Date.UTC(2026, 10, 2, 16),
      },
      tzOffsetSeconds: 28800,
      tzName: 'Asia/Shanghai',
      ozoneDu: 300,
      ensemble: fakeEnsemble,
      prediction: null,
    });

    useStore.getState().recompute();
    const pred = useStore.getState().prediction;
    expect(pred).not.toBeNull();
    expect(useStore.getState().ensemble).toEqual(fakeEnsemble);
    expect(pred!.dual.ensemble?.probability).toBe(0.72);
    expect(pred!.dual.ensemble?.members).toBe(50);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('validate.ts：dateGroupedCV 单类别日期折的合并混淆矩阵与 pooledOutTss 不退化', () => {
    // 每天只有单一类别样本（单折 TSS 无法算或退化），但跨折合并后正负样本齐全
    const dates = [
      '2026-10-01', '2026-10-01',
      '2026-10-02', '2026-10-02',
      '2026-10-03', '2026-10-03',
      '2026-10-04', '2026-10-04',
    ];
    const preds = [0.85, 0.15, 0.88, 0.92, 0.08, 0.10, 0.89, 0.94];
    const obs   = [1,    0,    1,    1,    0,    0,    1,    1];

    const cv = dateGroupedCV(dates, preds, obs, 3);
    expect(cv).not.toBeNull();
    expect(cv!.length).toBe(3);
    expect(cv!.pooledConfusion.tp).toBeGreaterThan(0);
    expect(cv!.pooledConfusion.tn).toBeGreaterThan(0);
    expect(Number.isFinite(cv!.pooledOutTss)).toBe(true);
    expect(cv!.pooledOutTss).toBeGreaterThan(0.8);
  });
});
