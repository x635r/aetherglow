/** P0-01 修复后：臭氧 DU 是否真的影响输出？ */
import { directSunRgb } from '../src/engine/optics';
console.log('α(°)   DU=220 rgb             DU=550 rgb');
for (const a of [10, 0, -1.5, -3]) {
  const lo = directSunRgb(a, 4200, 0.1, 1.3, 55, 220, 0);
  const hi = directSunRgb(a, 4200, 0.1, 1.3, 55, 550, 0);
  const f = (c: { rgb: { r: number; g: number; b: number } }) => `${c.rgb.r.toFixed(3)}/${c.rgb.g.toFixed(3)}/${c.rgb.b.toFixed(3)}`;
  console.log(`${String(a).padStart(5)}  ${f(lo).padEnd(22)} ${f(hi)}`);
}
console.log('\n各角度 o3 气团（修复后）:');
import { ozoneShellAirmass } from '../src/engine/optics';
for (const a of [60, 30, 10, 0, -1, -3]) {
  console.log(`  α=${String(a).padStart(3)}° → ${ozoneShellAirmass(4200, a).toFixed(2)}`);
}
