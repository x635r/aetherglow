/**
 * 检查固定展示宽度 SVG 的子节点实际字号：fontSize × displayWidth / viewBoxWidth。
 * 用法：npm run audit:svg（或 node tools/svg-font-audit.mjs，在仓库根目录）。
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

function walk(dir, acc = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, acc);
    else if (e.name.endsWith('.tsx')) acc.push(p);
  }
  return acc;
}

let checked = 0;
let bad = 0;
function resolveViewBoxWidth(opening, consts) {
  const literal = opening.match(/viewBox="0 0 (\d+(?:\.\d+)?) \d+(?:\.\d+)?"/);
  if (literal) return Number(literal[1]);
  const tpl = opening.match(/viewBox=\{`0 0 ([^`]+)`\}/);
  if (!tpl) return null;
  const parts = tpl[1].trim().split(/\s+/);
  if (parts.length < 2) return null;
  const wToken = parts[0];
  if (/^\d+(?:\.\d+)?$/.test(wToken)) return Number(wToken);
  const expr = wToken.match(/^\$\{([A-Za-z_$][\w$]*)\}$/);
  if (expr && consts.has(expr[1])) return consts.get(expr[1]);
  return null;
}

for (const f of walk('src/ui')) {
  const src = readFileSync(f, 'utf8');
  const consts = new Map();
  for (const cm of src.matchAll(/\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*(\d+(?:\.\d+)?)\s*;/g)) {
    consts.set(cm[1], Number(cm[2]));
  }
  const svgRe = /<svg\b[^>]*>[\s\S]*?<\/svg>/g;
  for (const match of src.matchAll(svgRe)) {
    const svg = match[0];
    const opening = svg.slice(0, svg.indexOf('>') + 1);
    const viewBoxWidth = resolveViewBoxWidth(opening, consts);
    const wm = opening.match(/width=\{(\d+)\}|width="(\d+)"/);
    if (viewBoxWidth === null || !wm) continue;
    const displayWidth = Number(wm[1] ?? wm[2]);
    const scale = displayWidth / viewBoxWidth;
    const fonts = [...svg.matchAll(/fontSize=(?:"|\{)(\d+(?:\.\d+)?)(?:"|\})/g)].map((x) => Number(x[1]));
    for (const fontSize of fonts) {
      checked++;
      const rendered = fontSize * scale;
      if (rendered < 11 - 1e-9) {
        bad++;
        console.error(`${f}: fontSize=${fontSize} × scale=${scale.toFixed(3)} → ${rendered.toFixed(2)}px < 11px`);
      }
    }
  }
}
console.log(`\n审查完成：检查 ${checked} 个固定宽度 SVG 子节点字号，${bad} 个低于 11px。`);
if (bad > 0) process.exitCode = 1;
