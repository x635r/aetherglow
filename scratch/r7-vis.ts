import { visibilityFromAod } from '../src/engine/spectral';
for (const aod of [0.22, 0.5, 0.9, 1.5]) {
  console.log(`AOD ${aod} @ RH85 → 能见度 ${visibilityFromAod(aod, 85).toFixed(2)} km`);
}
