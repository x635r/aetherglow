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

    // 6. Special physical phenomena
    const afterglow = selectTwilightPlate(
      makeBasePrediction({
        vividness: 0.78,
        grade: 'major',
        sunAltitudeDeg: -3.2,
        layers: [makeLayer('250', 'high', 0.55), makeLayer('500', 'golden', 0.15), makeLayer('850', 'low', 0)],
        timeline: {
          ...makeBasePrediction().timeline,
          afterglowProbability: 0.72,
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
