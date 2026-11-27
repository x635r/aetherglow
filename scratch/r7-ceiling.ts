import { predictSunset } from '../src/engine/SunsetPhysicsEngine';
import { buildScenario } from '../tests/calibrationScenarios';
import type { Scenario } from '../tests/calibrationScenarios';
import type { LevelKey } from '../src/engine/constants';
const predict = (cover: Partial<Record<LevelKey, number>>, aod: number, vis: number, rh: number) => predictSunset({
  point: { lat: 31.23, lon: 121.47 }, mode: 'sunset', observerHeightM: 0,
  bundle: buildScenario({ name: 'c', cover, aod, visibilityM: vis, humidity: rh, pm25: 4, expect: [0, 3] } as Scenario),
  primaryModel: 'ecmwf', timezoneOffsetSeconds: 28800, timezone: 'Asia/Shanghai', locationLabel: 'c',
  eventMs: Date.UTC(2026, 10, 3, 9, 5), daily: { sunriseMs: null, sunsetMs: Date.UTC(2026, 10, 3, 9, 5) },
  compareModels: ['ecmwf'],
}).vividness;
let max = 0, arg = '';
for (const g of [0.35, 0.4, 0.45, 0.5, 0.56]) for (const h of [0.65, 0.7, 0.8, 0.9]) for (const aod of [0.02, 0.05]) {
  const v = predict({ '600': g, '500': g, '300': h }, aod, 38000, 35);
  if (v > max) { max = v; arg = `g=${g} h=${h} aod=${aod}`; }
}
console.log(`网格最大 V=${max.toFixed(4)}  (${arg})`);
