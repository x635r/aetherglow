import { ozoneShellAirmass } from '../src/engine/optics';
console.log('α(°)   4200m云   0m云      期望');
for (const a of [90, 60, 30, 10, 5, 2, 1, 0.5, 0, -1, -2, -3, -5]) {
  const v1 = ozoneShellAirmass(4200, a);
  const v2 = ozoneShellAirmass(0, a);
  console.log(`${String(a).padStart(5)}  ${v1.toFixed(2).padStart(7)}  ${v2.toFixed(2).padStart(7)}`);
}
