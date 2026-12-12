import { describe, expect, it } from 'vitest';
import {
  buildCrossSection,
  parseVerticalCloudProfile,
  precipitationOpticalDepth,
  predictSunset,
  rayMarchingTransmittance,
} from '../src/engine/SunsetPhysicsEngine';
import { directSunRgb, sampleSpectrum, viewPathRgb } from '../src/engine/optics';
import { LEVEL_KEYS } from '../src/engine/constants';
import type { ForecastBundle, ModelId } from '../src/engine/types';
import { buildScenario, type Scenario } from './calibrationScenarios';

const EVENT = Date.UTC(2026, 10, 3, 9, 5);
const scenario = (patch: Partial<Scenario> = {}): Scenario => ({
  name: '2026-12 audit', cover: {}, expect: [0, 2], ...patch,
});

function predict(bundle: ForecastBundle, compareModels: ModelId[] = ['ecmwf']) {
  return predictSunset({
    point: { lat: 31.23, lon: 121.47 }, mode: 'sunset', observerHeightM: 0,
    bundle, primaryModel: 'ecmwf', timezoneOffsetSeconds: 28800, timezone: 'Asia/Shanghai',
    locationLabel: '2026-12 audit', eventMs: EVENT,
    daily: { sunriseMs: null, sunsetMs: EVENT }, compareModels,
  });
}

describe('2026-12 审查：数据契约与几何', () => {
  it('近场标量只按有效样本归一，缺测环不稀释有效能见度', () => {
    const b = buildScenario(scenario({ visibilityM: 25000 }));
    for (const sample of b.models.ecmwf.rings[1].samples) {
      sample.visibilityM = 0;
      sample.scalarValid = { ...sample.scalarValid, visibilityM: false };
    }
    const p = parseVerticalCloudProfile(b, 'ecmwf', EVENT);
    expect(p.local.visibilityM).toBe(25000);
    expect(p.local.scalarSources.visibilityM).toBe('ecmwf');
  });

  it('合法物理零值不会被其他模型的非零值覆盖', () => {
    const a = buildScenario(scenario());
    const g = buildScenario(scenario(), 'gfs');
    a.models.gfs = g.models.gfs;
    for (const ring of a.models.ecmwf.rings) {
      for (const sample of ring.samples) {
        sample.freezingLevelM = 0;
        sample.scalarValid = { ...sample.scalarValid, freezingLevelM: true };
      }
    }
    for (const ring of a.models.gfs.rings) {
      for (const sample of ring.samples) {
        sample.freezingLevelM = 1500;
        sample.scalarValid = { ...sample.scalarValid, freezingLevelM: true };
      }
    }
    const p = parseVerticalCloudProfile(a, 'ecmwf', EVENT);
    expect(p.local.freezingLevelM).toBe(0);
    expect(p.local.scalarSources.freezingLevelM).toBe('ecmwf');
  });

  it('降水积分覆盖 5/10/15/20km 的完整尾段', () => {
    const b = buildScenario(scenario({ precip: 2 }));
    const rings = parseVerticalCloudProfile(b, 'ecmwf', EVENT).rings;
    expect(precipitationOpticalDepth(rings, 0, 5)).toBeCloseTo(0.156, 10);
    expect(precipitationOpticalDepth(rings, 0, 10)).toBeCloseTo(0.312, 10);
    expect(precipitationOpticalDepth(rings, 0, 15)).toBeCloseTo(0.468, 10);
    expect(precipitationOpticalDepth(rings, 0, 20)).toBeCloseTo(0.624, 10);
  });

  it('高原剖面只加一次地面高程，AGL 0/300 对应 MSL 3650/3950', () => {
    const b = buildScenario(scenario({ terrain: Array(6).fill(3650) }));
    b.localElevationM = 3650;
    expect(buildCrossSection(b, 'ecmwf', EVENT, -1, 0).observerMslM).toBe(3650);
    expect(buildCrossSection(b, 'ecmwf', EVENT, -1, 300).observerMslM).toBe(3950);
  });

  it('每个目标层的剖面汇总都与该层逐层透过率相同', () => {
    const b = buildScenario(scenario({ cover: { '300': 0.45 } }));
    for (const level of LEVEL_KEYS) {
      const section = buildCrossSection(b, 'ecmwf', EVENT, -1, 0, level);
      expect(section.ray.transmittance).toBe(section.ray.perLevelTransmittance[level]);
    }
  });
});

describe('2026-12 审查：局部时间有效性与晴空三态', () => {
  it.each([
    [30, true], [90, true], [91, false], [360, false],
  ])('唯一云量样本距目标 %i 分钟时 valid=%s', (gapMin, expected) => {
    const b = buildScenario(scenario({ cover: { '600': 1 } }));
    const staleSample = structuredClone(b.models.ecmwf.rings[0].samples[6]);
    staleSample.timeMs = EVENT - gapMin * 60000;
    for (const ring of b.models.ecmwf.rings) ring.samples = [structuredClone(staleSample)];
    const p = parseVerticalCloudProfile(b, 'ecmwf', EVENT);
    expect(p.rings[0].sample.cloudValid?.['600']).toBe(expected);
    expect(p.rings[0].sample.cloud['600']).toBe(expected ? 100 : 0);
  });

  it('单层有效且其余层缺测时是 unknown，不得判确定晴空', () => {
    const b = buildScenario(scenario());
    for (const ring of b.models.ecmwf.rings) {
      for (const sample of ring.samples) {
        sample.cloudValid = Object.fromEntries(LEVEL_KEYS.map((k) => [k, k === '600']));
      }
    }
    const p = parseVerticalCloudProfile(b, 'ecmwf', EVENT);
    expect(p.cloudState).toBe('unknown');
    expect(p.clearSky).toBe(false);
  });

  it('高原地下层被排除，所有可见层明确无云时允许 clear', () => {
    for (const ground of [500, 3650]) {
      const b = buildScenario(scenario({ terrain: Array(6).fill(ground) }));
      b.localElevationM = ground;
      const p = parseVerticalCloudProfile(b, 'ecmwf', EVENT);
      expect(p.rings[0].anyUnderground).toBe(true);
      expect(p.cloudState).toBe('clear');
      expect(p.clearSky).toBe(true);
    }
  });

  it('高原地下层缺测不会被当成这些层真实无云', () => {
    const b = buildScenario(scenario({ terrain: Array(6).fill(3650) }));
    b.localElevationM = 3650;
    for (const ring of b.models.ecmwf.rings) {
      for (const sample of ring.samples) {
        sample.cloudValid = Object.fromEntries(LEVEL_KEYS.map((k) => [k, !['1000', '925', '850', '700'].includes(k)]));
      }
    }
    expect(parseVerticalCloudProfile(b, 'ecmwf', EVENT).cloudState).toBe('clear');
  });
});


describe('2026-12 审查：代表云块、模型覆盖与光谱同源', () => {
  it('纯高云评分不受无关的本地 600hPa 高度影响', () => {
    const a = buildScenario(scenario({ cover: { '300': 0.7 } }));
    const b = buildScenario(scenario({ cover: { '300': 0.7 } }));
    for (const ring of b.models.ecmwf.rings) {
      for (const sample of ring.samples) sample.levelHeightM['600'] = 8000;
    }
    expect(predict(a).vividness).toBeCloseTo(predict(b).vividness, 12);
    expect(predict(a).debug.radiativeGeometry.cloudMslM).toBe(9200);
  });

  it('单源无交叉验证奖励；双源一致提高覆盖，分歧则降低置信度', () => {
    const a = buildScenario(scenario({ cover: { '600': 0.45, '500': 0.4 } }));
    const same = buildScenario(scenario({ cover: { '600': 0.45, '500': 0.4 } }), 'gfs');
    const different = buildScenario(scenario({ cover: { '600': 0.95, '500': 0.9, '400': 0.9 } }), 'gfs');
    const solo = predict(a);
    a.models.gfs = same.models.gfs;
    const consistent = predict(a, ['ecmwf', 'gfs']);
    a.models.gfs = different.models.gfs;
    const divergent = predict(a, ['ecmwf', 'gfs']);
    expect(solo.modelCoverage).toBe(0);
    expect(consistent.modelCoverage).toBe(1);
    expect(solo.primaryCompleteness).toBe(consistent.primaryCompleteness);
    expect(solo.confidence).toBeLessThan(consistent.confidence);
    expect(divergent.confidence).toBeLessThan(consistent.confidence);
    expect(solo.uncertainty).toBeGreaterThan(consistent.uncertainty);
  });

  it('预测快照光谱、统一生产函数和旧 RGB 包装逐点一致', () => {
    const p = predict(buildScenario(scenario({ cover: { '300': 0.7 } })));
    const geometry = p.debug.radiativeGeometry;
    const sampled = sampleSpectrum(geometry, p.debug.spectrum.wavelengthsNm);
    expect(p.debug.spectrum).toEqual(sampled);
    const rgbSpectrum = sampleSpectrum(geometry, [610, 550, 465]);
    const direct = directSunRgb(
      geometry.sunAltitudeDeg, geometry.cloudMslM, geometry.aod, geometry.angstrom,
      geometry.humidity, geometry.ozoneColumnDu, geometry.groundMslM,
    );
    const view = viewPathRgb(
      geometry.ringKm, geometry.cloudMslM, geometry.observerMslM,
      geometry.aod, geometry.angstrom, geometry.humidity, geometry.ozoneColumnDu, geometry.groundMslM,
    );
    expect(rgbSpectrum.direct).toEqual([direct.rgb.r, direct.rgb.g, direct.rgb.b]);
    expect(rgbSpectrum.view).toEqual([view.rgb.r, view.rgb.g, view.rgb.b]);
    rgbSpectrum.observed.forEach((value, i) => {
      expect(value).toBe(rgbSpectrum.direct[i] * rgbSpectrum.view[i]);
    });
  });
});


describe('2026-12 审查：诊断与否决口径', () => {
  it('能见度缺测时霾文案使用 AOD 反演值，不显示 0.0km', () => {
    const p = predict(buildScenario(scenario({ aod: 1.5, humidity: 85, visibilityM: 0 })));
    expect(p.veto.kind).toBe('haze');
    expect(p.veto.detail).toContain('有效能见度');
    expect(p.veto.detail).not.toContain('0.0km');
  });

  it('晴空保底也受雾否决，不能在 guards 之后写回高分', () => {
    const clean = predict(buildScenario(scenario({ visibilityM: 30000, humidity: 45 })));
    const fog = predict(buildScenario(scenario({ visibilityM: 500, humidity: 98 })));
    expect(fog.veto.kind).toBe('fog');
    expect(fog.vividness).toBeLessThan(clean.vividness * 0.65);
  });

  it('站点只累计到自身距离的降水 τ，并区分地影与超程', () => {
    const b = buildScenario(scenario({ precip: 2 }));
    const profile = parseVerticalCloudProfile(b, 'ecmwf', EVENT);
    const ray = rayMarchingTransmittance(4200, -1.5, profile.rings, Array(6).fill(4), { maxRangeKm: 80 });
    const station = ray.stations.find((s) => s.ringKm === 30)!;
    expect(station.cumulativeTau).toBeCloseTo(precipitationOpticalDepth(profile.rings, 0, 30), 10);
    expect(station.cumulativeTau).toBeLessThan(ray.opticalDepth);
    expect(ray.stations.find((s) => s.ringKm === 150)!.status).toBe('out-of-range');
    const shadow = rayMarchingTransmittance(4200, -4, profile.rings, Array(6).fill(0));
    expect(shadow.stations.map((s) => [s.ringKm, s.status])).toContainEqual([80, 'ground-shadow']);
    expect(shadow.stations.find((s) => s.ringKm === 80)!.terrainBlocked).toBe(false);
  });

  it('非整公里地形阻断详情仍包含实际地形和光线高度', () => {
    const p = predict(buildScenario(scenario({
      cover: { '600': 0.5, '500': 0.45 }, terrain: [4, 6000, 3400, 2800, 4200, 5000],
    })));
    expect(p.veto.kind).toBe('terrain');
    expect(p.veto.detail).toMatch(/地形 \d+m/);
    expect(p.veto.detail).toMatch(/光路仅 \d+m/);
  });
});
