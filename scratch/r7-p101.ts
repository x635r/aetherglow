/** P1-01 验证：色相链路是否真的影响输出 */
import { predictSunset } from '../src/engine/SunsetPhysicsEngine';
import { buildScenario } from '../tests/calibrationScenarios';
import type { Scenario } from '../tests/calibrationScenarios';
const run = (aod: number, cover: Partial<Record<'600'|'500'|'300', number>> = { '600': 0.45, '500': 0.4, '300': 0.9 }) =>
  predictSunset({
    point: { lat: 31.23, lon: 121.47 }, mode: 'sunset', observerHeightM: 0,
    bundle: buildScenario({ name: 'c', cover, aod, visibilityM: 34000, humidity: 40, pm25: 8, expect: [0, 3] } as Scenario),
    primaryModel: 'ecmwf', timezoneOffsetSeconds: 28800, timezone: 'Asia/Shanghai', locationLabel: 'c',
    eventMs: Date.UTC(2026, 10, 3, 9, 5), daily: { sunriseMs: null, sunsetMs: Date.UTC(2026, 10, 3, 9, 5) },
    compareModels: ['ecmwf'],
  });

console.log('AOD    V        toneName        grade');
for (const aod of [0.03, 0.08, 0.15, 0.3, 0.6]) {
  const p = run(aod);
  console.log(`${String(aod).padEnd(6)} ${p.vividness.toFixed(4)}  ${p.theme.toneName.padEnd(14)} ${p.grade}`);
}
console.log('\n臭氧 DU 影响（同一 AOD）:');
const base = run(0.08);
console.log(`  基准 DU=300(气候) toneName=${base.theme.toneName}`);
