import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import * as storeModule from '../src/state/store';
import App from '../src/App';
import { offsetAt, resolveEvent } from '../src/data/openMeteo';
import { useStore, todayISOForOffset } from '../src/state/store';
import { peakWindow, predictSunset } from '../src/engine/SunsetPhysicsEngine';
import { buildScenario } from './calibrationScenarios';
import { AerosolGauge } from '../src/ui/cards/CloudProfileCard';
import { TacticalCard } from '../src/ui/cards/TacticalCard';
import { HeroScore } from '../src/ui/cards/HeroScore';

const initial = useStore.getState();
afterEach(() => { useStore.setState(initial, true); vi.restoreAllMocks(); });

describe('观测地民用时间', () => {
  it('纽约夏令时切换当天，零点与日落分别采用当时的偏移', () => {
    const zone = 'America/New_York';
    const event = resolveEvent({ lat: 40.71, lon: -74 }, '2026-03-08', 'sunset', -18000, zone);
    expect(event.localDayStartUtcMs).toBe(Date.UTC(2026, 2, 8, 5));
    expect(offsetAt(event.eventMs, zone, -18000)).toBe(-14400);
    expect(event.exists).toBe(true);
  });
  it('跨日、非整点时区与未知时区', () => {
    const t = Date.UTC(2026, 5, 1, 18, 30);
    vi.spyOn(Date, 'now').mockReturnValue(t);
    expect(todayISOForOffset(offsetAt(t, 'Asia/Kathmandu', 0))).toBe('2026-06-02');
    expect(offsetAt(t, 'unknown', 123)).toBe(123);
  });
  it('朝霞滑块能到达 -40，晚霞仍钳制在 -20', () => {
    for (const mode of ['sunrise', 'sunset'] as const) {
      useStore.setState({ query: { ...initial.query, mode } });
      initial.setScrub(-50);
      expect(useStore.getState().scrubMin).toBe(mode === 'sunrise' ? -40 : -20);
      initial.setScrub(50);
      expect(useStore.getState().scrubMin).toBe(mode === 'sunrise' ? 20 : 40);
    }
  });
});

const series = (values: number[]) => values.map((vividness, i) => ({ vividness, timeMs: i * 120000 }));
it('窗口不跨低谷，不额外多算一帧', () => {
  expect(peakWindow(series([0.5, 0, 1, 0.5, 0.2, 0.9]), 2)).toEqual({
    onsetMs: 240000, endMs: 360000, durationMin: 2,
  });
  expect(peakWindow(series(Array(31).fill(1)), 0).durationMin).toBe(60);
  expect(peakWindow(series([0.1]), 0).onsetMs).toBeNull();
});

function predict(temp: number, sparse = false, aerosol: 'ok' | 'empty' | 'stale' = 'ok') {
  const sc = { name: 'phase', cover: { '600': 0.72, '300': 0.6 }, expect: [0, 2] as [number, number] };
  const bundle = buildScenario(sc);
  for (const ring of bundle.models.ecmwf.rings) for (const s of ring.samples) {
    s.levelTempC = { '600': temp, '300': -46 };
    s.levelHumidity = { '600': 95, '300': 88 };
  }
  for (const ring of bundle.models.ecmwf.aerosol) {
    if (aerosol === 'empty') ring.samples = [];
    if (aerosol === 'stale') for (const s of ring.samples) {
      s.timeMs -= 86400000;
      s.aod = 1.5;
    }
  }
  bundle.models.gfs = buildScenario(sc, 'gfs').models.gfs;
  if (sparse) for (const r of bundle.models.gfs.rings.slice(1)) r.samples = [];
  const eventMs = Date.UTC(2026, 10, 3, 9, 5);
  return predictSunset({ point: { lat: 31.23, lon: 121.47 }, mode: 'sunset', observerHeightM: 0,
    bundle, primaryModel: 'ecmwf', compareModels: ['ecmwf', 'gfs'], timezoneOffsetSeconds: 28800,
    timezone: 'Asia/Shanghai', locationLabel: '上海', eventMs, daily: { sunriseMs: null, sunsetMs: eventMs } });
}

it('含温湿度剖面的整条评分链对云相态有响应', () => {
  const cold = predict(-38);
  const warm = predict(5);
  expect(Number.isFinite(cold.vividness)).toBe(true);
  expect(Number.isFinite(warm.vividness)).toBe(true);
  expect(cold.vividness).toBeCloseTo(0.98420945, 6);
  expect(warm.vividness).toBeCloseTo(0.98414975, 6);
});
it('第二模型仅有一环时不奖励交叉验证', () => {
  expect(predict(-10, true).modelCoverage).toBe(0);
});
it('没有持续窗口时不建议提前抵达，二烧明确为指数', () => {
  const p = predict(-12);
  const html = renderToStaticMarkup(<HeroScore p={{ ...p, timeline: { ...p.timeline, durationMin: 0 } }} />);
  expect(html).toContain('未形成持续拍摄窗口');
  expect(html).toContain('二烧指数');
  expect(html).not.toContain('提前抵达');
});
it('极昼和缺测不展示兜底评分', () => {
  const p = predict(-12);
  const store = vi.spyOn(storeModule, 'useStore');
  for (const [prediction, message] of [
    [{ ...p, eventExists: false }, '当地当天无日落'],
    [{ ...p, primaryCompleteness: 0 }, '缺少有效分层云量'],
  ] as const) {
    store.mockReturnValue({ ...initial, prediction });
    const html = renderToStaticMarkup(<App />);
    expect(html).toContain(message);
    expect(html).not.toContain('最佳拍摄时刻');
  }
});

it.each(['empty', 'stale'] as const)('CAMS %s 使用背景值，不能声称空气通透或显示虚构云底', mode => {
  const p = predict(-12, false, mode);
  expect(p.spectral.available).toBe(false);
  expect(p.spectral.aod).toBeCloseTo(0.22);
  const html = renderToStaticMarkup(<><AerosolGauge p={p} /><TacticalCard p={p} /></>);
  expect(html).toContain('AOD —');
  expect(html).toContain('未检测到显著低云');
  expect(html).not.toContain('空气通透');
  expect(html).not.toContain('低云底约');
});
