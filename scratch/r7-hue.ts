import { predictSunset } from '../src/engine/SunsetPhysicsEngine';
import { colorChroma, sampleSpectrum } from '../src/engine/optics';
import { buildScenario } from '../tests/calibrationScenarios';
import type { Scenario } from '../tests/calibrationScenarios';

const run = (aod: number, du?: number) => predictSunset({
  point: { lat: 31.23, lon: 121.47 }, mode: 'sunset', observerHeightM: 0,
  bundle: buildScenario({ name: 'c', cover: { '600': 0.45, '500': 0.4, '300': 0.9 }, aod, visibilityM: 34000, humidity: 40, pm25: 8, expect: [0, 3] } as Scenario),
  primaryModel: 'ecmwf', timezoneOffsetSeconds: 28800, timezone: 'Asia/Shanghai', locationLabel: 'c',
  eventMs: Date.UTC(2026, 10, 3, 9, 5), daily: { sunriseMs: null, sunsetMs: Date.UTC(2026, 10, 3, 9, 5) },
  compareModels: ['ecmwf'], ozoneColumnDu: du,
});

console.log('AOD    hue(峰值帧)  T(600)    V');
for (const aod of [0.03, 0.1, 0.3, 0.7]) {
  const p = run(aod);
  const g = p.layers.find((l) => l.key === '600')!;
  const spectrum = sampleSpectrum(p.debug.radiativeGeometry, [610, 550, 465]);
  const hue = colorChroma({ r: spectrum.observed[0], g: spectrum.observed[1], b: spectrum.observed[2] }).hue;
  console.log(`${String(aod).padEnd(6)} ${hue.toFixed(2)}      ${g.transmittance.toFixed(4)}  ${p.vividness.toFixed(4)}`);
}
console.log('\n臭氧 DU 对 hue 的影响:');
for (const du of [220, 300, 450]) {
  const p = run(0.08, du);
  console.log(`  DU=${du}: toneName=${p.theme.toneName}`);
}
