/** P1-05 验证：PM/dust 缺测时不得判水晶天 */
import { evaluateSpectral } from '../src/engine/spectral';
const cases: Array<[string, number, number, number, number, boolean]> = [
  // label, aod, pm25, dust, rh, particulateMeasured
  ['真实洁净 PM8/DU5', 0.16, 8, 5, 45, true],
  ['PM/dust 缺测（填中值 20/10）', 0.16, 20, 10, 45, false],
  ['真实污染 PM82/DU12', 0.16, 82, 12, 45, true],
  ['真实污染 PM120/DU90', 0.17, 120, 90, 45, true],
];
for (const [label, aod, pm, dust, rh, measured] of cases) {
  const s = evaluateSpectral(aod, pm, dust, rh, 30, true, undefined, 300, false, measured);
  console.log(`${s.crystal ? '🌊 ' : '  '}${label.padEnd(28)} crystal=${String(s.crystal).padEnd(5)} tone=${s.tone.padEnd(8)} satGain=${s.saturationGain.toFixed(3)}`);
}
