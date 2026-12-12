/**
 * 大气光路剖面渲染器（Canvas 2D · 博物学石版画与铜版画科学图版）
 * ---------------------------------------------------------------------------
 * 坐标系
 *   x: 0 → 450 km 水平距离（沿太阳方位角，动态取末环距离）
 *   y: 0 → maxAltKm (≥12.5 km) MSL 海拔
 *
 * 几何呈现的两个关键选择
 * ──────────────────────
 *  1. 地面采用展平的 MSL 绘图坐标；地球曲率只进入引擎的物理光路，
 *     不再通过 curvatureGain 对地形做二次视觉位移。
 *  2. 太阳画在**远端**（450km 侧）而不是观测者背后 ——
 *     这样光路自然从远端高、近端低，与 H_ray(d)=H+d·tanα+d²/2R_eff 一致，
 *     视线方向直观（光从太阳射向观测者/云）。
 *
 * 绘制层次（后→前）
 *   档案纸底与暮光水彩 → 经纬刻度网格 → 地影区 → 石灰岩排线地形 →
 *   等压面基线 → 矿物水彩云带 → 朱红赭金光路 → 地形阻断红叉 →
 *   铜版外框 → 铜版太阳徽记 → 采样站点 → 观测者三角标 → 轴标与羊皮纸角标
 */

import type { LevelKey } from '../engine/constants';
import { LEVEL_BY_KEY, R_EFF_KM } from '../engine/constants';
import { directSunRgb } from '../engine/optics';
import type { ModelId } from '../engine/types';
import { buildCrossSection, type CrossSection } from '../engine/SunsetPhysicsEngine';

export interface SectionInput {
  bundle: CrossSection extends never ? never : import('../engine/types').ForecastBundle;
  model: ModelId;
  timeMs: number;
  sunAltitudeDeg: number;
  observerHeightM: number;
  focusLevel: LevelKey;
  /** 与主评分同源的整场 COT 乘子（来自 prediction.debug.cotFactor） */
  cotFactor?: number;
  /** 太阳方位角 —— 云量平流修正需与主评分一致 */
  sightAzimuthDeg?: number;
  /** 可选：实测气溶胶光学厚度（驱动地平线真实光谱水彩洗色） */
  aod?: number;
  /** 可选：实测臭氧总柱量 DU */
  ozoneDu?: number;
  /** 可选：外部传入的真实光谱调色板 RGB（0–255） */
  palette?: {
    horizon?: readonly [number, number, number];
    zenith?: readonly [number, number, number];
  };
}

export interface HitRegion {
  kind: 'station' | 'observer' | 'sun' | 'layer';
  x: number;
  y: number;
  label: string;
  ringKm?: number;
  level?: LevelKey;
}

const DEFAULT_MAX_KM = 450;

// ── Archival Cloud Atlas 矿物颜料与纸本色板（与 cloudRoleColors.ts 同源） ───
const PAPER_VELLUM = '#FAF7F1';
const PAPER_LIMESTONE = '#DDD5C5';
const PAPER_LIMESTONE_DEEP = '#CFC5B2';
const INK_PRIMARY = '#1C1B19';
const INK_SECONDARY = '#46433D';
const INK_MUTED = '#69645B';
const VERMILION_TEXT = '#B23A1A'; // 5.59:1 on #FAF7F1

const VERMILION: readonly [number, number, number] = [200, 70, 35]; // #C84623
const VERMILION_DEEP: readonly [number, number, number] = [178, 58, 26]; // #B23A1A
const OCHRE: readonly [number, number, number] = [166, 106, 30]; // #A66A1E
const OCHRE_DEEP: readonly [number, number, number] = [139, 86, 19]; // #8B5613
const ULTRAMARINE: readonly [number, number, number] = [39, 68, 114]; // #274472
const VERDIGRIS: readonly [number, number, number] = [35, 107, 94]; // #236B5E
const CRIMSON: readonly [number, number, number] = [169, 43, 58]; // #A92B3A
const SLATE_SHADOW: readonly [number, number, number] = [86, 101, 122]; // #56657A

const ROLE_STYLE = {
  low: { fill: VERDIGRIS, edge: VERDIGRIS },
  mid: { fill: OCHRE, edge: OCHRE_DEEP },
  golden: { fill: VERMILION, edge: VERMILION_DEEP },
  high: { fill: ULTRAMARINE, edge: ULTRAMARINE },
} as const;

const rgba = (c: readonly [number, number, number], a: number): string =>
  `rgba(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])},${Math.max(0, Math.min(1, a)).toFixed(3)})`;

const mixRgb = (
  a: readonly [number, number, number],
  b: readonly [number, number, number],
  t: number,
): readonly [number, number, number] => {
  const k = Math.max(0, Math.min(1, t));
  return [
    a[0] + (b[0] - a[0]) * k,
    a[1] + (b[1] - a[1]) * k,
    a[2] + (b[2] - a[2]) * k,
  ];
};

/** 从实测辐射传输模型或外部调色板提取地平线矿物水彩主色（朱红 / 赭金光谱调制） */
function computeSpectralHorizonRgb(
  sunAltitudeDeg: number,
  targetHeightM: number,
  groundM: number,
  input: SectionInput,
): { horizon: readonly [number, number, number]; midGlow: readonly [number, number, number] } {
  if (input.palette?.horizon) {
    const h = input.palette.horizon;
    return {
      horizon: mixRgb(VERMILION, h, 0.55),
      midGlow: mixRgb(OCHRE, h, 0.45),
    };
  }
  const aod = Number.isFinite(input.aod) ? Math.max(0.03, input.aod!) : 0.18;
  const ozoneDu = Number.isFinite(input.ozoneDu) ? input.ozoneDu! : 300;
  const { rgb } = directSunRgb(
    Math.max(sunAltitudeDeg, -6.5),
    Math.max(targetHeightM, 1500),
    aod,
    1.3,
    55,
    ozoneDu,
    groundM,
  );
  const peak = Math.max(rgb.r, rgb.g, rgb.b, 1e-4);
  const spec: readonly [number, number, number] = [
    Math.min(255, (rgb.r / peak) * 224),
    Math.min(255, (rgb.g / peak) * 186),
    Math.min(255, (rgb.b / peak) * 158),
  ];
  const redness = Math.max(0, Math.min(1, (rgb.r - rgb.g) / peak));
  const mineralBase = mixRgb(OCHRE, VERMILION, 0.35 + redness * 0.55);
  return {
    horizon: mixRgb(mineralBase, spec, 0.42),
    midGlow: mixRgb(OCHRE, spec, 0.35),
  };
}

export function hitTestSection(
  hits: readonly HitRegion[],
  x: number,
  y: number,
  maxDist = 22,
): HitRegion | null {
  let best: HitRegion | null = null;
  let bestD = maxDist;
  for (const h of hits) {
    const d = Math.hypot(h.x - x, h.y - y);
    if (d < bestD) {
      bestD = d;
      best = h;
    }
  }
  return best;
}

export function renderSection(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  input: SectionInput,
): HitRegion[] {
  const { bundle, model, timeMs, sunAltitudeDeg, observerHeightM, focusLevel } = input;
  const section = buildCrossSection(bundle, model, timeMs, sunAltitudeDeg, observerHeightM, focusLevel, {
    cotFactor: input.cotFactor,
    sightAzimuthDeg: input.sightAzimuthDeg,
  });

  const maxKm = section.profile.rings[section.profile.rings.length - 1]?.ringKm ?? DEFAULT_MAX_KM;
  const highestLevelM = section.levels.reduce((acc, l) => Math.max(acc, l.heightM), 12000);
  const maxAltKm = Math.max(12.5, Math.ceil((highestLevelM + 700) / 1000));

  const padL = width < 520 ? 42 : 56;
  const padR = width < 520 ? 12 : width < 720 ? 20 : 34;
  const padT = width < 520 ? 20 : 26;
  const padB = width < 520 ? 30 : 34;
  const plotW = Math.max(width - padL - padR, 10);
  const plotH = Math.max(height - padT - padB, 10);
  const plotBottom = padT + plotH;

  const xOf = (km: number) => padL + (km / maxKm) * plotW;
  const yOf = (altM: number) => plotBottom - (altM / 1000 / maxAltKm) * plotH;

  const hits: HitRegion[] = [];

  // 整张画布铺温暖档案羊皮纸底色
  ctx.fillStyle = PAPER_VELLUM;
  ctx.fillRect(0, 0, width, height);

  ctx.save();
  ctx.beginPath();
  ctx.rect(padL, padT, plotW, plotH);
  ctx.clip();

  // ══ 1. 档案纸面暮光水彩洗色 ═══════════════════════════════════════════
  const alpha = sunAltitudeDeg;
  const night = Math.min(Math.max((-alpha + 1) / 18, 0), 1);
  const warm = Math.min(Math.max((8 - Math.abs(alpha)) / 8, 0), 1);
  const groundM = Number.isFinite(bundle.localElevationM) ? Math.max(bundle.localElevationM, 0) : 0;
  const { horizon: horizonRgb, midGlow: midGlowRgb } = computeSpectralHorizonRgb(
    alpha,
    section.targetHeightM,
    groundM,
    input,
  );

  ctx.fillStyle = PAPER_VELLUM;
  ctx.fillRect(padL, padT, plotW, plotH);

  const skyWash = ctx.createLinearGradient(0, padT, 0, plotBottom);
  const topAlpha = 0.13 + night * 0.09; // 暮光期约 0.16
  skyWash.addColorStop(0, rgba(ULTRAMARINE, topAlpha));
  skyWash.addColorStop(0.32, rgba(ULTRAMARINE, topAlpha * 0.34));
  skyWash.addColorStop(0.58, 'rgba(250, 247, 241, 0.0)');
  skyWash.addColorStop(0.84, rgba(midGlowRgb, 0.04 + warm * 0.09));
  skyWash.addColorStop(1, rgba(horizonRgb, 0.07 + warm * 0.14));
  ctx.fillStyle = skyWash;
  ctx.fillRect(padL, padT, plotW, plotH);

  // ══ 1.5 墨线经纬刻度网格 ══════════════════════════════════════════════
  ctx.strokeStyle = 'rgba(28, 27, 25, 0.075)';
  ctx.lineWidth = 0.75;
  for (const r of section.profile.rings) {
    if (r.ringKm <= 0 || r.ringKm >= maxKm) continue;
    const gx = Math.round(xOf(r.ringKm)) + 0.5;
    ctx.beginPath();
    ctx.moveTo(gx, padT);
    ctx.lineTo(gx, plotBottom);
    ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(28, 27, 25, 0.12)';
  ctx.lineWidth = 0.75;
  for (let alt = 3; alt <= maxAltKm; alt += 3) {
    const gy = Math.round(yOf(alt * 1000)) + 0.5;
    if (gy < padT + 2 || gy > plotBottom - 2) continue;
    ctx.beginPath();
    ctx.moveTo(padL, gy);
    ctx.lineTo(padL + plotW, gy);
    ctx.stroke();
  }

  // ══ 2. 地影（晨昏线）区域 ═════════════════════════════════════════════
  const shadowM = section.shadowHeightM;
  if (alpha < 0 && shadowM > 0) {
    const sy = yOf(shadowM);
    const sg = ctx.createLinearGradient(0, sy, 0, plotBottom);
    sg.addColorStop(0, rgba(ULTRAMARINE, 0.045));
    sg.addColorStop(0.4, rgba(ULTRAMARINE, 0.11));
    sg.addColorStop(1, rgba(ULTRAMARINE, 0.17));
    ctx.fillStyle = sg;
    ctx.fillRect(padL, sy, plotW, plotBottom - sy);

    // 地影边界线：群青虚线
    ctx.strokeStyle = rgba(ULTRAMARINE, 0.78);
    ctx.lineWidth = 1.25;
    ctx.setLineDash([5, 5]);
    ctx.beginPath();
    ctx.moveTo(padL, sy);
    ctx.lineTo(padL + plotW, sy);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // ══ 3. 地形（石灰岩底色 + 铜版斜向排线 + 浓墨轮廓） ═══════════════════
  const terrainPts = section.profile.rings.map((r, i) => {
    const terr = bundle.terrain[i]?.elevationM ?? 0;
    return { km: r.ringKm, alt: terr, terr };
  });

  const buildTerrainPath = () => {
    ctx.beginPath();
    ctx.moveTo(xOf(0), padT + plotH + 4);
    for (const p of terrainPts) ctx.lineTo(xOf(p.km), yOf(p.alt));
    ctx.lineTo(xOf(maxKm), padT + plotH + 4);
    ctx.closePath();
  };

  const groundGrad = ctx.createLinearGradient(0, padT + plotH * 0.65, 0, plotBottom);
  groundGrad.addColorStop(0, PAPER_LIMESTONE);
  groundGrad.addColorStop(1, PAPER_LIMESTONE_DEEP);

  buildTerrainPath();
  ctx.fillStyle = groundGrad;
  ctx.fill();

  // 铜版画 45° 细密排线
  ctx.save();
  buildTerrainPath();
  ctx.clip();
  ctx.strokeStyle = 'rgba(28, 27, 25, 0.13)';
  ctx.lineWidth = 0.75;
  const hatchStep = 6;
  const minTerrY = terrainPts.reduce((acc, p) => Math.min(acc, yOf(p.alt)), plotBottom);
  const hatchSpan = Math.max(plotBottom - minTerrY + 8, 12);
  ctx.beginPath();
  for (let hx = padL - hatchSpan; hx <= padL + plotW + hatchSpan; hx += hatchStep) {
    ctx.moveTo(hx, plotBottom + 2);
    ctx.lineTo(hx + hatchSpan, plotBottom - hatchSpan + 2);
  }
  ctx.stroke();
  ctx.restore();

  // 浓墨山脊轮廓线
  ctx.beginPath();
  terrainPts.forEach((p, i) => (i === 0 ? ctx.moveTo(xOf(p.km), yOf(p.alt)) : ctx.lineTo(xOf(p.km), yOf(p.alt))));
  ctx.strokeStyle = INK_PRIMARY;
  ctx.lineWidth = 1.6;
  ctx.stroke();

  // 地形标注（仅明显起伏，含 42px 水平碰撞避让与右边界裁剪保护）
  ctx.font = '11px "JetBrains Mono", monospace';
  ctx.textAlign = 'left';
  let lastTerrainLabelX = -Infinity;
  for (const p of terrainPts.slice(1)) {
    if (p.terr >= 300) {
      const text = `${Math.round(p.terr)}m`;
      const tw = ctx.measureText(text).width;
      const tx = Math.min(xOf(p.km) + 4, padL + plotW - tw - 4);
      if (tx - lastTerrainLabelX < 42) continue;
      const ty = Math.max(padT + 14, yOf(p.alt) - 5);
      ctx.lineWidth = 2.6;
      ctx.lineJoin = 'round';
      ctx.strokeStyle = 'rgba(250, 247, 241, 0.88)';
      ctx.strokeText(text, tx, ty);
      ctx.fillStyle = INK_SECONDARY;
      ctx.fillText(text, tx, ty);
      lastTerrainLabelX = tx;
    }
  }

  // ══ 4. 等压面基线 ═════════════════════════════════════════════════════
  for (const lv of section.levels) {
    const y = yOf(lv.heightM);
    if (y < padT - 2 || y > plotBottom) continue;
    const isFocus = lv.key === focusLevel;
    ctx.setLineDash(isFocus ? [4, 4] : [2, 6]);
    ctx.strokeStyle = isFocus ? rgba(VERMILION, 0.58) : 'rgba(28, 27, 25, 0.12)';
    ctx.lineWidth = isFocus ? 1.2 : 0.85;
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(padL + plotW, y);
    ctx.stroke();
  }
  ctx.setLineDash([]);

  // ══ 5. 云带（石版画细墨轮廓 + 矿物水彩渲染） ══════════════════════════
  const steps = 84;
  for (const lv of section.levels) {
    if (lv.cover < 0.03) continue;
    const st = ROLE_STYLE[lv.role];
    const isFocus = lv.key === focusLevel;
    const baseY = yOf(lv.heightM);
    const bandH = Math.max(5, (plotH / maxAltKm) * 0.36 * Math.min(0.4 + lv.cover * 1.1, 1.25));

    const covAt = (km: number) => {
      const rs = section.profile.rings;
      if (km <= rs[0].ringKm) return rs[0].cover[lv.key];
      if (km >= rs[rs.length - 1].ringKm) return rs[rs.length - 1].cover[lv.key];
      for (let i = 0; i < rs.length - 1; i++) {
        if (km >= rs[i].ringKm && km <= rs[i + 1].ringKm) {
          const t = (km - rs[i].ringKm) / Math.max(rs[i + 1].ringKm - rs[i].ringKm, 1e-6);
          return rs[i].cover[lv.key] + (rs[i + 1].cover[lv.key] - rs[i].cover[lv.key]) * t;
        }
      }
      return 0;
    };

    const wobble = (km: number) =>
      Math.sin(km * 0.032 + lv.heightM * 0.0012) * bandH * 0.26 + Math.sin(km * 0.098 + 1.7) * bandH * 0.12;

    const lit = lv.lit;

    ctx.beginPath();
    for (let i = 0; i <= steps; i++) {
      const km = (i / steps) * maxKm;
      const y = baseY + wobble(km);
      if (i === 0) ctx.moveTo(xOf(km), y);
      else ctx.lineTo(xOf(km), y);
    }
    for (let i = steps; i >= 0; i--) {
      const km = (i / steps) * maxKm;
      const c = covAt(km);
      ctx.lineTo(xOf(km), baseY + wobble(km) + bandH * (0.35 + c * 1.15));
    }
    ctx.closePath();

    const bodyAlpha = (0.14 + lv.cover * 0.42) * (isFocus ? 1 : 0.72);
    // 未受光 → 冷静石板蓝 #56657A；受光 → 与 cloudRoleColors.ts 一致的矿物颜料
    const litBlend = lit < 0.3 ? lit * 0.45 : Math.min(1, (lit - 0.15) / 0.85);
    const fillRgb = mixRgb(SLATE_SHADOW, st.fill, litBlend);

    const grad = ctx.createLinearGradient(0, baseY - bandH, 0, baseY + bandH * 1.6);
    grad.addColorStop(0, rgba(fillRgb, bodyAlpha * (0.62 + lit * 0.55)));
    grad.addColorStop(1, rgba(fillRgb, bodyAlpha * (0.24 + lit * 0.28)));
    ctx.fillStyle = grad;
    ctx.fill();

    // 石版画细墨外轮廓
    ctx.strokeStyle =
      lit < 0.3
        ? `rgba(28, 27, 25, ${(0.22 + lv.cover * 0.22).toFixed(3)})`
        : rgba(mixRgb([28, 27, 25], st.edge, 0.55), (0.28 + lv.cover * 0.36) * (isFocus ? 1 : 0.78));
    ctx.lineWidth = isFocus ? 1.3 : 0.85;
    ctx.stroke();

    // 受光云顶矿物高光描线
    if (lit > 0.35) {
      ctx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const km = (i / steps) * maxKm;
        const y = baseY + wobble(km);
        if (i === 0) ctx.moveTo(xOf(km), y);
        else ctx.lineTo(xOf(km), y);
      }
      const crestColor = lv.role === 'golden' ? VERMILION : lv.role === 'high' ? ULTRAMARINE : OCHRE;
      ctx.strokeStyle = rgba(crestColor, 0.24 + lit * 0.52);
      ctx.lineWidth = isFocus ? 1.45 : 1.05;
      ctx.stroke();
    }
  }

  // ══ 6. 光路主体（矿物朱红 → 赭金；太阳徽记在解除 clip 后绘制防裁切） ══
  // H_ray(d) = H_target + d·tanα + d²/(2R_eff)
  const tanA = Math.tan((sunAltitudeDeg * Math.PI) / 180);
  const rayAt = (km: number) =>
    section.targetHeightM + km * tanA * 1000 + ((km * km) / (2 * R_EFF_KM)) * 1000;

  const blocked = section.ray.blockedAtKm;
  const groundHit = section.ray.groundHitKm;

  // 光线能走多远：被地形切断或被地球本体挡住
  const maxReach = Math.min(
    blocked !== null ? blocked : maxKm,
    Number.isFinite(groundHit) ? groundHit : maxKm,
    maxKm,
  );

  const rayPoints: Array<{ km: number; alt: number }> = [];
  const rayStep = maxReach > 0 && maxReach < 20 ? Math.max(0.5, maxReach / 12) : 2.5;
  for (let km = 0; km <= maxReach + 0.01; km += rayStep) {
    const clamped = Math.min(km, maxReach);
    rayPoints.push({ km: clamped, alt: rayAt(clamped) });
  }
  if (rayPoints.length && rayPoints[rayPoints.length - 1].km < maxReach) {
    rayPoints.push({ km: maxReach, alt: rayAt(maxReach) });
  }

  // 解耦近距地形阻断与地球本影：仅 focusLit < 0.15 判定为「已入地影」。
  const focusLit = section.levels.find((l) => l.key === focusLevel)?.lit ?? 0;
  const shadowed = focusLit < 0.15;

  if (rayPoints.length > 1 && !shadowed) {
    const path = () => {
      ctx.beginPath();
      rayPoints.forEach((p, i) => (i === 0 ? ctx.moveTo(xOf(p.km), yOf(p.alt)) : ctx.lineTo(xOf(p.km), yOf(p.alt))));
    };

    // 淡矿物水彩晕染底
    path();
    ctx.strokeStyle = rgba(VERMILION, 0.1);
    ctx.lineWidth = 10;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke();

    path();
    ctx.strokeStyle = rgba(OCHRE, 0.18);
    ctx.lineWidth = 4.8;
    ctx.stroke();

    // 主光路线：观测者侧矿物朱红 #C84623 → 远端烧炼赭金 #A66A1E
    const rg = ctx.createLinearGradient(padL, 0, padL + plotW, 0);
    rg.addColorStop(0, '#C84623');
    rg.addColorStop(0.55, '#B75920');
    rg.addColorStop(1, '#A66A1E');
    path();
    ctx.strokeStyle = rg;
    ctx.lineWidth = 2.4;
    ctx.stroke();
  }

  // ══ 7. 地形遮挡标记（仅在未入影且被地形阻断时绘制，避免无光路悬空红叉） ══
  if (blocked !== null && !shadowed) {
    const bx = xOf(blocked);
    ctx.strokeStyle = rgba(CRIMSON, 0.68);
    ctx.lineWidth = 1.25;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(bx, padT);
    ctx.lineTo(bx, plotBottom);
    ctx.stroke();
    ctx.setLineDash([]);

    const by = yOf(rayAt(blocked));
    ctx.strokeStyle = '#A92B3A';
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.moveTo(bx - 6, by - 6);
    ctx.lineTo(bx + 6, by + 6);
    ctx.moveTo(bx + 6, by - 6);
    ctx.lineTo(bx - 6, by + 6);
    ctx.stroke();

    const label = `地形遮蔽 ${blocked}km`;
    ctx.font = '600 11px "PingFang SC", "Inter", system-ui, sans-serif';
    const tw = ctx.measureText(label).width;
    const lx = Math.min(Math.max(bx - tw / 2 - 7, padL + 3), padL + plotW - tw - 17);
    const pillY = Math.max(padT + 4, Math.min(by - 27, plotBottom - 23));
    roundRect(ctx, lx, pillY, tw + 14, 19, 2);
    ctx.fillStyle = 'rgba(250, 247, 241, 0.95)';
    ctx.fill();
    ctx.strokeStyle = rgba(CRIMSON, 0.72);
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = '#A92B3A';
    ctx.fillText(label, lx + 7, pillY + 13);
  }

  // ══ 8a. 采样站点垂直连线与光路十字准星（在 plot clip 内） ═════════════
  for (const s of section.stations) {
    const x = xOf(s.ringKm);
    const rayY = yOf(s.rayHeightM);
    const terrY = yOf(s.terrainM);

    if (!s.terrainBlocked) {
      ctx.strokeStyle = 'rgba(28, 27, 25, 0.18)';
      ctx.lineWidth = 0.9;
      ctx.setLineDash([2, 4]);
      ctx.beginPath();
      ctx.moveTo(x, terrY);
      ctx.lineTo(x, rayY);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    if (!s.terrainBlocked && s.ringKm > 0) {
      ctx.strokeStyle = rgba(OCHRE_DEEP, 0.85);
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(x - 3.5, rayY);
      ctx.lineTo(x + 3.5, rayY);
      ctx.moveTo(x, rayY - 3.5);
      ctx.lineTo(x, rayY + 3.5);
      ctx.stroke();
    }
  }

  // ══ 8.5 入影 / 空窗说明（羊皮纸铭文框） ═══════════════════════════════
  if (shadowed) {
    const litLevels = section.levels
      .filter((l) => l.lit > 0.35)
      .sort((a, b) => b.heightM - a.heightM);
    const next = litLevels[0];

    const pad = width < 520 ? 10 : 16;
    const boxW = Math.min(plotW - pad * 2, width < 520 ? 300 : 380);
    const boxH = next ? 62 : 46;
    const bx = padL + (plotW - boxW) / 2;
    const by = padT + plotH * 0.34;

    roundRect(ctx, bx, by, boxW, boxH, 2);
    ctx.fillStyle = 'rgba(250, 247, 241, 0.94)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(28, 27, 25, 0.30)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.font = '600 11px "PingFang SC", "Inter", system-ui, sans-serif';
    ctx.fillStyle = INK_PRIMARY;
    ctx.fillText(`${LEVEL_BY_KEY[focusLevel].hpa}hPa 已入地影`, bx + boxW / 2, by + (next ? 20 : 27));

    if (next) {
      ctx.font = '600 11px "JetBrains Mono", monospace';
      ctx.fillStyle = VERMILION_TEXT;
      ctx.fillText(
        `最高受光层 ${LEVEL_BY_KEY[next.key].hpa}hPa · ${(next.heightM / 1000).toFixed(1)}km`,
        bx + boxW / 2,
        by + 36,
      );
      ctx.font = '11px "PingFang SC", "Inter", system-ui, sans-serif';
      ctx.fillStyle = INK_SECONDARY;
      ctx.fillText('点击上方层按钮切换观察', bx + boxW / 2, by + 50);
    } else {
      ctx.font = '11px "PingFang SC", "Inter", system-ui, sans-serif';
      ctx.fillStyle = INK_SECONDARY;
      ctx.fillText('全部云层已入影 · 此刻只剩天边余晖', bx + boxW / 2, by + 36);
    }
    ctx.textAlign = 'left';
  }

  // 解除 plot clip，避免边界太阳徽记、0km/450km 站点圆点与观测者三角标被腰斩
  ctx.restore();

  // ══ 10a. 铜版外框 ═════════════════════════════════════════════════════
  ctx.save();
  ctx.strokeStyle = 'rgba(28, 27, 25, 0.34)';
  ctx.lineWidth = 1;
  ctx.strokeRect(padL - 0.5, padT - 0.5, plotW + 1, plotH + 1);

  // ══ 6b. 铜版画风格太阳徽记（无 clip 裁切，右缘安全防溢出） ═════════════
  if (rayPoints.length > 1 && !shadowed && blocked === null) {
    const tip = rayPoints[rayPoints.length - 1];
    const rawSx = xOf(tip.km);
    const rawSy = yOf(tip.alt);
    if (rawSx >= padL - 30 && rawSx <= padL + plotW + 30 && rawSy >= padT - 12 && rawSy <= plotBottom + 12) {
      const sx = Math.min(Math.max(rawSx, padL + 12), width - 14);
      const sy = Math.min(Math.max(rawSy, padT + 12), plotBottom - 12);

      const sg = ctx.createRadialGradient(sx, sy, 2, sx, sy, 22);
      sg.addColorStop(0, rgba(OCHRE, 0.34));
      sg.addColorStop(0.45, rgba(VERMILION, 0.14));
      sg.addColorStop(1, rgba(VERMILION, 0));
      ctx.fillStyle = sg;
      ctx.beginPath();
      ctx.arc(sx, sy, 22, 0, Math.PI * 2);
      ctx.fill();

      // 8 道铜版放射细芒（半径 12px，已保证 sx + 12 <= width - 2）
      ctx.strokeStyle = rgba(OCHRE_DEEP, 0.72);
      ctx.lineWidth = 1;
      for (let i = 0; i < 8; i++) {
        const ang = (i * Math.PI) / 4;
        ctx.beginPath();
        ctx.moveTo(sx + Math.cos(ang) * 7.5, sy + Math.sin(ang) * 7.5);
        ctx.lineTo(sx + Math.cos(ang) * 12, sy + Math.sin(ang) * 12);
        ctx.stroke();
      }

      // 外环与纸白/朱红日轮
      ctx.fillStyle = PAPER_VELLUM;
      ctx.beginPath();
      ctx.arc(sx, sy, 5.8, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#C84623';
      ctx.lineWidth = 1.6;
      ctx.stroke();

      ctx.fillStyle = '#C84623';
      ctx.beginPath();
      ctx.arc(sx, sy, 2.6, 0, Math.PI * 2);
      ctx.fill();

      hits.push({
        kind: 'sun',
        x: sx,
        y: sy,
        label: `太阳 ${alpha >= 0 ? '+' : ''}${alpha.toFixed(2)}° · ${section.levels.length} 层剖面`,
      });
    }
  }

  // ══ 8b. 采样站点圆点（无 clip 裁切，0km/450km 完整呈现） ══════════════
  for (const s of section.stations) {
    const x = xOf(s.ringKm);
    const terrY = Math.min(Math.max(yOf(s.terrainM), padT), plotBottom);
    const T = Number.isFinite(s.transmittance) ? s.transmittance : 0;
    const stationColor = s.terrainBlocked
      ? CRIMSON
      : mixRgb(ULTRAMARINE, VERDIGRIS, Math.max(0, Math.min(1, T)));

    ctx.beginPath();
    ctx.arc(x, terrY, s.terrainBlocked ? 4 : 3.2, 0, Math.PI * 2);
    ctx.fillStyle = rgba(stationColor, 0.95);
    ctx.fill();
    ctx.strokeStyle = PAPER_VELLUM;
    ctx.lineWidth = 1.1;
    ctx.stroke();

    hits.push({
      kind: 'station',
      x,
      y: terrY,
      ringKm: s.ringKm,
      label: `${s.ringKm}km · 光路 ${Math.round(s.rayHeightM)}m · 云 ${
        Math.round(s.cloudAtRay * 100)
      }% · T ${T.toFixed(2)}${s.terrainBlocked ? ' · 地形阻断' : ''}`,
    });
  }

  // ══ 9. 观测者（朱红测绘三角标，无 clip 裁切） ═════════════════════════
  const ox = xOf(0);
  const oy = Math.min(Math.max(yOf(section.observerMslM), padT + 9), plotBottom);
  ctx.beginPath();
  ctx.moveTo(ox, oy - 9);
  ctx.lineTo(ox - 6, oy + 1);
  ctx.lineTo(ox + 6, oy + 1);
  ctx.closePath();
  ctx.fillStyle = '#C84623';
  ctx.fill();
  ctx.strokeStyle = INK_PRIMARY;
  ctx.lineWidth = 1.1;
  ctx.stroke();
  hits.push({
    kind: 'observer',
    x: ox,
    y: oy,
    label: `观测者 ${Math.round(section.observerMslM)}m MSL（机位 ${Math.round(observerHeightM)}m AGL）`,
  });

  // ══ 10b. 坐标轴刻度与文字 ═════════════════════════════════════════════
  ctx.font = '11px "JetBrains Mono", monospace';
  for (const r of section.profile.rings) {
    const x = xOf(r.ringKm);
    ctx.beginPath();
    ctx.moveTo(x, plotBottom);
    ctx.lineTo(x, plotBottom + 4);
    ctx.strokeStyle = 'rgba(28, 27, 25, 0.48)';
    ctx.stroke();
    ctx.textAlign = r.ringKm === maxKm ? 'right' : 'center';
    ctx.fillStyle = INK_SECONDARY;
    ctx.fillText(String(r.ringKm), x, plotBottom + 15);
  }
  ctx.textAlign = 'right';
  ctx.fillStyle = INK_MUTED;
  ctx.fillText('km', padL + plotW, plotBottom + 27);

  // Y 轴：海拔
  ctx.textAlign = 'right';
  for (let alt = 0; alt <= maxAltKm; alt += 3) {
    const y = yOf(alt * 1000);
    if (y < padT - 2) continue;
    ctx.beginPath();
    ctx.moveTo(padL - 4, y);
    ctx.lineTo(padL, y);
    ctx.strokeStyle = 'rgba(28, 27, 25, 0.48)';
    ctx.stroke();
    ctx.font = '11px "JetBrains Mono", monospace';
    ctx.fillStyle = INK_SECONDARY;
    ctx.fillText(`${alt}`, padL - 8, y + 3);
  }

  // 等压面标签：宽屏放在绘图区外右侧；窄屏 (< 720px) 放到区内右侧，
  // 优先绘制 focusLevel，带纸白描边防云底遮挡，并跳过 12px 垂直碰撞的非焦点层
  const labelsInside = width < 720;
  const orderedLevels = [
    ...section.levels.filter((lv) => lv.key === focusLevel),
    ...section.levels.filter((lv) => lv.key !== focusLevel),
  ];
  const drawnLabelYs: number[] = [];

  for (const lv of orderedLevels) {
    const y = yOf(lv.heightM);
    if (y < padT + 6 || y > plotBottom - 3) continue;
    if (labelsInside && y < padT + 30) continue;
    const isFocus = lv.key === focusLevel;
    if (labelsInside && !isFocus && drawnLabelYs.some((dy) => Math.abs(dy - y) < 12)) continue;
    drawnLabelYs.push(y);

    const text = `${LEVEL_BY_KEY[lv.key].hpa}`;
    ctx.font = `${isFocus ? '700 ' : ''}11px "JetBrains Mono", monospace`;
    if (labelsInside) {
      ctx.textAlign = 'right';
      ctx.lineWidth = 2.6;
      ctx.lineJoin = 'round';
      ctx.strokeStyle = 'rgba(250, 247, 241, 0.88)';
      ctx.strokeText(text, padL + plotW - 4, y - 3);
      ctx.fillStyle = isFocus ? VERMILION_TEXT : INK_MUTED;
      ctx.fillText(text, padL + plotW - 4, y - 3);
    } else {
      ctx.textAlign = 'left';
      ctx.fillStyle = isFocus ? VERMILION_TEXT : INK_MUTED;
      ctx.fillText(text, padL + plotW + 4, y + 3);
    }
  }

  // 纵轴标题
  ctx.save();
  ctx.translate(12, padT + plotH / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.textAlign = 'center';
  ctx.font = '11px "PingFang SC", "Inter", system-ui, sans-serif';
  ctx.fillStyle = INK_SECONDARY;
  ctx.fillText('海拔 (km MSL)', 0, 0);
  ctx.restore();

  // ══ 11. 右上角羊皮纸铭文角标（< 460px 紧凑单空格 + 左边界防溢出） ════
  const hpa = LEVEL_BY_KEY[focusLevel].hpa;
  const litPct = ((section.levels.find((l) => l.key === focusLevel)?.lit ?? 0) * 100).toFixed(0);
  const info =
    width < 460
      ? `α ${alpha >= 0 ? '+' : ''}${alpha.toFixed(1)}° ${hpa}hPa τ${section.ray.opticalDepth.toFixed(1)} ${litPct}%`
      : `α ${alpha >= 0 ? '+' : ''}${alpha.toFixed(2)}°  ${hpa}hPa  τ ${section.ray.opticalDepth
          .toFixed(2)
          .padStart(4, '0')}  受光 ${litPct}%`;
  ctx.font = '600 11px "JetBrains Mono", monospace';
  const iw = ctx.measureText(info).width + 14;
  const rx = Math.max(padL + 3, padL + plotW - iw - 4);
  roundRect(ctx, rx, padT + 5, iw, 19, 2);
  ctx.fillStyle = 'rgba(250, 247, 241, 0.94)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(28, 27, 25, 0.28)';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = INK_PRIMARY;
  ctx.textAlign = 'left';
  ctx.fillText(info, rx + 7, padT + 18);


  ctx.restore();
  return hits;
}

export function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}
