/** P2-01 验证：相态（温度）对最终 V 有多少影响？D≤L 分支是否吞掉了微物理？ */
import { predictSunset } from '../src/engine/SunsetPhysicsEngine';
import { buildScenario } from '../tests/calibrationScenarios';
import type { Scenario } from '../tests/calibrationScenarios';
import { LEVEL_KEYS } from '../src/engine/constants';
import type { LevelKey } from '../src/engine/constants';
import type { ForecastBundle, HourlySample, ModelId } from '../src/engine/types';

function bundleWithTemp(tempC: Partial<Record<LevelKey, number>>): ForecastBundle {
  const sc: Scenario = { name: 't', cover: { '600': 0.45, '500': 0.4, '300': 0.9 }, aod: 0.06, visibilityM: 34000, humidity: 40, expect: [0, 3] };
  const b = buildScenario(sc);
  for (const m of Object.keys(b.models) as ModelId[]) {
    for (const r of b.models[m].rings) {
      for (const s of r.samples) {
        s.levelTempC = { ...(tempC as Record<LevelKey, number>) };
        // RH 也要给：冰云需要近饱和
        s.levelRelHumidity = Object.fromEntries(LEVEL_KEYS.map((k) => [k, 75])) as never;
      }
    }
  }
  return b;
}
const run = (t: Partial<Record<LevelKey, number>>) => predictSunset({
  point: { lat: 31.23, lon: 121.47 }, mode: 'sunset', observerHeightM: 0,
  bundle: bundleWithTemp(t), primaryModel: 'ecmwf', timezoneOffsetSeconds: 28800,
  timezone: 'Asia/Shanghai', locationLabel: 'x', eventMs: Date.UTC(2026, 10, 3, 9, 5),
  daily: { sunriseMs: null, sunsetMs: Date.UTC(2026, 10, 3, 9, 5) }, compareModels: ['ecmwf'],
}).vividness;

const warm = run({ '600': 15, '500': 10, '400': -5, '300': -10 });   // 全液态
const cold = run({ '600': -30, '500': -35, '400': -45, '300': -55 }); // 全冰
console.log(`全液态 V=${warm.toFixed(4)}   全冰 V=${cold.toFixed(4)}   差异=${((cold / warm - 1) * 100).toFixed(2)}%`);
