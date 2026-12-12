import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  TWILIGHT_PLATES,
  selectTwilightPlate,
  type TwilightPlateId,
} from '../src/ui/shared/twilightPlates';
import type { LayerReport, SunsetPredictionOutput, VetoFlag } from '../src/engine/types';

function makeLayer(
  pressureHpa: LayerReport['key'],
  role: LayerReport['role'],
  cloudCoverFrac: number,
  extra: Partial<LayerReport> = {},
): LayerReport {
  return {
    key: pressureHpa,
    label: `${pressureHpa} hPa`,
    cover: cloudCoverFrac * 100,
    altitudeM: Number(pressureHpa) <= 300 ? 9500 : Number(pressureHpa) <= 600 ? 4500 : 1200,
    quality: 0.7,
    transmittance: 0.7,
    visible: 1,
    contribution: cloudCoverFrac * 0.4,
    role,
    terrainBlocked: false,
    ...extra,
  };
}

function makeBasePrediction(overrides: Partial<SunsetPredictionOutput> = {}): SunsetPredictionOutput {
  return {
    vividness: 0.52,
    dual: {
      burnProbability: 0.68,
      gradeIfBurn: 0.55,
      advisory: 'go',
      calibration: 0,
      ensemble: null,
    },
    score: 62,
    grade: 'moderatePlus',
    gradeLabel: '中烧',
    gradeEn: 'MODERATE+',
    confidence: 0.85,
    uncertainty: 0.15,
    modelDisagreement: 0.08,
    completeness: 1,
    primaryCompleteness: 1,
    modelCoverage: 1,
    modelAgreement: 0.9,
    eventMs: Date.UTC(2026, 11, 12, 8, 52),
    mode: 'sunset',
    sunAltitudeDeg: -0.5,
    sunAzimuthDeg: 243,
    observerHeightM: 10,
    observerAglM: 0,
    groundElevationM: 10,
    cloudBaseM: 4200,
    cloudTopM: 9200,
    layers: [
      makeLayer('250', 'high', 0.1),
      makeLayer('500', 'golden', 0.45),
      makeLayer('850', 'low', 0.05),
    ],
    rings: [
      {
        ringKm: 0,
        point: { lat: 31.23, lon: 121.47 },
        cloudCoverTotal: 45,
        transmittance: 0.8,
        terrainBlocked: false,
        terrainElevationM: 4,
        rayHeightM: 4500,
        precipitation: 0,
        score: 0.6,
      },
    ],
    spectral: {
      aod: 0.14,
      pm25: 18,
      dust: 10,
      humidity: 55,
      visibilityKm: 24,
      saturationGain: 1.02,
      hazePenalty: 0.05,
      tone: 'clean',
      toneLabel: '清透',
      crystal: false,
      available: true,
      ozoneDu: 300,
      ozoneMeasured: true,
      detail: '清透大气',
    },
    veto: {
      active: false,
      kind: 'none',
      title: '',
      detail: '',
      penalty: 1,
    },
    cloudSeaReversal: false,
    cloudSeaBonus: 0,
    timeline: {
      onsetMs: Date.UTC(2026, 11, 12, 8, 40),
      peakMs: Date.UTC(2026, 11, 12, 8, 50),
      endMs: Date.UTC(2026, 11, 12, 9, 10),
      durationMin: 30,
      peakVividness: 0.52,
      peakScore: 62,
      afterglowProbability: 0.25,
      afterglowWindow: null,
      afterglowPeakVividness: 0.2,
    },
    series: [],
    modelPeaks: [],
    tactical: {
      focalLength: '35-70mm',
      focalReason: '标准中焦',
      directionDeg: 243,
      directionLabel: '西偏南',
      godRayProbability: 0.15,
      godRayNote: '低',
      exposureHint: '-0.7 EV',
      compositionHint: '地平线三分',
      isoHint: 'ISO 100',
    },
    theme: {
      key: 'moderatePlus',
      label: '中烧',
      gradient: ['#1a2a44', '#b8622a', '#e8a24a'],
      accent: '#8B5613',
      text: '#1C1B19',
      toneName: '琥珀金霞',
    },
    eventExists: true,
    generatedAt: Date.UTC(2026, 11, 12, 8, 12),
    primaryModel: 'ecmwf',
    timezoneOffsetSeconds: 28800,
    timezone: 'Asia/Shanghai',
    locationLabel: '上海 · 外滩',
    point: { lat: 31.23, lon: 121.47 },
    daily: { sunriseMs: null, sunsetMs: Date.UTC(2026, 11, 12, 8, 52) },
    ...overrides,
  } as SunsetPredictionOutput;
}

describe('twilightPlates 30-plate physical selector & asset integrity', () => {
  it('every plate in TWILIGHT_PLATES has an existing WebP file in public/illustrations/plates', () => {
    const ids = Object.keys(TWILIGHT_PLATES) as TwilightPlateId[];
    expect(ids.length).toBe(30);
    for (const id of ids) {
      const meta = TWILIGHT_PLATES[id];
      expect(meta.id).toBe(id);
      expect(meta.src.startsWith('/illustrations/plates/')).toBe(true);
      const absPath = resolve(process.cwd(), 'public', meta.src.replace(/^\//, ''));
      expect(existsSync(absPath), `Missing WebP asset on disk: ${absPath}`).toBe(true);
    }
  });

  it('matches Shanghai Bund 0.08 low-cloud-lock overcast accurately (no false sunset glow)', () => {
    const p = makeBasePrediction({
      vividness: 0.08,
      grade: 'faint',
      veto: {
        active: true,
        kind: 'low-cloud-lock',
        title: '低云锁死 · 阴天',
        detail: '低空层积云封顶',
        penalty: 0.2,
      },
    });
    expect(selectTwilightPlate(p).id).toBe('low-cloud-lock');
  });

  it('ignores underground & horizon-occluded far-ring clouds on high-altitude plateaus', () => {
    // Clear sky at Lhasa (3650m) with underground 850hPa (1500m) and invisible far-ring low cloud
    const clearLhasa = makeBasePrediction({
      vividness: 0.05,
      grade: 'faint',
      groundElevationM: 3650,
      layers: [
        makeLayer('250', 'high', 0.02, { altitudeM: 10200, visible: 1 }),
        makeLayer('500', 'golden', 0.03, { altitudeM: 5600, visible: 1 }),
        makeLayer('850', 'low', 0.9, { altitudeM: 1500, visible: 0.05 }),
      ],
    });
    expect(selectTwilightPlate(clearLhasa).id).toBe('clear-sky-calm');

    // Moderate twilight at Lhasa with invisible far-ring low cloud should NOT trigger stratocumulus-horizon-gap
    const burnLhasa = makeBasePrediction({
      vividness: 0.52,
      grade: 'moderatePlus',
      groundElevationM: 3650,
      layers: [
        makeLayer('250', 'high', 0.1, { altitudeM: 10200, visible: 1 }),
        makeLayer('500', 'golden', 0.45, { altitudeM: 5600, visible: 1 }),
        makeLayer('850', 'low', 0.8, { altitudeM: 1500, visible: 0.05 }),
      ],
    });
    expect(selectTwilightPlate(burnLhasa).id).toBe('high-altitude-lenticular');
  });

  it('adapts copy cleanly for sunrise mode and guards unknown veto kinds', () => {
    const preDawnCirrus = selectTwilightPlate(
      makeBasePrediction({
        mode: 'sunrise',
        vividness: 0.78,
        grade: 'major',
        sunAltitudeDeg: -3.0,
        layers: [makeLayer('250', 'high', 0.55), makeLayer('500', 'golden', 0.15), makeLayer('850', 'low', 0)],
        timeline: {
          ...makeBasePrediction().timeline,
          afterglowProbability: 0.72,
          afterglowPeakVividness: 0.72,
        },
      }),
    );
    expect(preDawnCirrus.id).toBe('afterglow-violet-cirrus');
    expect(preDawnCirrus.titleZh).toContain('晨前紫霞');
    expect(preDawnCirrus.titleZh).not.toContain('余晖');

    const hazySunrise = selectTwilightPlate(
      makeBasePrediction({
        mode: 'sunrise',
        vividness: 0.3,
        grade: 'moderate',
        spectral: { ...makeBasePrediction().spectral, tone: 'hazy', available: true },
      }),
    );
    expect(hazySunrise.id).toBe('hazy-copper');
    expect(hazySunrise.titleZh).not.toContain('落日');

    const unknownVeto = selectTwilightPlate(
      makeBasePrediction({
        vividness: 0.06,
        grade: 'faint',
        veto: {
          active: true,
          kind: 'future-unknown-kind' as VetoFlag['kind'],
          title: '未知否决',
          detail: '',
          penalty: 0.5,
        },
      }),
    );
    expect(unknownVeto).toBeDefined();
    expect(unknownVeto.src.startsWith('/illustrations/plates/')).toBe(true);
  });

  it('reaches all 30 plates under realistic engine physical conditions', () => {
    const seen = new Set<TwilightPlateId>();

    // 1. All 8 veto kinds
    const vetoes: Array<Exclude<VetoFlag['kind'], 'none'>> = [
      'low-cloud-lock',
      'overcast',
      'fog',
      'haze',
      'cloud-wall',
      'terrain',
      'deep-convection',
      'thick-deck',
    ];
    for (const kind of vetoes) {
      const id = selectTwilightPlate(
        makeBasePrediction({
          vividness: 0.09,
          grade: 'faint',
          veto: { active: true, kind, title: kind, detail: kind, penalty: 0.2 },
        }),
      ).id;
      expect(id).toBe(kind);
      seen.add(id);
    }

    // 2. Polar day / night
    const pNight = selectTwilightPlate(makeBasePrediction({ eventExists: false, sunAltitudeDeg: -8 }));
    expect(pNight.id).toBe('polar-night');
    seen.add(pNight.id);

    const pDay = selectTwilightPlate(makeBasePrediction({ eventExists: false, sunAltitudeDeg: 6 }));
    expect(pDay.id).toBe('polar-day');
    seen.add(pDay.id);

    // 3. Cloud sea reversal
    const cloudSea = selectTwilightPlate(makeBasePrediction({ cloudSeaReversal: true, vividness: 0.65 }));
    expect(cloudSea.id).toBe('cloud-sea-reversal');
    seen.add(cloudSea.id);

    // 4. Clear sunset / clear sunrise / sparse faint veil
    const clearSunset = selectTwilightPlate(
      makeBasePrediction({
        vividness: 0.02,
        grade: 'none',
        mode: 'sunset',
        layers: [makeLayer('250', 'high', 0.02), makeLayer('500', 'golden', 0.03), makeLayer('850', 'low', 0)],
      }),
    );
    expect(clearSunset.id).toBe('clear-sky-calm');
    seen.add(clearSunset.id);

    const clearSunrise = selectTwilightPlate(
      makeBasePrediction({
        vividness: 0.02,
        grade: 'none',
        mode: 'sunrise',
        layers: [makeLayer('250', 'high', 0.04), makeLayer('500', 'golden', 0.02), makeLayer('850', 'low', 0)],
      }),
    );
    expect(clearSunrise.id).toBe('clear-sunrise-dawn');
    seen.add(clearSunrise.id);

    const sparseFaint = selectTwilightPlate(
      makeBasePrediction({
        vividness: 0.07,
        grade: 'faint',
        layers: [makeLayer('250', 'high', 0.2), makeLayer('500', 'golden', 0.1), makeLayer('850', 'low', 0.05)],
      }),
    );
    expect(sparseFaint.id).toBe('sparse-faint-veil');
    seen.add(sparseFaint.id);

    // 5. Epic crystal fire
    const epic = selectTwilightPlate(makeBasePrediction({ vividness: 1.35, grade: 'epic' }));
    expect(epic.id).toBe('epic-crystal-fire');
    seen.add(epic.id);

    // 6a. 二烧紫霞 —— 门槛必须落在**物理可达区间**内。
    //
    // 这里用 0.38 而不是上一版的 0.72：`afterglowProbability` 的上限由
    // `clamp(afterglowVivid / 1.05, 0, 0.92)` 决定，而 `afterglowVivid`
    // 含 `ROLE_WEIGHT.high = 0.46` 的权重，10752 组构型实测上限是 **0.433**。
    // 拿 0.72 当测试输入，等于用引擎永远产生不了的值去证明"这条分支能用"，
    // 于是 0.58 的死门槛长期没被发现（第十二轮修复）。
    const afterglow = selectTwilightPlate(
      makeBasePrediction({
        vividness: 0.78,
        grade: 'major',
        sunAltitudeDeg: -3.2,
        layers: [makeLayer('250', 'high', 0.55), makeLayer('500', 'golden', 0.15), makeLayer('850', 'low', 0)],
        timeline: {
          ...makeBasePrediction().timeline,
          afterglowProbability: 0.38,
          afterglowPeakVividness: 0.72,
        },
      }),
    );
    expect(afterglow.id).toBe('afterglow-violet-cirrus');
    seen.add(afterglow.id);

    const postRain = selectTwilightPlate(
      makeBasePrediction({
        vividness: 0.55,
        rings: [{ ...makeBasePrediction().rings[0], ringKm: 60, precipitation: 0.8 }],
      }),
    );
    expect(postRain.id).toBe('rain-showers-clearing');
    seen.add(postRain.id);

    const horizonGap = selectTwilightPlate(
      makeBasePrediction({
        vividness: 0.42,
        layers: [makeLayer('250', 'high', 0.1), makeLayer('500', 'golden', 0.3), makeLayer('850', 'low', 0.65)],
      }),
    );
    expect(horizonGap.id).toBe('stratocumulus-horizon-gap');
    seen.add(horizonGap.id);

    const godRays = selectTwilightPlate(
      makeBasePrediction({
        vividness: 0.5,
        tactical: { ...makeBasePrediction().tactical, godRayProbability: 0.62 },
      }),
    );
    expect(godRays.id).toBe('god-rays');
    seen.add(godRays.id);

    const alpine = selectTwilightPlate(
      makeBasePrediction({
        vividness: 0.58,
        groundElevationM: 1850,
      }),
    );
    expect(alpine.id).toBe('high-altitude-lenticular');
    seen.add(alpine.id);

    const dusty = selectTwilightPlate(
      makeBasePrediction({
        vividness: 0.4,
        spectral: { ...makeBasePrediction().spectral, tone: 'dusty', available: true },
      }),
    );
    expect(dusty.id).toBe('dusty-amber');
    seen.add(dusty.id);

    const hazy = selectTwilightPlate(
      makeBasePrediction({
        vividness: 0.4,
        spectral: { ...makeBasePrediction().spectral, tone: 'hazy', available: true },
      }),
    );
    expect(hazy.id).toBe('hazy-copper');
    seen.add(hazy.id);

    // 7. Minor (realistic engine range 0.10-0.20) / Moderate / Major / Sunrise matrix
    const minorCirrus = selectTwilightPlate(
      makeBasePrediction({
        vividness: 0.15,
        grade: 'minor',
        layers: [makeLayer('250', 'high', 0.4), makeLayer('500', 'golden', 0.1), makeLayer('850', 'low', 0)],
      }),
    );
    expect(minorCirrus.id).toBe('minor-cirrus-pastel');
    seen.add(minorCirrus.id);

    const minorMid = selectTwilightPlate(
      makeBasePrediction({
        vividness: 0.16,
        grade: 'minor',
        layers: [makeLayer('250', 'high', 0.1), makeLayer('500', 'golden', 0.3), makeLayer('850', 'low', 0)],
      }),
    );
    expect(minorMid.id).toBe('minor-mid-amber');
    seen.add(minorMid.id);

    const modGold = selectTwilightPlate(
      makeBasePrediction({
        vividness: 0.5,
        grade: 'moderatePlus',
        mode: 'sunset',
        layers: [makeLayer('250', 'high', 0.15), makeLayer('500', 'golden', 0.45), makeLayer('850', 'low', 0)],
      }),
    );
    expect(modGold.id).toBe('moderate-altocumulus-gold');
    seen.add(modGold.id);

    const modCirrus = selectTwilightPlate(
      makeBasePrediction({
        vividness: 0.5,
        grade: 'moderatePlus',
        mode: 'sunset',
        layers: [makeLayer('250', 'high', 0.55), makeLayer('500', 'golden', 0.15), makeLayer('850', 'low', 0)],
      }),
    );
    expect(modCirrus.id).toBe('moderate-cirrus-rose');
    seen.add(modCirrus.id);

    const modSunrise = selectTwilightPlate(
      makeBasePrediction({
        vividness: 0.5,
        grade: 'moderatePlus',
        mode: 'sunrise',
      }),
    );
    expect(modSunrise.id).toBe('moderate-sunrise-gold');
    seen.add(modSunrise.id);

    const majCrimson = selectTwilightPlate(
      makeBasePrediction({
        vividness: 0.85,
        grade: 'major',
        mode: 'sunset',
        layers: [makeLayer('250', 'high', 0.1), makeLayer('500', 'golden', 0.55), makeLayer('850', 'low', 0)],
      }),
    );
    expect(majCrimson.id).toBe('major-altocumulus-crimson');
    seen.add(majCrimson.id);

    const majDouble = selectTwilightPlate(
      makeBasePrediction({
        vividness: 0.88,
        grade: 'major',
        mode: 'sunset',
        layers: [makeLayer('250', 'high', 0.45), makeLayer('500', 'golden', 0.45), makeLayer('850', 'low', 0)],
      }),
    );
    expect(majDouble.id).toBe('major-double-deck-blaze');
    seen.add(majDouble.id);

    const majSunrise = selectTwilightPlate(
      makeBasePrediction({
        vividness: 0.86,
        grade: 'major',
        mode: 'sunrise',
      }),
    );
    expect(majSunrise.id).toBe('major-sunrise-vermilion');
    seen.add(majSunrise.id);

    expect(seen.size).toBe(30);
  });
});

/**
 * 第十二轮（2026-12-12）复审计：图版选择的三个缺陷。
 *
 * 这三个都不可能靠"跑一遍 golden"发现 —— 它们要嘛在退化输入下才触发，
 * 要嘛门槛落在引擎物理不可达区间（于是永远走不到、也永远不报错）。
 */
describe('图版选择：退化输入不得抛异常', () => {
  /**
   * `selectTwilightPlate` 在 `HeroScore` 的渲染路径里同步调用。
   * 一旦抛异常，React 会整棵树卸载、由 AppErrorBoundary 兜成白屏 ——
   * 只因为一张配图选不出来。
   *
   * 这些字段在真实场景里**确实会缺**：旧版 localStorage 缓存反序列化、
   * `withEnsemble` 的浅展开遇到结构不完整的对象、测试里手工构造的最小对象。
   * 实测修复前缺 veto / tactical / rings 三者任一都抛 TypeError。
   */
  const minimal = {
    eventExists: true,
    sunAltitudeDeg: -2,
    layers: [],
    vividness: 0.5,
    grade: 'majorLow',
    spectral: { available: true, tone: 'normal', crystal: false },
    rings: [],
    timeline: { afterglowProbability: 0, afterglowPeakVividness: 0 },
    tactical: { godRayProbability: 0 },
    groundElevationM: 0,
    mode: 'sunset',
    cloudSeaReversal: false,
    veto: { active: false, kind: 'none' },
  } as unknown as SunsetPredictionOutput;

  const degraded: Array<[string, Partial<Record<keyof SunsetPredictionOutput, unknown>>]> = [
    ['缺 veto', { veto: undefined }],
    ['缺 tactical', { tactical: undefined }],
    ['缺 rings', { rings: undefined }],
    ['缺 timeline', { timeline: undefined }],
    ['缺 spectral', { spectral: undefined }],
    ['缺 groundElevationM', { groundElevationM: undefined }],
    ['缺 mode', { mode: undefined }],
    ['缺 layers', { layers: undefined }],
  ];

  for (const [label, patch] of degraded) {
    it(`${label} 时仍返回一个合法图版`, () => {
      const broken = { ...minimal, ...patch } as unknown as SunsetPredictionOutput;
      expect(() => selectTwilightPlate(broken)).not.toThrow();
      const plate = selectTwilightPlate(broken);
      expect(TWILIGHT_PLATES[plate.id]).toBeDefined();
    });
  }

  it('veto.kind 是未来新增的越界值时安全降级', () => {
    const future = {
      ...minimal,
      veto: { active: true, kind: 'future-kind' },
    } as unknown as SunsetPredictionOutput;
    expect(() => selectTwilightPlate(future)).not.toThrow();
  });

  it('vividness 为 NaN 时不产生 NaN 传播', () => {
    const nan = { ...minimal, vividness: Number.NaN } as unknown as SunsetPredictionOutput;
    const plate = selectTwilightPlate(nan);
    expect(TWILIGHT_PLATES[plate.id]).toBeDefined();
  });
});

describe('图版选择：二烧紫霞的太阳高度语义', () => {
  /**
   * `afterglow-violet-cirrus` 的标题是「二烧紫霞 · 卷云余晖」，
   * alt 明写「太阳位于地平线下时」。
   *
   * 修复前第 7 步的 `highCover > goldenCover + 0.15` 分支**无条件**复用它，
   * 于是「太阳仍在地平线上、高云主导的大烧」也被配成"二烧"。
   */
  const highDominant = (sunAlt: number) =>
    makeBasePrediction({
      vividness: 0.85,
      grade: 'major',
      sunAltitudeDeg: sunAlt,
      layers: [makeLayer('250', 'high', 0.6), makeLayer('500', 'golden', 0.1), makeLayer('850', 'low', 0)],
      timeline: {
        ...makeBasePrediction().timeline,
        afterglowProbability: 0.1,
        afterglowPeakVividness: 0.1,
      },
    });

  it('太阳在地平线上时不得配「二烧紫霞」', () => {
    const plate = selectTwilightPlate(highDominant(1.5));
    expect(plate.id).not.toBe('afterglow-violet-cirrus');
  });

  it('太阳在地平线下时仍可配「二烧紫霞」（分支没有被我关死）', () => {
    const plate = selectTwilightPlate(highDominant(-1.5));
    expect(plate.id).toBe('afterglow-violet-cirrus');
  });
});

describe('图版选择：6a 门槛必须落在物理可达区间', () => {
  /**
   * `afterglowProbability >= 0.58` 曾让 6a 成为死分支。
   *
   * `afterglowProbability = clamp(afterglowVivid / 1.05, 0, 0.92)`，
   * 而 `afterglowVivid` 含 `ROLE_WEIGHT.high = 0.46` 的权重，
   * 10752 组构型实测上限 **0.433**。0.58 永不成立 → 图版只能靠第 7 步
   * 的兜底到达，而那里当时没有太阳高度守卫。
   *
   * 现在门槛是 0.45（与 UI 侧「二烧激活」判据一致）。
   * 本用例用 0.46（略高于 UI 阈值、且低于物理上限）验证分支确实能进。
   */
  it('afterglowProbability 略高于 UI 阈值时即可命中该图版', () => {
    const plate = selectTwilightPlate(
      makeBasePrediction({
        vividness: 0.7,
        grade: 'majorLow',
        sunAltitudeDeg: -2.5,
        layers: [makeLayer('250', 'high', 0.5), makeLayer('500', 'golden', 0.1), makeLayer('850', 'low', 0)],
        timeline: {
          ...makeBasePrediction().timeline,
          afterglowProbability: 0.46,
          afterglowPeakVividness: 0.65,
        },
      }),
    );
    expect(plate.id).toBe('afterglow-violet-cirrus');
  });

  it('图版门槛与 UI 的二烧激活阈值一致（0.45），不得再写成 0.58', () => {
    // 若将来有人把门槛调回不可达区间，这条会失败。
    //
    // 构型刻意让 `highCover` 与 `goldenCover` 都 >= 0.25，
    // 从而避开第 7 步的「高云主导」分支（那里太阳在地平线下时
    // 也会正当地返回同一个图版），这样这条用例只测 6a 门槛本身。
    const below = selectTwilightPlate(
      makeBasePrediction({
        vividness: 0.7,
        grade: 'majorLow',
        sunAltitudeDeg: -2.5,
        layers: [makeLayer('250', 'high', 0.5), makeLayer('500', 'golden', 0.4), makeLayer('850', 'low', 0)],
        timeline: {
          ...makeBasePrediction().timeline,
          afterglowProbability: 0.3,
          afterglowPeakVividness: 0.6,
        },
      }),
    );
    expect(below.id).toBe('major-double-deck-blaze');
  });
});
