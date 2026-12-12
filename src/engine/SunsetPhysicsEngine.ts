/**
 * AetherGlow · SunsetPhysicsEngine
 * ===========================================================================
 * 朝晚霞物理预测引擎 —— 五步管线
 *
 *  Step 1  generateLightPathGrid        天文几何 + 球面大圆光路采样网格
 *  Step 2  parseVerticalCloudProfile    等压面加密云层 + 黄金云层提取
 *  Step 3  rayMarchingTransmittance     曲率切线光追 + 地形/云墙否决
 *  Step 4  calculateSpectralExtinction  CAMS 气溶胶光谱消光
 *  Step 5  composePrediction            综合量化输出
 *
 * ── 物理约定（务必与 optics.ts 保持一致）────────────────────────────────
 *
 *  (a) 光路几何
 *        H_ray(d) = H_target + d·tan(α) + d²/(2·R_eff),  R_eff = 7435km
 *      曲率项已含地平线下沉，**不再叠加 dip**。
 *
 *  (b) 「烧」= 云幕被直射光点亮并被观测者看见。两者都必需：
 *        lit   = cloudLitFactor(H, α)      地影/晨昏线判据（逐层）
 *        T     = rayMarch(...)              光路大气+云+地形透过率
 *        seen  = isVisibleFromObserver(...)  观测者地平线下沉判据
 *      缺少任何一个，该层贡献归零 —— 这是消灭「高原虚标」「头顶烧而
 *      天边全黑」这类典型误判的关键。
 *
 *  (c) 紫霞二烧不是特判：9.2km 卷云在 α≈−3° 时 lit≈0.5，而此时直射光
 *      已红移到 600nm+ 并叠加高层散射尾，于是呈紫红。时序循环自动产生。
 */

import {
  clamp,
  advectionLagMs,
  destinationPoint,
  formatClock,
  lerp,
  samplePiecewise,
  sampleAdvected,
  smoothKnots,
  sunEvent,
  sunPosition,
} from './astro';
import {
  CLIMATOLOGICAL_AOD,
  EARTH_RADIUS_KM,
  GRADE_THEME,
  GRADES,
  LEVEL_BY_KEY,
  LEVEL_KEYS,
  PRESSURE_LEVELS,
  R_EFF_KM,
  RING_KM,
  STAGE_KNOTS,
  timelineBounds,
} from './constants';
import type { GradeKey, LevelKey } from './constants';
import {
  aerosolImmersionFactor,
  beamTangentHeightM,
  cloudBetaPerKm,
  CLOUD_ELEMENT_BY_ROLE_KM,
  cloudLayerTau,
  cloudLitFactor,
  cloudPhaseTauFactor,
  colorChroma,
  compositeCloudColor,
  combinedCloudCover,
  curvatureDropM,
  sampleSpectrum,
  earthShadowHeightM,
  groundHitDistanceKm,
  isVisibleFromObserver,
  LEVEL_MICROPHYSICS,
  levelFullOpticalDepth,
  pathLengthInBand,
  rayHeightM,
  cotCalibrationFactor,
  inferCloudOpticalDepthFromRadiation,
  COT_MIN_SUN_ALT_DEG,
} from './optics';
import type { RadiativeGeometry, SpectrumSample } from './optics';
import { angstromFromAod, evaluateSpectral, visibilityFromAod } from './spectral';
import type {
  AerosolSample,
  ForecastBundle,
  GeoPoint,
  HourlySample,
  HourlyScalarField,
  LayerReport,
  ModelId,
  RingReport,
  SkyColorTheme,
  SpectralReport,
  SunMode,
  SunsetPredictionOutput,
  TacticalAdvice,
  TimeSample,
  TimelineReport,
  VetoFlag,
} from './types';

type Role = 'low' | 'mid' | 'golden' | 'high';

// ═══════════════════════════════════════════════════════════════════════════
// 通用小工具
// ═══════════════════════════════════════════════════════════════════════════

const smoothstep = (a: number, b: number, x: number): number => {
  if (a === b) return x >= b ? 1 : 0;
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/** 沿太阳方位角距观测者 ringKm 处，经等效地球半径曲率修正后的局地太阳高度角（用于光路追迹） */
function localSunAltEffDeg(sunAltitudeDeg: number, ringKm: number): number {
  return ringKm === 0 ? sunAltitudeDeg : sunAltitudeDeg + (ringKm / R_EFF_KM) * (180 / Math.PI);
}

/** 沿太阳方位角距观测者 ringKm 处，经真实地球半径曲率修正后的局地太阳高度角（用于几何地影受光） */
function localSunAltGeoDeg(sunAltitudeDeg: number, ringKm: number): number {
  return ringKm === 0 ? sunAltitudeDeg : sunAltitudeDeg + (ringKm / EARTH_RADIUS_KM) * (180 / Math.PI);
}

const ROLE_OF = (k: LevelKey): Role => LEVEL_BY_KEY[k].role;

/**
 * 各层对总分的基础权重。
 * 黄金层（600/500hPa）= 火烧云主战场；高云是"第二画布"但单独顶不起大烧
 * （实测里纯粹的紫霞很少同时是"世纪大烧"）；中低云只作辅助。
 */
const ROLE_WEIGHT: Record<Role, number> = { low: 0.10, mid: 0.24, golden: 1.0, high: 0.46 };

/**
 * 角色并集的归一化分母。
 *
 * 若按 Σ ROLE_WEIGHT = 1.8 归一，会隐含假设「四个角色都能 100% 占满天空」——
 * 这不可能：黄金层和高云在同一时刻占据的是**不同高度上同一片视野**，
 * 合计发光面积有物理上限。实测（5760 组最优网格 + 2000 组随机）可达最大值
 * 约为 Σ 的 0.70 倍；若仍除以 1.8，`epic`（>1.5）在物理上永不可达。
 *
 * 用 1.25 作为分母，把「可达上限」而不是「理论权重和」作为 100%。
 */
const ROLE_UNION_NORM = 1.25;

/**
 * 各层的代表性厚度（半厚度）。光线只有落在 `height ± half` 的厚度带内，
 * 才算真正“穿过该云幕”，而不是在两层的空隙里被虚假云量挡住。
 */
const LEVEL_THICKNESS_M: Record<LevelKey, number> = {
  // 1000hPa 是雾/层云，物理上非常薄（几十米到 200m）
  '1000': 200,
  '925': 350,
  '850': 500,
  '700': 700,
  '600': 700,
  '500': 800,
  '400': 850,
  '300': 900,
  // 250/200hPa 的卷云层在对流层上部，厚度可达 1–2km，但等压面间距大，
  // 取 1000/1100 以免与相邻层重叠
  '250': 1000,
  '200': 1100,
};

/** 生产层带：相邻等压面取中线分界，保证同一高度只属于一层。 */
export function cloudLevelBands(heightM: Record<LevelKey, number>): Array<{ key: LevelKey; lo: number; hi: number }> {
  return LEVEL_KEYS.map((key, idx) => {
    const levelH = heightM[key];
    const halfM = LEVEL_THICKNESS_M[key];
    const below = idx > 0 ? heightM[LEVEL_KEYS[idx - 1]] : -Infinity;
    const above = idx < LEVEL_KEYS.length - 1 ? heightM[LEVEL_KEYS[idx + 1]] : Infinity;
    const floor = Number.isFinite(below) ? (levelH + below) / 2 : Math.max(levelH - halfM, 0);
    const ceil = Number.isFinite(above) ? (levelH + above) / 2 : levelH + halfM;
    return { key, lo: Math.max(floor, 0), hi: Math.min(ceil, levelH + halfM) };
  });
}

/**
 * 单体透明度容忍度：τ_full 超过此值，该层就趋近"不透光灰幕"。
 * 低云最小（本来就挡地平线），卷云最大（薄而透、满铺也是好画布）。
 */
const ROLE_TAU_TOLERANCE: Record<Role, number> = { low: 5.0, mid: 10.0, golden: 14.0, high: 22.0 };

/** 覆盖率偏好的最优值：不透明云（需要缝隙）vs 半透明云（可以满铺） */
const ROLE_OPTIMUM_OPAQUE: Record<Role, number> = { low: 0.15, mid: 0.35, golden: 0.45, high: 0.5 };
const ROLE_OPTIMUM_THIN: Record<Role, number> = { low: 0.35, mid: 0.55, golden: 0.65, high: 0.85 };
const ROLE_COVER_SIGMA: Record<Role, number> = { low: 0.2, mid: 0.26, golden: 0.3, high: 0.34 };

/**
 * 云幕质量 0~1 —— 「这层云被点亮后好不好看」。
 *
 * 必须是**两个独立因子**的乘积，混在一起是上一版最深的物理错误：
 *
 *  ① 覆盖率偏好 `coveragePreference(c)`
 *     云量决定"天空被填了多少"。不透明的云需要缝隙让光进来、也让
 *     观者有东西可看（最佳 ~45%）；半透明的卷云满铺也是一块好画布
 *     （最佳 ~85%，因为光线能直接穿透，且整片天空都在发光）。
 *     所以**最优覆盖率随云体透明度移动**。
 *
 *  ② 单体透明度 `elementQuality(τ_full)`
 *     同样 100% 覆盖，薄卷云（τ≈0.9）与浓层积云（τ≈18）的光学后果
 *     相差一个数量级：前者是被点亮的画布，后者是不透光的灰幕。
 *     云量百分比**完全不携带这个信息** —— 必须由云属/云水路径给出。
 *
 * 上一版只看云量、且用同一个钟形处理所有层，于是：
 *   · 满铺薄卷云（教科书级"全火烧"）→ 质量 0.008 → 判成无烧
 *   · 满铺低云（真正的阴天）        → 质量 0.74  → 与卷云无法区分
 *
 * @param cover01  云量 0~1
 * @param role     层角色
 * @param levelKey 等压面键（用于取该层的云水路径；缺省按中云估计）
 */
export function cloudScreenQuality(
  cover01: number,
  role: Role,
  levelKey?: LevelKey,
  /** 该层相对湿度 % —— 用于剔除「模式报有云但空气其实很干」的假云幕 */
  rh?: number,
): number {
  const c = clamp(cover01, 0, 1);
  if (c <= 0.02) return 0;

  // τ_full = 该云属在 100% 覆盖时的光学厚度（由云水路径 + 有效半径决定）
  const tauFull = levelKey ? levelFullOpticalDepth(levelKey) : 9;
  if (tauFull <= 0) return 0;

  /**
   * 干空气惩罚。
   *
   * 模式的 `cloud_cover_XXXhPa` 本质是"格点云量"，在 RH 很低时它更可能是
   * 分层/平流的水汽输运而不是真正的云幕（云的物理前提是近饱和）。
   * 实测（Open-Meteo 层湿度）：300hPa 常见 68–100%，850hPa 96–99%。
   * 若某层 RH < 40%，把它当成真云幕会虚高"画布"面积。
   */
  const dryness =
    rh == null ? 1 : clamp((rh - 25) / 25, 0.25, 1);

  // ① 单体透明度：薄云 = 被点亮的画布；厚云 = 灰幕
  //    低云最吃亏（本来就要挡住地平线），卷云最受益
  const elementQuality = clamp(Math.exp(-Math.pow(tauFull / ROLE_TAU_TOLERANCE[role], 1.35)), 0, 1);

  // ② 覆盖率偏好：最优值随透明度上移（透明云可以满铺）
  const optimum = lerp(ROLE_OPTIMUM_OPAQUE[role], ROLE_OPTIMUM_THIN[role], clamp(elementQuality, 0, 1));
  const sigma = ROLE_COVER_SIGMA[role];
  const coveragePreference = Math.exp(-0.5 * Math.pow((c - optimum) / sigma, 2));

  // ③ 无云下限：覆盖率极低时确实没什么可烧
  const presence = smoothstep(0.02, 0.12, c);

  return clamp(presence * coveragePreference * (0.15 + 0.85 * elementQuality) * dryness, 0, 1);
}

/**
 * 层云量与「低/中/高云量汇总」的交叉校验 —— 剔除格点噪声。
 *
 * **为什么需要**：模式的 `cloud_cover_XXXhPa` 是逐等压面的格点值，
 * 而 `cloud_cover_low/mid/high` 是同一模式对整层的汇总。两者**物理上必须相容**：
 * 如果 700hPa 报 90% 而 mid 层汇总只有 10%，那多半是：
 *  · 该格点落在云的边缘，等压面插值产生了虚假的高值
 *  · 或者 summary 变量用的是不同的时空平均窗口
 *
 * 无论哪种原因，直接信任等压面值会让引擎在「模式自己都不一致」的地方
 * 给出虚假的云幕质量。
 *
 * 判据：若单层云量显著高于其所归属层的汇总值（差值 > DISAGREE_THRESHOLD），
 * 按差值比例降权 —— 但不归零，因为等压面值也可能比 summary 更准
 * （summary 是区域/时间平均，等压面是逐点值）。
 *
 * @param levelCover  该等压面云量 0~1
 * @param layerSummary 该层汇总云量 0~1（low/mid/high）
 * @returns 降权系数 0.35~1
 */
export function crossCheckLayerCloud(levelCover: number, layerSummary: number): number {
  const c = clamp(levelCover, 0, 1);
  const s = clamp(layerSummary, 0, 1);
  // 调用方只在汇总字段有效时调用；有效 0% 也必须校验 90% 的单层值。
  const excess = c - s;
  // 允许 25% 的不一致（等压面可以局部更高）
  if (excess <= 0.25) return 1;
  // 超出部分线性降权，最多降到 0.35
  const penalty = clamp(1 - (excess - 0.25) * 1.6, 0.35, 1);
  return penalty;
}

/** 沿等压面按高度插值云量（用于绘图/兼容，不做物理消光用） */
export function cloudAtHeightM(levels: Array<{ heightM: number; cover: number }>, heightM: number): number {
  if (!levels.length) return 0;
  const sorted = [...levels].sort((a, b) => a.heightM - b.heightM);
  if (heightM <= sorted[0].heightM) return sorted[0].cover;
  const last = sorted[sorted.length - 1];
  if (heightM >= last.heightM) return last.cover;
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i];
    const b = sorted[i + 1];
    if (heightM >= a.heightM && heightM <= b.heightM) {
      const t = (heightM - a.heightM) / Math.max(b.heightM - a.heightM, 1e-6);
      return lerp(a.cover, b.cover, t);
    }
  }
  return 0;
}

/** 在观测者距离 obsDistKm 处，按采样环线性插值某层云量 */
function coverAtObserverDistance(
  rings: ProfileRing[],
  key: LevelKey,
  obsDistKm: number,
): number {
  if (!rings.length) return 0;
  if (obsDistKm <= rings[0].ringKm) return rings[0].cover[key];
  const last = rings[rings.length - 1];
  // 超出数据范围：**持续性外推**（沿用最远已知值），而不是当成晴空。
  //
  // ── 与第四轮审查 NEW-02 的分歧，以及为什么保留外推 ──
  //
  // 审查指出：上一轮我在 `rayForRing` 写下的注释声称这里「按线性衰减返回」
  // 而函数体是恒定返回，注释与实现自相矛盾。**这个指控属实，是我的错**。
  // 但正确的修法是改注释，不是改实现 —— 因为线性衰减实测更糟：
  //
  // ① 单点模式（maxRingKm = 0，`NightskyScenario` 与部分离线路径）只有
  //    一个环，任何衰减都等于「本地云量向外迅速归零」。而模式的单点序列
  //    就是我们对这片大气的全部信息，假设它向外延续是唯一不引入虚构
  //    晴空的做法 —— 这就是「同一片大气换采样分辨率得同一个答案」。
  //
  // ② 多环模式加线性衰减会破坏「环透过率随距离单调不增」这个不变量
  //    （实测：末尾 450km 环的上游已无采样，衰减后 τ→0，T 从 0.75 跳到 1.00）。
  //    一个「更远的云反而照明更足」的剖面在视觉上就是错的。
  //
  // ③ 上一轮 P1-6 已经量化过反方向的代价：用 `maxRangeKm` 截短光路会
  //    把合法遮挡一起丢掉，整层阴天的 700hPa 从 faint 被抬成 minor
  //    （V 0.0967 → 0.1339），比原问题更严重。
  //
  // 结论：保留持续性外推，并**如实描述它**。所谓「单点克隆」不是漏洞，
  // 而是分辨率不变性的代价；真要抑制它，正确的位置是上游的采样策略
  // （单点模式下不要假装有 450km 光路），而不是在这里人为砍掉覆盖率。
  if (obsDistKm >= last.ringKm) return last.cover[key];
  for (let i = 0; i < rings.length - 1; i++) {
    const a = rings[i];
    const b = rings[i + 1];
    if (obsDistKm >= a.ringKm && obsDistKm <= b.ringKm) {
      const t = (obsDistKm - a.ringKm) / Math.max(b.ringKm - a.ringKm, 1e-6);
      return lerp(a.cover[key], b.cover[key], t);
    }
  }
  return last.cover[key];
}

// ═══════════════════════════════════════════════════════════════════════════
// Step 1 — 天文几何与光路采样网格
// ═══════════════════════════════════════════════════════════════════════════

export interface PathSample {
  offsetMin: number;
  timeMs: number;
  altitudeDeg: number;
  azimuthDeg: number;
  /** 太阳高度角 → 全天空辉光强度 0~1（broad twilight glow） */
  stage: number;
}

export interface LightPathPoint {
  ringKm: number;
  lat: number;
  lon: number;
}

export interface LightPathGrid {
  eventMs: number;
  mode: SunMode;
  eventAzimuthDeg: number;
  rings: LightPathPoint[];
  samples: PathSample[];
}

/**
 * Step 1：生成光路采样网格。
 *
 *  · 时间窗 [T0−20min, T0+40min]，步长 2min，共 31 帧。
 *  · 采样环 d ∈ {0, 30, 80, 150, 280, 450} km，沿**事件时刻**太阳方位角
 *    用球面大圆正解铺开（不是平面经纬度偏移，极区/高纬无畸变）。
 */
export function generateLightPathGrid(
  lat: number,
  lon: number,
  eventMs: number,
  mode: SunMode,
  stepMin = 2,
): LightPathGrid {
  const { startMin, endMin } = timelineBounds(mode);
  const samples: PathSample[] = [];
  for (let off = startMin; off <= endMin; off += stepMin) {
    const t = eventMs + off * 60000;
    const sp = sunPosition(t, lat, lon);
    samples.push({
      offsetMin: off,
      timeMs: t,
      altitudeDeg: sp.altitude,
      azimuthDeg: sp.azimuth,
      stage: smoothKnots(STAGE_KNOTS, sp.altitude),
    });
  }

  const eventSun = sunPosition(eventMs, lat, lon);
  const rings: LightPathPoint[] = RING_KM.map((d) => {
    const p = destinationPoint(lat, lon, eventSun.azimuth, d);
    return { ringKm: d, lat: p.lat, lon: p.lon };
  });

  return { eventMs, mode, eventAzimuthDeg: eventSun.azimuth, rings, samples };
}

// ═══════════════════════════════════════════════════════════════════════════
// Step 2 — 等压面云层解析与黄金云层提取
// ═══════════════════════════════════════════════════════════════════════════

export interface ProfileRing {
  ringKm: number;
  point: GeoPoint;
  sample: HourlySample;
  cover: Record<LevelKey, number>;
  heightM: Record<LevelKey, number>;
  /** 各层温度 °C（驱动云相态判别） */
  tempC: Partial<Record<LevelKey, number>>;
  /** 各层相对湿度 %（冰云需要近饱和） */
  rh: Partial<Record<LevelKey, number>>;
  /** 该环对观测者的视线是否被地平线切断（云太低太远） */
  visible: Record<LevelKey, boolean>;
  /**
   * 该环是否有等压面落在当地地形之下被清零（第七轮 P2-03）。
   *
   * 高原站点（昆明 1890m / 西宁 2260m / 拉萨 3650m）的 925 与 850hPa
   * 全在地下 —— 清零是对的（模式外推值不可信），但 `clearSky` 不能
   * 因此判成「晴空」：那是「我们不知道」，不是「确定没云」。
   */
  anyUnderground?: boolean;
}

export interface VerticalProfile {
  timeMs: number;
  rings: ProfileRing[];
  local: {
    cover: Record<LevelKey, number>;
    heightM: Record<LevelKey, number>;
    /** 本地地表高程 MSL (m) —— 用于区分「抬升到云上」与「本来就在高原」 */
    groundMslM: number;
    precipitation: number;
    humidity: number;
    visibilityM: number;
    /** 跨模型借用的标量来源；null 表示没有有效来源 */
    scalarSources: Partial<Record<'boundaryLayerM' | 'freezingLevelM' | 'visibilityM' | 'totalColumnWaterVapour', ModelId | null>>;
    cloudTotal: number;
    cloudLow: number;
    cloudMid: number;
    cloudHigh: number;
    /** 边界层高度 m（霾层厚度） */
    boundaryLayerM: number;
    /** 零度层高度 m */
    freezingLevelM: number;
    /** 地面直射辐射 W/m² */
    directRadiation: number;
    /** 地面散射辐射 W/m² */
    diffuseRadiation: number;
    /** 地面短波总辐射 W/m² */
    shortwaveRadiation: number;
    /** 大气顶短波辐照 W/m² */
    terrestrialRadiation: number;
    /** 对流有效位能 J/kg */
    cape: number;
    /** 整层可降水总量 kg/m² */
    totalColumnWaterVapour: number;
  };
  cloudBaseM: number | null;
  cloudTopM: number | null;
  goldenIndex: number;
  highIndex: number;
  /** 三态云场：部分/全部缺测时为 unknown，不能冒充确定晴空 */
  cloudState: 'clear' | 'cloudy' | 'unknown';
  clearSky: boolean;
}

/**
 * 把小时序列插值到任意时刻。
 *
 * **2026-11 升级**：云量改用**风场启发的时间平移修正**（`sampleAdvected`），
 * 标量（温度/湿度/辐射）仍用线性插值。
 *
 * 命名说明：这里**不是**严格意义上的半拉格朗日格式（那需要在二维/三维
 * 网格上做空间回溯轨迹）；我们只有本地与环向序列，实际做的是
 * 「沿风向把采样时刻平移一段」的一阶近似 —— 恢复相位信息，不提升精度。
 *
 * 为什么必须分开：
 *  · 温度、气压、辐射是**本地缓慢变化**的量，线性插值是正解
 *  · 云量是被风**平移输运**的 —— 300hPa 急流 100km/h 时，一小时里
 *    80km 外的云会移到头顶。逐点线性插值会把"云还没到"和"云已走"
 *    平均成一片均匀云，抹平峰值时刻、漂移云洞位置
 *
 * 只有在提供了高空风时才启用（`windSpeed*` 缺失时 lag=0，
 * 完全退化为原来的线性插值，行为不变）。
 *
 * @param sightAzimuthDeg 视线方位（太阳方位角），用于把风向投影到视线上。
 *        缺省不传则不做平流修正。
 */
export function interpolateHourly(
  samples: HourlySample[],
  timeMs: number,
  sightAzimuthDeg?: number,
  ringKm = 0,
): HourlySample {
  const scalarValid: NonNullable<HourlySample['scalarValid']> = {};
  const validSamples = (
    values: number[],
    validity: boolean[],
  ): { times: number[]; values: number[] } => {
    const times: number[] = [];
    const vals: number[] = [];
    for (let i = 0; i < samples.length; i++) {
      if (validity[i] && Number.isFinite(values[i])) {
        times.push(samples[i].timeMs);
        vals.push(values[i]);
      }
    }
    return { times, values: vals };
  };
  const isLocallyValid = (times: number[], targetMs: number): boolean =>
    times.some((t) => Math.abs(t - targetMs) <= 90 * 60000);
  /**
   * 标量时序插值。
   *
   * **有效性默认值必须是「未知即无效」，不能是「未知即有效」**（第十三轮修复）。
   *
   * 上一版 `samples.map((s) => s.scalarValid?.[field] ?? true)` 把
   * 「没有有效性标记」一律当成有效，而取值侧是 `fn(s)` 里的 `?? 0` ——
   * 两者合起来就是：**字段不存在 → 有效 0**。
   *
   * 生产路径里 `openMeteo` 对每个标量都显式写 `scalarValid`，所以这个坑
   * 只在旧版 localStorage 缓存上触发：`totalColumnWaterVapour` /
   * `boundaryLayerM` / `freezingLevelM` 是后来才加的字段，旧缓存里
   * 既没有键、也没有 `scalarValid` 条目。实测后果：
   *
   *   · TCWV 被当成 0 kg/m² → `tcwvFactor` 钳到 0.8 下界（最干端）
   *   · BLH 被当成 0 → `aboveBoundaryLayer` 恒为 false
   *     → 高原站点（拉萨 3650m、昆明 1890m）霾/雾否决整条失效
   *     —— 第七轮 P1-04 修过的 bug 的回归路径
   *   · FLH 被当成 0 → 云相态判据吃到假零度层
   *
   * 修法：`?? true` 改成「有显式标记时用它，没有标记时要求字段确实存在」。
   * `fn` 里的 `?? 0` 仍然保留 —— 它是给「有标记但值为 undefined」的
   * 病态缓存兜底的，此时 validity 已经是 false，0 不会进入序列。
   */
  const pickScalar = (field: HourlyScalarField, fn: (s: HourlySample) => number, fallback = 0): number => {
    const validity = samples.map((s) => {
      const explicit = s.scalarValid?.[field];
      if (explicit !== undefined) return explicit;
      // 无标记：只认真实存在的数值。0 是合法观测，所以不用 `> 0` 判据。
      const raw = s[field];
      return typeof raw === 'number' && Number.isFinite(raw);
    });
    const series = validSamples(samples.map(fn), validity);
    scalarValid[field] = isLocallyValid(series.times, timeMs);
    return scalarValid[field] ? samplePiecewise(series.times, series.values, timeMs) : fallback;
  };
  const midWindSpeed = pickScalar('windSpeed500', (s) => s.windSpeed500 ?? 0);
  const windSeries = validSamples(
    samples.map((s) => s.windDir500 ?? Number.NaN),
    samples.map((s) => {
      const explicit = s.scalarValid?.windDir500;
      if (explicit !== undefined) return explicit;
      const raw = s.windDir500;
      return typeof raw === 'number' && Number.isFinite(raw);
    }),
  );
  scalarValid.windDir500 = isLocallyValid(windSeries.times, timeMs);
  const midWindDir = scalarValid.windDir500
    ? ((Math.atan2(
        samplePiecewise(windSeries.times, windSeries.values.map((v) => Math.sin((v * Math.PI) / 180)), timeMs),
        samplePiecewise(windSeries.times, windSeries.values.map((v) => Math.cos((v * Math.PI) / 180)), timeMs),
      ) * 180) / Math.PI + 360) % 360
    : Number.NaN;
  const lagMs =
    sightAzimuthDeg != null && midWindSpeed > 0 && Number.isFinite(midWindDir)
      ? advectionLagMs(midWindDir, midWindSpeed, sightAzimuthDeg, ringKm)
      : 0;
  const cloudTargetMs = timeMs - lagMs;

  const cloud = {} as Record<LevelKey, number>;
  const cloudValid: NonNullable<HourlySample['cloudValid']> = {};
  const levelHeightM = {} as Record<LevelKey, number>;
  const levelHeightValid: NonNullable<HourlySample['levelHeightValid']> = {};
  const levelTempC: Partial<Record<LevelKey, number>> = {};
  const levelHumidity: Partial<Record<LevelKey, number>> = {};
  for (const k of LEVEL_KEYS) {
    const cloudSeries = validSamples(samples.map((s) => s.cloud[k]), samples.map((s) => s.cloudValid?.[k] ?? true));
    cloudValid[k] = isLocallyValid(cloudSeries.times, cloudTargetMs);
    cloud[k] = cloudValid[k]
      ? lagMs !== 0
        ? sampleAdvected(timeMs, cloudSeries.times, cloudSeries.values, lagMs)
        : samplePiecewise(cloudSeries.times, cloudSeries.values, timeMs)
      : 0;
    const heightSeries = validSamples(
      samples.map((s) => s.levelHeightM[k]),
      samples.map((s) => s.levelHeightValid?.[k] ?? true),
    );
    levelHeightValid[k] = isLocallyValid(heightSeries.times, timeMs);
    levelHeightM[k] = levelHeightValid[k]
      ? samplePiecewise(heightSeries.times, heightSeries.values, timeMs)
      : LEVEL_BY_KEY[k].nominalM;
    const tempSeries = validSamples(samples.map((s) => s.levelTempC[k] ?? Number.NaN), samples.map(() => true));
    if (isLocallyValid(tempSeries.times, timeMs)) {
      levelTempC[k] = samplePiecewise(tempSeries.times, tempSeries.values, timeMs);
    }
    const rhSeries = validSamples(samples.map((s) => s.levelHumidity?.[k] ?? Number.NaN), samples.map(() => true));
    if (isLocallyValid(rhSeries.times, timeMs)) {
      levelHumidity[k] = samplePiecewise(rhSeries.times, rhSeries.values, timeMs);
    }
  }
  return {
    timeMs,
    cloud,
    cloudValid,
    levelHeightM,
    levelHeightValid,
    scalarValid,
    levelTempC,
    levelHumidity,
    boundaryLayerM: pickScalar('boundaryLayerM', (s) => s.boundaryLayerM ?? 0),
    freezingLevelM: pickScalar('freezingLevelM', (s) => s.freezingLevelM ?? 0),
    directRadiation: pickScalar('directRadiation', (s) => s.directRadiation ?? 0),
    diffuseRadiation: pickScalar('diffuseRadiation', (s) => s.diffuseRadiation ?? 0),
    shortwaveRadiation: pickScalar('shortwaveRadiation', (s) => s.shortwaveRadiation ?? 0),
    terrestrialRadiation: pickScalar('terrestrialRadiation', (s) => s.terrestrialRadiation ?? 0),
    cape: pickScalar('cape', (s) => s.cape ?? 0),
    totalColumnWaterVapour: pickScalar('totalColumnWaterVapour', (s) => s.totalColumnWaterVapour ?? 0),
    cloudLow: pickScalar('cloudLow', (s) => s.cloudLow),
    cloudMid: pickScalar('cloudMid', (s) => s.cloudMid),
    cloudHigh: pickScalar('cloudHigh', (s) => s.cloudHigh),
    cloudTotal: pickScalar('cloudTotal', (s) => s.cloudTotal),
    precipitation: pickScalar('precipitation', (s) => s.precipitation),
    humidity: pickScalar('humidity', (s) => s.humidity, 55),
    visibilityM: pickScalar('visibilityM', (s) => s.visibilityM),
    surfacePressureHpa: pickScalar('surfacePressureHpa', (s) => s.surfacePressureHpa, 1013.25),
    windSpeed500: midWindSpeed,
    windDir500: midWindDir,
  };
}

/**
 * Step 2：解析垂直云层剖面。
 *
 * 近场加权：0km 0.66、30km 0.34 —— 「头顶能不能烧起来」的主判据。
 * 更远的环只作为光路拦截体，不参与本地云幕评分。
 * 同时逐层判断观测者视线是否被地平线切断（isVisibleFromObserver）。
 */
export function parseVerticalCloudProfile(
  bundle: ForecastBundle,
  model: ModelId,
  timeMs: number,
  observerHeightM = 0,
  /** 视线方位（太阳方位角）；提供时启用云量的平流修正 */
  sightAzimuthDeg?: number,
): VerticalProfile {
  const ds = bundle.models[model];
  const rings: ProfileRing[] = ds.rings.map((r, ringIdx) => {
    const s = interpolateHourly(r.samples, timeMs, sightAzimuthDeg, r.ringKm);
    const cover = {} as Record<LevelKey, number>;
    const heightM = {} as Record<LevelKey, number>;
    const visible = {} as Record<LevelKey, boolean>;
    const tempC: Partial<Record<LevelKey, number>> = {};
    const rh: Partial<Record<LevelKey, number>> = {};

    // **地下等压面必须清零**（P0 修复）。
    //
    // 数值预报会对低于地形的等压面做外推，返回非零的 cloud_cover。
    // 拉萨（地面 3650m）的 1000/925/850/700hPa 全部在岩石里，却带着云量。
    // 不清零会导致：
    //   · 地面站被误判成「站在云海之上」（observerMsl 3650 > lowTop 1500+120）
    //     → cloudSeaReversal 假触发，白送 +0.16 鲜艳度
    //   · cloudBaseM 被算成地下的 780m，UI 显示「低云底 780m」
    // 判据用当地环的地形高程（该环自己的 DEM），不是观测者海拔。
    const ringTerrainM = Math.max(
      bundle.terrain[ringIdx]?.elevationM ?? bundle.localElevationM ?? 0,
      0,
    );
    const undergroundLimitM = ringTerrainM + 20;
    // 记录「本环是否有等压面被地下判据清零」（第七轮 P2-03）。
    // 高原站点（昆明 1890m / 西宁 2260m / 拉萨 3650m）的 925 与 850hPa
    // 全在地下，清零是对的（模式外推值不可信），但 `clearSky` 不能因此
    // 判成「晴空」—— 那是「我们不知道」，不是「确定没云」。
    let anyUnderground = false;

    for (const k of LEVEL_KEYS) {
      heightM[k] = s.levelHeightM[k];
      const isUnderground = heightM[k] < undergroundLimitM;
      if (isUnderground) anyUnderground = true;
      // 位于地下：模型外推值不可信，按「无云」处理（而不是当作真实观测）
      cover[k] = isUnderground ? 0 : clamp(s.cloud[k] / 100, 0, 1);
      visible[k] = !isUnderground && isVisibleFromObserver(heightM[k], observerHeightM, r.ringKm);
      const t = s.levelTempC?.[k];
      if (typeof t === 'number') tempC[k] = t;
      const h = s.levelHumidity?.[k];
      if (typeof h === 'number') rh[k] = h;
    }
    return { ringKm: r.ringKm, point: r.point, sample: s, cover, heightM, tempC, rh, visible, anyUnderground };
  });

  const near = rings.filter((r) => r.ringKm <= 30);
  const weights: number[] = near.map((r) => (r.ringKm === 0 ? 0.66 : 0.34));

  const cover = {} as Record<LevelKey, number>;
  const heightM = {} as Record<LevelKey, number>;
  const validCloudLevels = new Set<LevelKey>();
  for (const k of LEVEL_KEYS) {
    const cloudWeights = near.map((r, i) => {
      const terrain = Math.max(bundle.terrain.find((t) => t.ringKm === r.ringKm)?.elevationM ?? bundle.localElevationM ?? 0, 0);
      const aboveGround = r.heightM[k] >= terrain + 20;
      return aboveGround && (r.sample.cloudValid?.[k] ?? true) ? weights[i] : 0;
    });
    const heightWeights = near.map((r, i) => ((r.sample.levelHeightValid?.[k] ?? true) ? weights[i] : 0));
    const cloudWeightSum = cloudWeights.reduce((a, b) => a + b, 0);
    const heightWeightSum = heightWeights.reduce((a, b) => a + b, 0);
    if (cloudWeightSum > 0) validCloudLevels.add(k);
    cover[k] = cloudWeightSum
      ? near.reduce((acc, r, i) => acc + r.cover[k] * cloudWeights[i], 0) / cloudWeightSum
      : 0;
    heightM[k] = heightWeightSum
      ? near.reduce((acc, r, i) => acc + r.heightM[k] * heightWeights[i], 0) / heightWeightSum
      : LEVEL_BY_KEY[k].nominalM;
  }

  /**
   * 近场加权标量。
   *
   * **缺值判据必须三态**（第十三轮修复）：
   *   · `scalarValid[field] === true`  → 真实观测，参与加权
   *   · `scalarValid[field] === false` → 明确缺测，跳过
   *   · `scalarValid[field] === undefined` → **字段本身是否存在**决定
   *
   * 上一版只判 `=== false`，然后 `sample[field] ?? 0` —— 于是
   * 「字段不存在」被当成「有效值 0」。这在新缓存里无碍（`openMeteo` 对每个
   * 标量都显式写了 `scalarValid`），但旧版 localStorage 缓存里相反：
   * `totalColumnWaterVapour` / `boundaryLayerM` / `freezingLevelM` 这几个
   * 后加的字段根本没有键，`scalarValid` 也是空的。
   *
   * 实测后果（旧缓存 + 主源缺这三个字段、对照源有值）：
   *   · `totalColumnWaterVapour` 被当作 0 kg/m² → `tcwvFactor` 钳到 0.8 下界（最干端）
   *   · `boundaryLayerM` 被当作 0 → `aboveBoundaryLayer` 恒为 false
   *     → 高原站点（拉萨 3650m、昆明 1890m）的霾/雾否决整条失效
   *     —— 这正是第七轮 P1-04 修过的那个 bug 的回归路径
   *   · `freezingLevelM` 被当作 0 → 云相态判据吃到假零度层
   *   · 且 `scalarSources` 误标成 `ecmwf`（本该是借值的 `gfs`），
   *     使置信度按"主源自有数据"计入，虚高完整度
   *
   * `visibilityM` 当时侥幸没中招，是因为 `borrowScalar` 之外还有
   * `visibilityM > 0` 的显式判据在兜底；其余三个没有。
   */
  const weightedScalar = (field: HourlyScalarField): { value: number; valid: boolean } => {
    let sum = 0;
    let weight = 0;
    for (let i = 0; i < near.length; i++) {
      const sample = near[i].sample;
      const explicit = sample.scalarValid?.[field];
      if (explicit === false) continue;
      if (explicit === undefined) {
        // 没有有效性标记时，只接受**真实存在的数值**。
        // `0` 是合法观测（如 BLH=0 的地面逆温），所以判据是
        // "typeof === number 且有限"，不是 "> 0"。
        if (typeof sample[field] !== 'number' || !Number.isFinite(sample[field])) continue;
      }
      const value = sample[field] ?? 0;
      if (!Number.isFinite(value)) continue;
      sum += value * weights[i];
      weight += weights[i];
    }
    return { value: weight > 0 ? sum / weight : 0, valid: weight > 0 };
  };
  const wpick = (field: HourlyScalarField, fallback = 0): number => {
    const picked = weightedScalar(field);
    return picked.valid ? picked.value : fallback;
  };

  const scalarSources: Partial<Record<'boundaryLayerM' | 'freezingLevelM' | 'visibilityM' | 'totalColumnWaterVapour', ModelId | null>> = {};
  const borrowScalar = (
    field: 'boundaryLayerM' | 'freezingLevelM' | 'visibilityM' | 'totalColumnWaterVapour',
  ): number => {
    const own = weightedScalar(field);
    if (own.valid) {
      scalarSources[field] = model;
      return own.value;
    }
    for (const m of Object.keys(bundle.models) as ModelId[]) {
      if (m === model) continue;
      const ds2 = bundle.models[m];
      if (!ds2?.rings.length) continue;
      const near2 = ds2.rings.filter((r) => r.ringKm <= 30);
      const list2 = near2.length ? near2 : ds2.rings;
      let sum = 0;
      let weight = 0;
      for (const r of list2) {
        const smp = interpolateHourly(r.samples, timeMs);
        if (smp.scalarValid?.[field] === false) continue;
        const w = r.ringKm === 0 ? 0.66 : 0.34;
        sum += (smp[field] ?? 0) * w;
        weight += w;
      }
      if (weight > 0) {
        scalarSources[field] = m;
        return sum / weight;
      }
    }
    scalarSources[field] = null;
    return 0;
  };

  // 云底/云顶：必须按**高度**排序，不能按 hPa 排序后再取首尾。
  // 门槛取 20%（而不是 50%）：只要有两成覆盖，那就是被摄影师看见的云底。
  const withCloud = LEVEL_KEYS.filter((k) => cover[k] >= 0.2)
    .map((k) => ({ key: k, heightM: heightM[k] }))
    .sort((a, b) => a.heightM - b.heightM);

  const goldenIndex = clamp(
    0.5 * cloudScreenQuality(cover['600'], 'golden', '600') +
      0.5 * cloudScreenQuality(cover['500'], 'golden', '500'),
    0,
    1,
  );
  // 高云索引：从 2 层扩到 4 层（新增 250/200hPa 卷云顶）。
  // 权重按高度递增 —— 越高的卷云在二烧阶段受光越久，贡献越大。
  const highIndex = clamp(
    0.20 * cloudScreenQuality(cover['400'], 'high', '400') +
      0.30 * cloudScreenQuality(cover['300'], 'high', '300') +
      0.28 * cloudScreenQuality(cover['250'], 'high', '250') +
      0.22 * cloudScreenQuality(cover['200'], 'high', '200'),
    0,
    1,
  );

  const localGroundM = Math.max(bundle.terrain[0]?.elevationM ?? bundle.localElevationM ?? 0, 0);
  const relevantLevels = LEVEL_KEYS.filter((k) => heightM[k] >= localGroundM + 20);
  const hasCloud = relevantLevels.some((k) => validCloudLevels.has(k) && cover[k] >= 0.05);
  const allRelevantLevelsValid = relevantLevels.length > 0 && relevantLevels.every((k) => validCloudLevels.has(k));
  const cloudState: 'clear' | 'cloudy' | 'unknown' = hasCloud
    ? 'cloudy'
    : allRelevantLevelsValid
      ? 'clear'
      : 'unknown';

  return {
    timeMs,
    rings,
    local: {
      cover,
      heightM,
      // 本地地表高程：用于「抬升到云上」与「本来就在高原」的区分
      groundMslM: Math.max(bundle.terrain[0]?.elevationM ?? bundle.localElevationM ?? 0, 0),
      precipitation: wpick('precipitation'),
      humidity: wpick('humidity', 55),
      visibilityM: borrowScalar('visibilityM'),
      scalarSources,
      cloudTotal: wpick('cloudTotal'),
      cloudLow: wpick('cloudLow'),
      cloudMid: wpick('cloudMid'),
      cloudHigh: wpick('cloudHigh'),
      boundaryLayerM: borrowScalar('boundaryLayerM'),
      freezingLevelM: borrowScalar('freezingLevelM'),
      directRadiation: wpick('directRadiation'),
      diffuseRadiation: wpick('diffuseRadiation'),
      shortwaveRadiation: wpick('shortwaveRadiation'),
      terrestrialRadiation: wpick('terrestrialRadiation'),
      cape: wpick('cape'),
      totalColumnWaterVapour: borrowScalar('totalColumnWaterVapour'),
    },
    cloudBaseM: withCloud.length ? withCloud[0].heightM : null,
    cloudTopM: withCloud.length ? withCloud[withCloud.length - 1].heightM : null,
    goldenIndex,
    highIndex,
    cloudState,
    clearSky: cloudState === 'clear',
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// Step 3 — 曲率切线光追与远方云墙一票否决
// ═══════════════════════════════════════════════════════════════════════════

export interface RayStation {
  ringKm: number;
  /** 光线在该环处的 MSL 海拔 m */
  rayHeightM: number;
  /** 该环真实地形海拔 m */
  terrainM: number;
  /** 该环可见地表（含曲率）的海拔 m */
  surfaceM: number;
  /** 兼容旧 UI：仅 terrain-blocked 时为 true */
  terrainBlocked: boolean;
  status: 'ok' | 'ground-shadow' | 'terrain-blocked' | 'out-of-range';
  /** 该环在光线高度处的云量 0~1 */
  cloudAtRay: number;
  /** 该环降水 mm/h */
  precipitation: number;
  /** 累计光学厚度 */
  cumulativeTau: number;
  /** 累计透过率 */
  transmittance: number;
}

export interface RayMarchResult {
  stations: RayStation[];
  /**
   * 参考层（黄金层 600hPa）的**有效照明度** 0~1。
   *
   * 含直射与黄昏散射两部分，与主评分同源，用于判"进光天窗是否打开"。
   * 注意它**不是**"直射光还剩多少"—— 太阳越低散射占比越高，
   * 这个量会随太阳下沉而回升。要直射份额请用 `directTransmittance`。
   */
  transmittance: number;
  /** 参考层的纯直射份额 0~1（不含散射分量），随太阳下沉单调递减 */
  directTransmittance: number;
  /** 地形切断发生在哪一环（null = 未被切断） */
  blockedAtKm: number | null;
  /** 光线因地球曲率触地的距离（Infinity = 未触地） */
  groundHitKm: number;
  /** 累计光学厚度 */
  opticalDepth: number;
  /** 进光天窗是否被封死 */
  skyWindowClosed: boolean;
  /** 有效光程 km */
  effectiveRangeKm: number;
  /** 逐层朝太阳方向的透过率（含大气 + 沿途云 + 降水），按层键索引 */
  perLevelTransmittance: Record<LevelKey, number>;
  /** 逐层在自身厚度带内的累计穿越长度 (km)，用于诊断斜程放大 */
  perLevelPathKm: Record<LevelKey, number>;
}

export interface RayMarchOptions {
  /** 降水惩罚起始阈值 mm/h */
  precipThreshold?: number;
  /** 最大步进距离 */
  maxRangeKm?: number;
  /** 是否统计目标层自身厚度带内的消光（默认 true） */
  includeSelfExtinction?: boolean;
  /** 由辐射反演得到的整层云光学厚度乘子；1 = 不修正 */
  cotFactor?: number;
  /**
   * 汇总字段 `transmittance` / `directTransmittance` 取哪一层作为参考。
   *
   * 默认 `'600'`（黄金层）—— 主评分与旧调用点都按它。
   * 剖面图切到 300hPa 时必须显式传 `'300'`，否则图上标的是 300hPa
   * 而读数仍是 600hPa 的值（P1 修复：上一版写死 `refLevel = '600'`）。
   */
  refLevel?: LevelKey;
}

/**
 * 逐层朝太阳方向的直射光透过率 —— 引擎的核心积分。
 *
 * 几何：H_ray(d) = H₀ + d·tan(α) + d²/(2·R_eff)
 *
 * 对被照亮的某一层 L，光线从 L 出发朝太阳方向前进，依次：
 *   1. 穿越 L 自己的厚度带       → 自身消光（斜程！掠射时可达上百公里）
 *   2. 抬升到 L 之上             → 越过更高层（更高层的云不挡 L 的光）
 *   3. 下沉穿过各低层云的厚度带 → 真正的"云墙"遮挡
 *   4. 触地（晨昏线）或撞山      → 光路终止
 *
 * **关键修正（上一版的两处致命错误）：**
 *
 *  · 消光必须按**路径长度**积分：τ = ∫κ·cloud·ds，而不是在每个采样环上
 *    把该点整根垂直气柱的 τ 累加一次。后者会让同一片云的光学厚度随
 *    采样点数量线性膨胀 —— 换个环距就换一个答案，物理上不成立。
 *
 *  · 消光必须按**实际穿越的层**计，而不是"低于光线的云都算遮挡"。
 *    黄昏时曲率让光线在远端抬升到目标层之上，如果按后者，
 *    目标层自己在远端会被当成挡光的云墙再收一次 τ。
 *
 * 修正后：同一片大气无论用几个采样环、环距多少，τ 都只有一个答案。
 */
export function rayMarchingTransmittance(
  targetHeightM: number,
  sunAltitudeDeg: number,
  rings: ProfileRing[],
  terrainM: number[],
  options: RayMarchOptions = {},
): RayMarchResult {
  const precipTh = options.precipThreshold ?? 0.5;
  // 实测辐射分量（ground-level，来自 Open-Meteo 的 direct_radiation / diffuse_radiation）
  const directRadiationW = rings[0]?.sample?.directRadiation ?? 0;
  const diffuseRadiationW = rings[0]?.sample?.diffuseRadiation ?? 0;
  const maxRange = options.maxRangeKm ?? 450;
  const includeSelf = options.includeSelfExtinction ?? true;
  // 由 SW/TOA 反演的整层 COT 乘子（1 = 不修正）
  const cotFactor = Number.isFinite(options.cotFactor) && (options.cotFactor as number) > 0
    ? (options.cotFactor as number)
    : 1;

  const emptyPerLevel = Object.fromEntries(LEVEL_KEYS.map((k) => [k, 1])) as Record<LevelKey, number>;
  const emptyPath = Object.fromEntries(LEVEL_KEYS.map((k) => [k, 0])) as Record<LevelKey, number>;

  if (!rings.length) {
    return {
      stations: [],
      transmittance: 0,
      directTransmittance: 0,
      blockedAtKm: null,
      groundHitKm: Infinity,
      opticalDepth: 0,
      skyWindowClosed: true,
      effectiveRangeKm: 0,
      perLevelTransmittance: emptyPerLevel,
      perLevelPathKm: emptyPath,
    };
  }

  // ── 1. 光路能走多远：触地 / 撞山 ──
  const groundHit = groundHitDistanceKm(targetHeightM, sunAltitudeDeg);
  let maxReach = Math.min(groundHit, maxRange);
  let blockedAtKm: number | null = null;

  // 地形用线性插值，而不是只看采样环所在点 —— 否则环距一改，遮挡结论就改
  const terrainAt = (d: number): number => {
    if (!terrainM.length) return 0;
    const ringKmArr = rings.map((r) => r.ringKm);
    if (d <= ringKmArr[0]) return terrainM[0] ?? 0;
    const lastIdx = ringKmArr.length - 1;
    if (d >= ringKmArr[lastIdx]) return terrainM[lastIdx] ?? 0;
    for (let i = 0; i < lastIdx; i++) {
      if (d >= ringKmArr[i] && d <= ringKmArr[i + 1]) {
        const t = (d - ringKmArr[i]) / Math.max(ringKmArr[i + 1] - ringKmArr[i], 1e-6);
        return lerp(terrainM[i] ?? 0, terrainM[i + 1] ?? 0, t);
      }
    }
    return 0;
  };

  const rayAt = (d: number): number => rayHeightM(targetHeightM, sunAltitudeDeg, d);

  // 地形遮挡：在 [0, maxReach] 内扫描，找第一次 ter > ray
  const scanStepKm = 1;
  for (let d = scanStepKm; d <= maxReach; d += scanStepKm) {
    if (terrainAt(d) > rayAt(d)) {
      blockedAtKm = d;
      maxReach = d;
      break;
    }
  }

  // ── 2. 云的光学厚度 ──
  //
  // 主量是**垂直光学厚度** τ_vert = τ_full · cover（只依赖云量与云属），
  // 再乘掠射气团因子 X = pathLength/thickness（上限 AIRMASS_CAP）。
  //
  // 为什么不能直接用几何路径长度乘 κ：平面平行云的掠射路径在 α→0 时
  // 发散，40% 覆盖的黄金层会算出 τ≈114，整片天空变漆黑 —— 而真实的
  // 破碎云有缝隙，掠射光走的是云隙。气团上限正是这个次网格修正。
  const perLevelTau: Record<LevelKey, number> = Object.fromEntries(LEVEL_KEYS.map((k) => [k, 0])) as never;
  const perLevelCover: Record<LevelKey, number> = Object.fromEntries(LEVEL_KEYS.map((k) => [k, 0])) as never;
  const perLevelPathKm: Record<LevelKey, number> = Object.fromEntries(LEVEL_KEYS.map((k) => [k, 0])) as never;
  const levelHeightOf = (k: LevelKey): number => rings[0]?.heightM?.[k] ?? LEVEL_BY_KEY[k].nominalM;

  // **每层的高度带必须互不重叠**（第七轮审查 P0-02）。
  //
  // 上一版直接用 `[levelH − half, levelH + half]`，而 `LEVEL_THICKNESS_M`
  // 的半厚度是按「云属典型厚度」取的，相邻层的中线距离却只有
  // 1.2–2.2km —— 实测 9 组相邻层**全部重叠**：
  //
  //   200∩250=3500m  250∩300=3100m  300∩400=3750m  400∩500=3350m
  //   500∩600=2800m  600∩700=2600m  700∩850=2700m  850∩925=1570m  925∩1000=1220m
  //
  // `pathLengthInBand` 对每层**独立**求区间，于是 9500m 那段光路同时落在
  // 300hPa 带和 250hPa 带里，两层的 β_eff 各乘一次 —— 同一团空气被
  // 消光两次。这是第四轮「云隙被算两次」的同类错误，只是从云隙换成了层带。
  //
  // 修法：用**相邻层位势高度的中线**划分，保证每个高度只属于一层。
  // 带宽仍然由 `LEVEL_THICKNESS_M` 控制（保留云属语义），但上界不得超过
  // 与上层的边界、下界不得低于与下层的边界。
  const bands = cloudLevelBands(Object.fromEntries(LEVEL_KEYS.map((k) => [k, levelHeightOf(k)])) as Record<LevelKey, number>);
  const bandOf = (idx: number): { lo: number; hi: number } => bands[idx];

  for (let idx = 0; idx < LEVEL_KEYS.length; idx++) {
    const k = LEVEL_KEYS[idx];
    const { lo, hi } = bandOf(idx);
    if (hi <= lo) continue;

    const { lengthKm, intervals } = pathLengthInBand(targetHeightM, sunAltitudeDeg, lo, hi, maxReach);
    if (!lengthKm || !intervals.length) continue;

    // 用区间中点的云量做水平距离加权平均（不同环的云量不同）
    let coverAcc = 0;
    let horizKm = 0;
    for (const iv of intervals) {
      const dMid = (iv.fromKm + iv.toKm) / 2;
      const segHoriz = iv.toKm - iv.fromKm;
      coverAcc += coverAtObserverDistance(rings, k, dMid) * segHoriz;
      horizKm += segHoriz;
    }
    const coverEff = clamp(coverAcc / Math.max(horizKm, 1e-6), 0, 1);
    perLevelCover[k] = coverEff;
    perLevelPathKm[k] = lengthKm;
    if (coverEff <= 0.02) continue;

    const isSelfBand = lo <= targetHeightM && targetHeightM <= hi;
    if (isSelfBand && !includeSelf) continue;

    // 带厚必须用**划分后的实际带宽**，不能用 LEVEL_THICKNESS_M × 2 ——
    // 否则 β_eff（= τ_full / 厚度）会与实际积分区间不一致。
    const thicknessKm = (hi - lo) / 1000;

    // 云相态修正（2026-11）：同样的冰水路径，冰云的光学厚度只有水云的 1/2~1/3
    // （冰晶有效半径是水滴的 2–3 倍）。用各层温度+RH 动态判别。
    const repRing = rings[0];
    const phaseFactor = cloudPhaseTauFactor(repRing?.tempC?.[k], repRing?.rh?.[k], LEVEL_MICROPHYSICS[k]?.reffUm ?? 10);

    // **破碎云透过率**（2026-11 重写，修复 P0-1）
    //
    // 旧实现有两处叠加错误：
    //   ① `cloudBetaPerKm(k)` 把 τ_full 当成了 per-km 体消光（等价假设每层 1km 厚），
    //      使 1000hPa（0.4km）低估 2.5×、200hPa（2.2km）高估 2.2×；
    //   ② 这里已算出「含云隙」的 β_eff·D，下游 `directIllumination` 又套了
    //      一层 `1−c+c·e^(−τ)` —— 云隙被算了两次，80% 覆盖 + 100km 时
    //      透过率虚高 **43 倍**。
    //
    // 现在统一由 `cloudLayerTau` 给出该层的 τ（已含云隙），
    // 下游只做 `exp(−τ)` 累乘，不再有任何 `1−c+c·exp` 外壳。
    // 云块水平尺度**必须按云属取**：卷云是沿风伸展的长条（100–1000km），
    // 用对流云的 30km 会让 30% 薄卷云挡住下层 54% 的光 —— 与
    // 「黄金层 + 卷云 = 教科书级大烧」的行业共识相反。见 CLOUD_ELEMENT_BY_ROLE_KM。
    const elementKm = CLOUD_ELEMENT_BY_ROLE_KM[ROLE_OF(k)];
    const betaBlock = cloudBetaPerKm(k, thicknessKm) * phaseFactor * cotFactor;

    if (isSelfBand) {
      // **自消光只算一次，绝不按区间分段累加**（P1 修复 + 实测纠正）。
      //
      // 两个诉求看似冲突：
      //   ① 头顶那团云照亮自己时，斜程不该随整条光路发散（否则 40% 覆盖的
      //      黄金层会算出 τ≈114，整片天空漆黑）
      //   ② 100km 外的同层云墙确实是遮挡体，不该被一起截断
      //
      // 上一版只用 `min(lengthKm, thicknessKm*2)` 满足 ①，牺牲了 ②；
      // 我第一次的修法把区间拆成 near/far 两段各自求 τ 再相加 —— 那是**错的**：
      // `cloudLayerDirectTransmittance` 在 D ≤ L 时饱和为 `(1−c)+c·e^(−βD)`，
      // τ 对路径不是线性的，分段求和会把 τ 按段数放大（实测 29.8km 一段
      // τ=3.00，拆成 24.7+5.1 两段变成 5.99，拆三段变 8.99）——
      // 整层阴天因此从 faint 被抬成 minor。
      //
      // 正确口径：**同层云对自身光路只有一个 τ**。用全路径的覆盖率
      // `coverEff`（已按水平距离加权，远端云墙的覆盖率自然包含在内），
      // 但路径长度取「云体自身厚度」——云内穿行的斜程按厚度计，
      // 而远端同层云的遮挡体现在 `coverEff` 里（满铺时 β_eff 更大）。
      // 这样既不会分段放大，也不会像上一版那样把远端云墙覆盖率一起丢掉。
      const selfPathKm = Math.min(thicknessKm * 2, Math.max(lengthKm, thicknessKm));
      perLevelTau[k] = cloudLayerTau(coverEff, selfPathKm, betaBlock, elementKm);
    } else {
      perLevelTau[k] = cloudLayerTau(coverEff, lengthKm, betaBlock, elementKm);
    }
  }

  // 降水：沿光路做**按路径长度**的梯形积分（第七轮 P2-06）。
  //
  // 上一版是 `for (const d of [10,30,60,100,150,220,300,400])`
  // 每个探测点独立加一份 τ —— 总量正比于**探测点个数**而不是路径长度：
  // α=−3° 时 maxReach≈91km 只有 3 个点，α=+30° 时 8 个点。
  // 改 maxRangeKm 或环距就换一个答案，与「同一片大气换采样分辨率
  // 得同一个答案」这条不变量直接冲突。
  //
  // 现在用固定步长（10km）的梯形积分，步长与环距解耦：
  //   τ_precip = ∫ a(p(d)) dd / 步长归一化
  // 这样无论 maxReach 是多少，单位路径的惩罚是一致的。
  const precipTau = precipitationOpticalDepth(rings, 0, Math.max(maxReach, 0), precipTh);

  // 整条光路的累计光学厚度（各层之和 + 降水）
  //
  // 注意：这是「沿线所有被穿过的层」的总和，用于诊断"挡了多少"。
  // 它不是任何单一透过率的分母 —— 逐层透过率用 `effectiveIllumination`，
  // 那里已按破碎云形式逐层累乘。
  const totalTau = LEVEL_KEYS.reduce((a, k) => a + perLevelTau[k], 0) + precipTau;

  // ── 3. 逐层朝太阳方向的透过率 ──
  //
  // 光路几何的真相（别凭直觉）：对 4200m 的目标云、α=−1.5°，
  // 朝太阳方向的光线是**先下沉**（195km 处降到 1653m），再被地球曲率抬回，
  // 到 450km 时升到 6030m。所以这条光路**两端高、中间低**，
  // 它实实在在穿过了 850 / 700 / 500 / 600 四层。
  //
  // 结论：**所有被光路穿越的层都参与遮挡**，不能按"只算更高层"简化 ——
  // 那会把最常见的黄昏构型（低层有零散碎云）的遮挡整个漏掉。
  // 判定"是否穿过"完全由几何给出（perLevelPathKm > 0），不需要人工排序。
  //
  // 破碎云的透过率不能用"面积平均 τ"直接代入 Beer–Lambert：
  //
  //    错误：T = exp(−τ_full · c · X)      ← 等于假设整层是均匀雾
  //    正确：T = (1−c) + c · exp(−τ_full · X)
  //
  // 取 20% 覆盖的 700hPa 层、X=1.63：错误式给 T=0.0075（光几乎全被吃掉），
  // 正确式给 T=0.80（八成路程走云隙）。累乘四层后前者是 2.45e−7
  // （黄金层"完全没光"→ 判无烧），后者是 0.36（橙色余晖，符合实拍）。
  // 满铺时 c=1，两式退化一致 —— 这是破碎云的正确极限行为。
  const perLevelTransmittance = Object.fromEntries(LEVEL_KEYS.map((k) => [k, 1])) as Record<LevelKey, number>;

  /**
   * 逐层「有效照明度」—— 直接光束 + 散射分量。
   *
   * 为什么必须有散射分量（这是本引擎最容易被误判的一处物理）：
   *
   * α≈−1.5° 时，日光朝太阳方向要斜穿 450km（下沉到 1.6km 再被曲率抬回），
   * 沿途撞上 850/700/500/600 四层碎云。**直接光束**按 Beer–Lambert
   * 确实衰减到 ~1e−7 —— 这个数是对的，不是 bug。
   *
   * 但天空仍然橙红发亮。原因是此时打亮云层的**不是直射阳光，而是
   * 整个上半球天空的散射光**（多次散射 + 气溶胶前向散射）。Haber et al.
   * (2005) 明确指出黄昏色不能在单次散射或扩散极限下求解，必须计入
   * 有限次多重散射。直接光束接近零 ≠ 云没有被点亮。
   *
   * 散射分量的几何基础是**云隙连通性**：散射光来自广角，
   * 只要存在一条无云通路就能透过来，其概率是 Π(1−cᵢ)。
   * 太阳越低，散射光占比越大（直射光被抽干，天空辉光接管）。
   *
   *   T_eff = T_direct + w_diffuse(α) · Π(1−cᵢ)
   *
   * w_diffuse 在太阳接近地平线时趋近 1（几乎全是散射光），
   * 在高空太阳时趋近 0（直射为主）。
   */
  //
  // 散射／直射配比。
  //
  // 旧实现是纯经验式：太阳越低散射占比越高（0.12 → 0.95）。
  // 现在优先用**实测辐射分量** `direct_radiation / (direct + diffuse)`：
  // 这是地表实测的 DNI/漫射比，比任何 α 的经验函数都直接。
  // 只有数据缺失（旧缓存或模型不提供）时才退回经验式。
  //
  // 注意辐射量是**地面**值，而我们要的是"云层高度的散射占比"。
  // 地面 DNI 在低太阳角时会被地形和前向散射削弱，所以用实测值做
  // 相对校正（比率），再用 α 做基线 —— 两者相乘而不是直接替换。
  const measuredDiffuseRatio = (() => {
    const sum = directRadiationW + diffuseRadiationW;
    if (!(sum > 5)) return null;
    return clamp(diffuseRadiationW / sum, 0, 1);
  })();

  const diffuseWeight = (alphaDeg: number): number => {
    // 经验基线：α ≥ 8° 以直射为主（0.12）；α ≤ −4° 几乎全是散射（0.95）
    const t = clamp((8 - alphaDeg) / 12, 0, 1);
    const baseline = 0.12 + 0.83 * smoothstep(0, 1, t);
    if (measuredDiffuseRatio == null) return baseline;
    // 实测漫射占比在黄昏通常 0.7~0.95。把它作为上限，与基线取较大者，
    // 这样"实测显示此刻以漫射为主"不会再被经验式压回直射主导。
    return clamp(Math.max(baseline, measuredDiffuseRatio * 0.95), 0.05, 0.97);
  };

  /** 纯直射份额（不含散射项）—— 物理上随太阳下沉单调递减 */
  const directIllumination = (target: LevelKey): number => {
    let tDirect = Math.exp(-precipTau);
    for (const other of LEVEL_KEYS) {
      if (other === target) continue;
      if (perLevelPathKm[other] <= 0) continue;
      if (perLevelCover[other] <= 0.02) continue;
      // perLevelTau 已是「含云隙」的等效光学厚度（见 cloudLayerTau），
      // 这里只做 Beer–Lambert 累乘。**绝不能再乘 1−c+c·e^(−τ)**。
      tDirect *= Math.exp(-perLevelTau[other]);
    }
    // 目标层自身消光（审查 P0-2）：光必须先穿进云层才能照亮它。
    // 取**中点照明** exp(−τ_self/2) —— 等效于受光面位于云层中部：
    // 向阳缘最亮、背阳缘最暗，积分平均落在 e^(−τ/2)。
    // 自身 τ 已被 selfScale 限在 2 倍层厚（见上），不会随掠射发散；
    // 这样 `opticalDepth` 与最终透过率口径一致，厚云对自身光路的衰减
    // 随太阳角与实际穿越长度变化，不再"算了 τ 又跳过"。
    if (perLevelTau[target] > 0) tDirect *= Math.exp(-0.5 * perLevelTau[target]);
    return clamp(tDirect, 0, 1);
  };

  const effectiveIllumination = (target: LevelKey): number => {
    let tDirect = Math.exp(-precipTau);
    let skyOpening = 1;
    // 漫射天窗必须按**每层自己的透过率**累乘，而不是按覆盖率。
    //
    // 上一版对其它层用 `skyOpening *= 1 − c`：这等于假设「凡是有云的地方
    // 一律不透光」。对厚低云大致成立，对**卷云完全错** ——
    // 300hPa 满铺卷云的 τ_full 只有 0.87（冰晶 r_eff 30µm），
    // 直射都还有 42% 能穿过去，却被当成 10% 的天窗。
    // 实测后果：任何构型只要加一层卷云，总分必然掉档。
    //
    // 正确形式：云隙（1−c）全额透光，云块那部分按**垂直**光学厚度的
    // 中点衰减 —— 漫射来自整个半球、平均入射角接近天顶。
    // 不使用掠射的 `perLevelTau`：那是沿 80km 水平斜程的 τ，
    // 用它会把云块压成全黑，同样错。
    //
    // **但必须带上 phaseFactor 与 cotFactor**（第七轮 P1-06）。
    // 上一版这里直接用 `levelFullOpticalDepth(k)`，而直射通道用的是
    // `cloudBetaPerKm × phaseFactor × cotFactor` —— 同一层两套消光。
    // 后果：同一个 300hPa 卷云层，直射有效 τ=0.230（冰相 0.379 × COT 0.70），
    // 漫射却按 0.865 的静态 τ 算 —— 冰云在漫射通道被当成水云。
    // 「冰云是画布、水云是灰幕」这条核心卖点只在直射通道成立；
    // 而太阳高度 −3°~0°、漫射权重 0.7~0.95 的时段恰恰是漫射主导。
    const verticalTauOf = (k: LevelKey): number => {
      const c = clamp(perLevelCover[k], 0, 1);
      if (c <= 0) return 0;
      const phase = cloudPhaseTauFactor(rings[0]?.tempC?.[k], rings[0]?.rh?.[k], LEVEL_MICROPHYSICS[k]?.reffUm ?? 10);
      return levelFullOpticalDepth(k) * c * phase * cotFactor;
    };
    const diffusiveTransmission = (k: LevelKey): number => {
      const c = clamp(perLevelCover[k], 0, 1);
      if (c <= 0) return 1;
      return (1 - c) + c * Math.exp(-0.5 * verticalTauOf(k));
    };

    for (const other of LEVEL_KEYS) {
      if (other === target) continue;
      // 光路几何上没穿过这一层 → 不构成遮挡
      if (perLevelPathKm[other] <= 0) continue;
      const c = perLevelCover[other];
      if (c <= 0.02) continue;
      // 直射：已含云隙的等效 τ，直接累乘
      tDirect *= Math.exp(-perLevelTau[other]);
      // 散射：与直射是两个独立的物理通道，不能共用同一个因子
      skyOpening *= diffusiveTransmission(other);
    }
    // 目标层自身：直射通道取中点照明（同 directIllumination）。
    if (perLevelTau[target] > 0) tDirect *= Math.exp(-0.5 * perLevelTau[target]);

    // **散射通道也必须计入本层云幕的封堵**（第四轮 P0，NEW-01）。
    //
    // 上一版这里显式跳过本层，理由写的是「目标层自身就是它要打亮的画布，
    // 不是遮挡物」。对**破碎云**这基本成立（云隙就是天窗），
    // 但对**满铺**完全错 —— 那层云同时是画布也是遮挡物，skyOpening 保持
    // 1.0 等于宣布「头顶 100% 密云时天窗全开」。
    //
    // 实测（scratch/r4-probe.ts）：600hPa 单层 100% 满铺、绵延 450km，
    // 自身直射 τ 已到 20（tDirect≈0.004），有效照明度却仍有 **0.857** ——
    // 那 0.85 的散射权重把被挡掉的光原样补了回来。
    // 审查文档算得 0.949（相态因子取值不同），机制完全一致。
    //
    // **封堵必须只在「看不见天空」时发生**：
    // 破碎云（c≈0.45）时仍有 55% 的天穹敞开，漫射主场是那片天空而不是
    // 这层云；把它也乘掉会把「45% 黄金层 + 卷云」这类教科书构型打死
    // （实测 V 0.93→0.79，制造的新错比修的旧错更严重）。
    // 所以用 smoothstep 让封堵从 c=0.70 起才逐渐生效 ——
    // 这正是「云隙全部闭合」的物理分界。
    const cSelf = clamp(perLevelCover[target], 0, 1);
    if (cSelf > 0.02) {
      const gapClosed = smoothstep(0.7, 1.0, cSelf);
      // 与其它层同源：带 phase / cot 的垂直 τ（第七轮 P1-06）
      const tauVert = verticalTauOf(target);
      skyOpening *= 1 - gapClosed * (1 - Math.exp(-tauVert));
    }
    const w = diffuseWeight(sunAltitudeDeg);
    return clamp(tDirect + w * skyOpening * (1 - tDirect), 0, 1);
  };

  for (const k of LEVEL_KEYS) {
    perLevelTransmittance[k] = effectiveIllumination(k);
  }
  // 山体切断的是整条入射光路，不能只把汇总字段归零而留下非零的逐层值。
  // evaluateLayer 消费的正是逐层字段；这里统一归零可保证主评分与诊断一致。
  if (blockedAtKm !== null) {
    for (const k of LEVEL_KEYS) perLevelTransmittance[k] = 0;
  }

  // ── 4. 采样站：按实际 [0,d] 区间累计，与主积分共用层带和非线性云 τ ──
  const stations: RayStation[] = [];
  for (const ring of rings) {
    const d = ring.ringKm;
    const terrainStopped = blockedAtKm !== null && d >= blockedAtKm - 1e-6;
    const groundStopped = Number.isFinite(groundHit) && d >= groundHit - 1e-6;
    if (d > maxReach + 1e-6 || terrainStopped || groundStopped) {
      const status = terrainStopped || (blockedAtKm !== null && d > blockedAtKm)
        ? 'terrain-blocked'
        : groundStopped || d > groundHit
          ? 'ground-shadow'
          : 'out-of-range';
      stations.push({
        ringKm: d,
        rayHeightM: rayAt(d),
        terrainM: terrainAt(d),
        surfaceM: terrainAt(d) - curvatureDropM(d),
        terrainBlocked: status === 'terrain-blocked',
        status,
        cloudAtRay: 0,
        precipitation: ring.sample?.precipitation ?? 0,
        cumulativeTau: 99,
        transmittance: 0,
      });
      continue;
    }

    let cloudHere = 0;
    for (let idx = 0; idx < LEVEL_KEYS.length; idx++) {
      const k = LEVEL_KEYS[idx];
      const band = bandOf(idx);
      if (rayAt(d) >= band.lo && rayAt(d) <= band.hi) cloudHere = Math.max(cloudHere, ring.cover[k]);
    }

    const precipToHere = precipitationOpticalDepth(rings, 0, d, precipTh);
    let tauToHere = precipToHere;
    let tToHere = Math.exp(-precipToHere);
    for (let idx = 0; idx < LEVEL_KEYS.length; idx++) {
      const k = LEVEL_KEYS[idx];
      const band = bandOf(idx);
      if (band.hi <= band.lo) continue;
      const { lengthKm, intervals } = pathLengthInBand(targetHeightM, sunAltitudeDeg, band.lo, band.hi, d);
      if (lengthKm <= 0 || !intervals.length) continue;
      let coverAcc = 0;
      let horizKm = 0;
      for (const iv of intervals) {
        const width = iv.toKm - iv.fromKm;
        coverAcc += coverAtObserverDistance(rings, k, (iv.fromKm + iv.toKm) / 2) * width;
        horizKm += width;
      }
      const coverEff = clamp(coverAcc / Math.max(horizKm, 1e-6), 0, 1);
      if (coverEff <= 0.02) continue;
      const isSelfBand = band.lo <= targetHeightM && targetHeightM <= band.hi;
      if (isSelfBand && !includeSelf) continue;
      const thicknessKm = (band.hi - band.lo) / 1000;
      const phaseFactor = cloudPhaseTauFactor(rings[0]?.tempC?.[k], rings[0]?.rh?.[k], LEVEL_MICROPHYSICS[k]?.reffUm ?? 10);
      const betaBlock = cloudBetaPerKm(k, thicknessKm) * phaseFactor * cotFactor;
      const pathKm = isSelfBand
        ? Math.min(thicknessKm * 2, Math.max(lengthKm, thicknessKm))
        : lengthKm;
      const tauBlock = cloudLayerTau(coverEff, pathKm, betaBlock, CLOUD_ELEMENT_BY_ROLE_KM[ROLE_OF(k)]);
      const effectiveTauBlock = isSelfBand ? 0.5 * tauBlock : tauBlock;
      tauToHere += effectiveTauBlock;
      tToHere *= Math.exp(-effectiveTauBlock);
    }
    stations.push({
      ringKm: d,
      rayHeightM: rayAt(d),
      terrainM: terrainAt(d),
      surfaceM: terrainAt(d) - curvatureDropM(d),
      terrainBlocked: false,
      status: 'ok',
      cloudAtRay: clamp(cloudHere, 0, 1),
      precipitation: ring.sample?.precipitation ?? 0,
      cumulativeTau: tauToHere,
      transmittance: clamp(tToHere, 0, 1),
    });
  }

  // **`transmittance` 的口径（上一版严重错误）**
  //
  // 旧值 exp(−totalTau) 里的 totalTau 是各层 τ_full 之和（未乘覆盖率、含掠射 X 上限），
  // 任何云量 >2% 的天气下都恒定在 25 左右 → T ≈ 2e−11。把它当"太阳光还剩多少"显示在
  // 页面上，会出现"太阳还挂在 +10° 高空、阳光透过率 2×10⁻¹¹"这种荒谬结果，
  // 并直接导致剖面图永远判定为"已入地影"，连光路和太阳都不画。
  //
  // 有意义的标量是**参考层（黄金层）的有效照明度** —— 它按破碎云形式逐层累乘，
  // 且已包含黄昏散射分量，正是主评分里同一份数值。
  // 参考层可由调用方指定（剖面图切层时必须与图上的目标层一致）
  const refLevel: LevelKey = options.refLevel ?? '600';
  const transmittance = blockedAtKm !== null ? 0 : perLevelTransmittance[refLevel];

  return {
    stations,
    transmittance,
    directTransmittance: blockedAtKm !== null ? 0 : directIllumination(refLevel),
    blockedAtKm,
    groundHitKm: groundHit,
    // totalTau 已含降水 τ（见 `totalTau` 的定义），不能再加一次 ——
    // 上一版 `totalTau + precipTau` 让诊断值里的降水项被计了两次。
    opticalDepth: totalTau,
    skyWindowClosed: blockedAtKm !== null || groundHit < 40,
    effectiveRangeKm: maxReach,
    perLevelTransmittance,
    perLevelPathKm,
  };
}

/** 在观测者距离 d 处按采样环线性插值降水 */
function precipAtDistance(rings: ProfileRing[], d: number): number {
  if (!rings.length) return 0;
  if (d <= rings[0].ringKm) return rings[0].sample?.precipitation ?? 0;
  const last = rings[rings.length - 1];
  if (d >= last.ringKm) return last.sample?.precipitation ?? 0;
  for (let i = 0; i < rings.length - 1; i++) {
    const a = rings[i];
    const b = rings[i + 1];
    if (d >= a.ringKm && d <= b.ringKm) {
      const t = (d - a.ringKm) / Math.max(b.ringKm - a.ringKm, 1e-6);
      return lerp(a.sample?.precipitation ?? 0, b.sample?.precipitation ?? 0, t);
    }
  }
  return 0;
}

/** 按实际区间做降水梯形积分；不足 10km 的首段和尾段也计入。 */
export function precipitationOpticalDepth(
  rings: ProfileRing[],
  fromKm: number,
  toKm: number,
  threshold = 0.5,
): number {
  if (!(toKm > fromKm) || !rings.length) return 0;
  const stepKm = 10;
  let tau = 0;
  for (let from = fromKm; from < toKm; from += stepKm) {
    const to = Math.min(from + stepKm, toKm);
    const avg = (precipAtDistance(rings, from) + precipAtDistance(rings, to)) / 2;
    if (avg > threshold) {
      tau += ((1.1 + Math.min(avg, 8) * 0.75) * 0.12 * (to - from)) / stepKm;
    }
  }
  return tau;
}

// ═══════════════════════════════════════════════════════════════════════════
// Step 4 — CAMS 气溶胶光谱消光（委托 spectral.ts）
// ═══════════════════════════════════════════════════════════════════════════

export interface SpectralInput {
  aod: number;
  pm25: number;
  dust: number;
  humidity: number;
  visibilityKm: number;
  /** 气溶胶数据是否真实可用；缺省 true（直接调用视为有数据） */
  aerosolAvailable?: boolean;
  /** 整层可降水总量 kg/m²（可选，驱动吸湿增长的强度） */
  totalColumnWaterVapour?: number;
  /** 臭氧总柱量 (DU)；缺省标准 300 */
  ozoneColumnDu?: number;
  /** 该臭氧值是否为实测 */
  ozoneMeasured?: boolean;
  /**
   * PM2.5 / dust 是否为本模型**真实观测**（第七轮 P1-05）。
   * 缺测时不允许进入 crystal 判定 —— 见 `evaluateSpectral` 的注释。
   */
  particulateMeasured?: boolean;
}

export function calculateSpectralExtinction(input: SpectralInput): SpectralReport {
  const vis =
    Number.isFinite(input.visibilityKm) && input.visibilityKm > 0
      ? input.visibilityKm
      : visibilityFromAod(input.aod, input.humidity);
  return evaluateSpectral(
    input.aod,
    input.pm25,
    input.dust,
    input.humidity,
    vis,
    input.aerosolAvailable ?? true,
    input.totalColumnWaterVapour,
    input.ozoneColumnDu ?? 300,
    input.ozoneMeasured ?? false,
    input.particulateMeasured ?? true,
  );
}

/**
 * 近场加权采样气溶胶时序。
 *
 * `aerosolAvailable` 用来区分「真实取到 AOD=0.05」与「接口失败、数组为空」。
 * 上一版把两者都当 0 处理，导致空气质量的请求一失败，AOD 就被钳到下限
 * 0.01、命中「水晶天」分支，鲜艳度虚高 155% —— 数据越缺、预报越乐观。
 */
export function sampleAerosol(
  bundle: ForecastBundle,
  model: ModelId,
  timeMs: number,
): {
  aod: number;
  pm25: number;
  dust: number;
  pm10: number;
  humidity: number;
  aerosolAvailable: boolean;
  /** PM2.5 与 dust 是否都为本模型真实观测（第七轮 P1-05） */
  particulateMeasured: boolean;
  pm25Measured: boolean;
  /** 相对湿度是否为真实观测（第七轮 P2-05） */
  humidityMeasured: boolean;
} {
  const near = bundle.models[model].aerosol.filter((r) => r.ringKm <= 30);
  const list = near.length ? near : bundle.models[model].aerosol;

  const sampleField = (
    samples: AerosolSample[],
    getVal: (s: AerosolSample) => number,
    getValid: (s: AerosolSample) => boolean,
  ): { value: number; valid: boolean } => {
    const times: number[] = [];
    const vals: number[] = [];
    for (const s of samples) {
      const v = getVal(s);
      if (getValid(s) && Number.isFinite(v)) {
        times.push(s.timeMs);
        vals.push(v);
      }
    }
    if (!times.some((t) => Math.abs(t - timeMs) <= 90 * 60000)) {
      return { value: 0, valid: false };
    }
    return { value: samplePiecewise(times, vals, timeMs), valid: true };
  };

  const validAcc = { aod: 0, pm25: 0, dust: 0, pm10: 0, humidity: 0 };
  const validW = { aod: 0, pm25: 0, dust: 0, pm10: 0, humidity: 0 };
  let wTotal = 0;
  let sampled = 0;

  for (const r of list) {
    if (!r.samples.length) continue;
    const w = r.ringKm === 0 ? 0.66 : 0.34;
    const fAod = sampleField(r.samples, (s) => s.aod, (s) => s.aodValid !== false);
    if (fAod.valid) {
      validAcc.aod += fAod.value * w;
      validW.aod += w;
    }
    const fPm25 = sampleField(r.samples, (s) => s.pm25, (s) => s.pmValid ?? true);
    if (fPm25.valid) {
      validAcc.pm25 += fPm25.value * w;
      validW.pm25 += w;
    }
    const fPm10 = sampleField(r.samples, (s) => s.pm10, (s) => s.pmValid ?? true);
    if (fPm10.valid) {
      validAcc.pm10 += fPm10.value * w;
      validW.pm10 += w;
    }
    const fDust = sampleField(r.samples, (s) => s.dust, (s) => s.dustValid ?? true);
    if (fDust.valid) {
      validAcc.dust += fDust.value * w;
      validW.dust += w;
    }
    const fRh = sampleField(r.samples, (s) => s.humidity, (s) => s.humidityValid ?? true);
    if (fRh.valid) {
      validAcc.humidity += fRh.value * w;
      validW.humidity += w;
    }

    wTotal += w;
    sampled++;
  }

  const halfWeight = wTotal * 0.5;
  const aerosolAvailable = sampled > 0 && wTotal > 0 && validW.aod >= halfWeight;
  const particulateMeasured = sampled > 0 && wTotal > 0 && validW.pm25 >= halfWeight && validW.dust >= halfWeight;
  const humidityMeasured = sampled > 0 && wTotal > 0 && validW.humidity >= halfWeight;

  return {
    aod: validW.aod > 0 ? validAcc.aod / validW.aod : CLIMATOLOGICAL_AOD,
    pm25: validW.pm25 > 0 ? validAcc.pm25 / validW.pm25 : 20,
    dust: validW.dust > 0 ? validAcc.dust / validW.dust : 10,
    pm10: validW.pm10 > 0 ? validAcc.pm10 / validW.pm10 : 30,
    humidity: validW.humidity > 0 ? validAcc.humidity / validW.humidity : 55,
    aerosolAvailable,
    particulateMeasured,
    pm25Measured: sampled > 0 && validW.pm25 >= halfWeight,
    humidityMeasured,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// Step 5 — 综合量化输出
// ═══════════════════════════════════════════════════════════════════════════

export interface EngineInput {
  point: GeoPoint;
  mode: SunMode;
  /** 机位高度 AGL (m) —— 离地高度，无人机/楼顶/高山都填这个 */
  observerHeightM: number;
  bundle: ForecastBundle;
  primaryModel: ModelId;
  timezoneOffsetSeconds: number;
  timezone: string;
  locationLabel: string;
  eventMs: number;
  daily: { sunriseMs: number | null; sunsetMs: number | null };
  /** 该日是否真的有日出/日落（极夜/极昼时为 false） */
  eventExists?: boolean;
  /**
   * 臭氧总柱量 (DU)，来自 NASA POWER 等实测源。
   * 缺省时用标准 300 DU —— 但它会显著影响蓝调时刻的色相（±30% 柱量 → hue 差 6°）。
   */
  ozoneColumnDu?: number;
  compareModels?: ModelId[];
  /** 定标灵敏度/验证专用；生产缺省为 1.32，不用于逐场景调分 */
  vividnessScale?: number;
}

/** 单次评估的中间量（时序与静态诊断共用） */
interface LayerEval {
  key: LevelKey;
  label: string;
  role: Role;
  cover: number;
  heightM: number;
  quality: number;
  lit: number;
  transmittance: number;
  visible: number;
  /** 最优受光环的综合层得分（= quality * lit * visible * transmittance * proximity） */
  score: number;
  /** 最优受光环的近远权重 */
  proximity: number;
  contribution: number;
  terrainBlocked: boolean;
  opticalDepth: number;
  groundHitKm: number;
  /** 该层贡献最大的采样环 */
  bestRingKm: number;
  /** 光路在该层厚度带内的穿越长度 (km) —— 斜程放大诊断 */
  pathKm: number;
  /** 逐环独立评分（审查 P0-1：每环有自己的光路与受光透过率） */
  ringScores: Array<{ ringKm: number; score: number; transmittance: number; terrainBlocked: boolean }>;
}

interface Snapshot {
  timeMs: number;
  layers: LayerEval[];
  sum: number;
  spectral: SpectralReport;
  hue: number;
  chroma: number;
  redBlue: number;
  /** 三通道总量是否足以测量比值（false = 深暮光 underflow） */
  beamMeasurable: boolean;
  /** 光束相对穿透深度 0~1（1 = 垂直光束，0 = 贴地平线掠射） */
  beamDepth: number;
  /** Path 2 造成的有界相对观测对比度；不重复惩罚深暮光的绝对亮度 */
  observedContrast: number;
  radiativeGeometry: RadiativeGeometry;
  spectrum: SpectrumSample;
  profile: VerticalProfile;
  aer: { aod: number; pm25: number; dust: number; pm10: number; humidity: number; aerosolAvailable: boolean };
  /** 该帧自己的否决条件（上一版是全局冻结在 eventMs，见 frameGuardsOf 注释） */
  guards: FrameGuards;
  /**
   * 该帧自己的云墙状态（审查 P1：云墙不是时间无关量，
   * 不能再冻结在 eventMs 乘进整条时间线）。
   */
  wall: { factor: number; closed: boolean; bestIllum: number };
  /** 该帧主导活跃层（无活跃层时回退 '600'） */
  representativeLevel: LevelKey;
  /** 该帧活跃层光路被地形切断的距离（null = 未切断；>=280km 不视为否决） */
  terrainBlockedKm: number | null;
  /** 触发地形否决的对应气压层 */
  terrainBlockedLevel: LevelKey;
  /** 连续平滑地形惩罚因子（[250, 300]km 平滑过渡至 0.22） */
  terrainFactor: number;
}

function gradeOf(v: number): { key: GradeKey; label: string; en: string } {
  for (const g of GRADES) if (v < g.max) return { key: g.key, label: g.label, en: g.en };
  const last = GRADES[GRADES.length - 1];
  return { key: last.key, label: last.label, en: last.en };
}

/**
 * 鲜艳度 → 百分制。
 * 标定：0.6（大烧门槛）≈67、1.0（大烧上限）≈84、1.5（世纪大烧）≈94，
 * 与 SunsetBot 分级口径一致。
 */
function scoreOf(v: number): number {
  return clamp(100 * (1 - Math.exp(-v * 1.85)), 0, 100);
}

/** 鲜艳度软压缩：1.8 以下线性，以上逐渐饱和，硬上限 2.75 */
function compressVividness(x: number): number {
  if (x <= 1.8) return Math.max(0, x);
  return Math.min(2.75, 1.8 + (x - 1.8) * 0.5);
}

/**
 * 单时刻评估 —— 引擎的原子操作。
 * 时序循环、静态诊断、多模型对比全部复用这一个函数，
 * 保证「图上和图上的数字」永远同源。
 */
/**
 * 单层光路评分 —— 逐环评估「光从远端穿到该环时，该环这层云有多好」。
 *
 * 为什么必须逐环：
 *   只算头顶（d=0）的光路时，日落低角度会让光线在近处贴着云层掠过，
 *   于是误判「头顶云被自己遮住」→ 全天无烧。但真实情况是光线在 450km
 *   外仍高高在上，只在最后几十公里才降到云层高度 —— **远处的同一层云是亮的**。
 *   这是「本地无云、天边大烧」「该带长焦」的物理来源。
 *
 *   T_to_ring(r) = exp(−(τ_total − τ(r)))，即光从最远受光点穿到 r 的剩余份额。
 */
/**
 * 近远权重：越近可见的云幕，对本地观感的贡献越大。
 * 但**不能**让最远环靠"τω 差值必然为 1"白拿分 —— 见 evaluateLayer。
 */
const RING_PROXIMITY: readonly number[] = [1.0, 0.94, 0.8, 0.63, 0.46, 0.34];

/**
 * 单层光路评分 —— 逐环评估「该环这层云此刻被点亮得如何」。
 *
 * 与上一版的本质区别：
 *
 *  · 每个环都以自己的云高、地形和向阳侧云层重定基光路，
 *    再读取该环的 `ray.perLevelTransmittance`，不使用最远环透过率必然为 1 的伪量。
 *
 *  · 可见性用双地平线判据。4.2km 的云在地平线 231km 之外就看不见了，
 *    不会因为采样环铺到 450km 就凭空变可见。
 *
 *  · 因此「最远环必胜」的病态行为消失：均匀云场下最近环胜出，
 *    只有真正"近处云少、远处云多"的构型才会把最优环推向远处。
 */
function evaluateLayer(
  profile: VerticalProfile,
  levelKey: LevelKey,
  role: Role,
  sunAltitudeDeg: number,
  terrainM: number[],
  cloudSea: { active: boolean; lowCover: number },
  rayCache?: Map<string, RayMarchResult>,
  /** 550nm AOD —— 用于「气溶胶抬升有效地面」修正 */
  aod = 0,
  /** 辐射反演的整层 COT 乘子（1 = 不修正），见 cotCalibrationFactor */
  cotFactor = 1,
): {
  best: {
    ringKm: number;
    score: number;
    quality: number;
    proximity: number;
    heightM: number;
    transmittance: number;
    cloudAtRing: number;
    lit: number;
    visible: number;
  };
  terrainBlocked: boolean;
  opticalDepth: number;
  groundHitKm: number;
  pathKm: number;
  /** 每一环自己的评分与受光透过率（供环报告与主评分同源，审查 P1） */
  ringScores: Array<{ ringKm: number; score: number; transmittance: number; terrainBlocked: boolean }>;
} {
  if (!profile.rings.length) {
    // 上游完全无数据时返回有限零贡献，不能在 rayForRing(0) 解引用首环。
    return {
      best: {
        ringKm: 0,
        score: 0,
        quality: 0,
        proximity: RING_PROXIMITY[0] ?? 1,
        heightM: LEVEL_BY_KEY[levelKey].nominalM,
        transmittance: 0,
        cloudAtRing: 0,
        lit: 0,
        visible: 0,
      },
      terrainBlocked: false,
      opticalDepth: 0,
      groundHitKm: Infinity,
      pathKm: 0,
      ringScores: [],
    };
  }

  // ── 逐环独立光路（审查 P0-1，2026-11 结构修正）──
  //
  // 上一版对所有环共用一条「从观测者头顶目标层出发」的光路，
  // 于是 450km 处的云块与本地云块获得相同的受光透过率 ——
  // 「本地无云、远边云被点亮」和「远端厚云墙」无法被区分。
  //
  // 现在每个环都有自己的一条光路：
  //   · 起点 = 该环云块自身的位置与高度（该环的位势高度，不是本地值）
  //   · 距离与地形沿太阳方向**重定基**（该环为 0km，更远的环才是上游）
  //   · 沿途消光只计入位于它**向阳侧**的云（环序 ≥ 该环）——
  //     光从太阳射来，先穿过的才是它的遮挡物
  //
  // 这样「近处云少、远处云多」时远端云块拿到的是它自己的高透过率，
  // 「远端云墙」也只挡它背后的光，不会误杀近处云块。
  const rayForRing = (ringIdx: number): RayMarchResult => {
    const ring = profile.rings[ringIdx];
    const ringAlphaEff = localSunAltEffDeg(sunAltitudeDeg, ring.ringKm);
    // 缓存键必须带上 cotFactor、环与球面修正后的局地太阳高度角
    const cacheKey = `${levelKey}|${ring.ringKm}|${ringAlphaEff.toFixed(3)}|${cotFactor.toFixed(3)}`;
    let ray = rayCache?.get(cacheKey);
    if (!ray) {
      const rebasedRings = profile.rings.slice(ringIdx).map((r) => ({
        ...r,
        ringKm: r.ringKm - ring.ringKm,
      }));
      const rebasedTerrain = terrainM.slice(ringIdx);
      ray = rayMarchingTransmittance(ring.heightM[levelKey], ringAlphaEff, rebasedRings, rebasedTerrain, {
        cotFactor,
        refLevel: levelKey,
      });
      rayCache?.set(cacheKey, ray);
    }
    return ray;
  };

  // 本地（0km）光路仍用于整层诊断（光学厚度、地形切断、触地距离）
  const localRay = rayForRing(0);
  const tauTotal = Number.isFinite(localRay.opticalDepth) ? localRay.opticalDepth : 1e6;

  let best = {
    ringKm: 0,
    score: 0,
    quality: 0,
    proximity: RING_PROXIMITY[0] ?? 1,
    heightM: profile.rings[0].heightM[levelKey],
    transmittance: 0,
    cloudAtRing: 0,
    lit: 0,
    visible: 0,
  };
  let ring0Quality = 0;
  const ringScores: Array<{ ringKm: number; score: number; transmittance: number; terrainBlocked: boolean }> = [];

  for (let i = 0; i < profile.rings.length; i++) {
    const ring = profile.rings[i];

    // 视线是否被地平线切断（双地平线判据）
    const geometricVisible = ring.visible[levelKey];
    // 不可见就只是不可见 —— **绝不能**因为"观测者比云高"就强制置 1。
    //
    // 上一版有 `else if (observerHeightM > ring.heightM[levelKey]) visibleFactor = 1`
    // （注释写着"站在云层之上，必见"），等价于假设地球是平的：
    // 2000m 观测者看 450km 外 1500m 的云，双地平线视距上限只有 322km，
    // 中间隆起的地球弧面高 3.4km，实际根本看不见。而
    // `isVisibleFromObserver` 已经把观测者高度算进视距了，那个分支纯属多余。
    //
    // 唯一允许覆盖的例外是 cloudSea（见下）：真云海是被观测者"俯视"的实体，
    // 由引擎单独判定 AGL 与低云量，不是凭高度差猜出来的。
    let visibleFactor = geometricVisible ? 1 : 0.05;

    let cover = clamp(ring.cover[levelKey], 0, 1);
    let w: number = RING_PROXIMITY[i] ?? 0.3;

    if (cloudSea.active && (levelKey === '925' || levelKey === '850')) {
      w = Math.max(w, 0.55);
      cover = Math.max(cover, 0.35);
      visibleFactor = 1;
    }

    // 格点噪声校验：用该环自己的 low/mid/high 汇总值校验等压面云量。
    // 两者不符说明模式在这一格点自相矛盾（云缘插值 / 平均窗口不同），
    // 直接信任等压面值会产生虚假云幕。
    const summaryField = role === 'low' ? 'cloudLow' : role === 'high' ? 'cloudHigh' : 'cloudMid';
    const summaryValid = ring.sample?.scalarValid?.[summaryField] ?? true;
    const layerSummary = role === 'low'
      ? (ring.sample?.cloudLow ?? 0) / 100
      : role === 'high'
        ? (ring.sample?.cloudHigh ?? 0) / 100
        : (ring.sample?.cloudMid ?? 0) / 100;
    const crossFactor = summaryValid ? crossCheckLayerCloud(cover, layerSummary) : 1;

    // 该环自己的光路（审查 P0-1 的核心）。即使该环这层没有云
    // （quality=0）也要算 —— 环报告需要「若这里有云，它能被点亮多少」
    // 的真实透过率与地形切断状态，不能拿 0 充数。
    const ray = rayForRing(i);
    const transmittance = ray.perLevelTransmittance[levelKey];
    const blocked = ray.blockedAtKm !== null;

    const quality = cloudScreenQuality(cover, role, levelKey, ring.rh?.[levelKey]) * crossFactor;
    if (i === 0) ring0Quality = quality;
    if (quality <= 0) {
      ringScores.push({ ringKm: ring.ringKm, score: 0, transmittance, terrainBlocked: blocked });
      continue;
    }

    // 受光系数用**该环自己的云高**与**球面修正后的局地太阳高度角**：
    // 远端环的位势高度、地面高程（AGL）与太阳地心角均不同于本地。
    const groundMslM = terrainM.length ? Math.max(terrainM[i] ?? terrainM[0] ?? 0, 0) : 0;
    const cloudAglM = Math.max(ring.heightM[levelKey] - groundMslM, 0);
    const ringAlphaGeo = localSunAltGeoDeg(sunAltitudeDeg, ring.ringKm);
    let lit =
      cloudLitFactor(ring.heightM[levelKey], ringAlphaGeo, role) *
      aerosolImmersionFactor(cloudAglM, aod, profile.local.visibilityM);
    if (cloudSea.active && (levelKey === '925' || levelKey === '850')) {
      lit = Math.max(lit, 0.5 * cloudSea.lowCover);
    }

    const score = quality * lit * visibleFactor * transmittance * w;
    ringScores.push({ ringKm: ring.ringKm, score, transmittance, terrainBlocked: blocked });

    if (score > best.score) {
      best = {
        ringKm: ring.ringKm,
        score,
        quality,
        proximity: w,
        heightM: ring.heightM[levelKey],
        transmittance,
        cloudAtRing: cover,
        lit,
        visible: visibleFactor,
      };
    }
  }

  if (best.score === 0) {
    best.quality = ring0Quality;
  }

  return {
    best,
    terrainBlocked: localRay.blockedAtKm !== null,
    opticalDepth: Math.min(tauTotal, 60),
    groundHitKm: localRay.groundHitKm,
    pathKm: localRay.perLevelPathKm[levelKey] ?? 0,
    ringScores,
  };
}

/**
 * 单时刻评估 —— 引擎的原子操作。
 * 时序循环、静态诊断、多模型对比全部复用这一个函数，
 * 保证「图上的数和图上的图」永远同源。
 *
 * @param observerMslM 观测者**海拔**（MSL m），已由调用方把 AGL + 地面高程合成
 */
function evaluateSnapshot(
  bundle: ForecastBundle,
  model: ModelId,
  terrainM: number[],
  timeMs: number,
  sunAltitudeDeg: number,
  observerMslM: number,
  ozoneColumnDu = 300,
  ozoneMeasured = false,
  /** 视线方位（太阳方位角）—— 启用云量的风场启发时间平移修正 */
  sightAzimuthDeg?: number,
  /**
   * 整场 COT 标定乘子（由 `predictSunset` 在日落前太阳较高时刻算一次）。
   * 提供时直接复用，不再逐帧反演 —— 见函数内 COT 段的长注释。
   */
  cotFactorOverride?: number,
): Snapshot {
  const profile = parseVerticalCloudProfile(bundle, model, timeMs, observerMslM, sightAzimuthDeg);
  const aer = sampleAerosol(bundle, model, timeMs);

  // **湿度必须只有一个来源**。上一版把 `aer.humidity`（空气质量接口的
  // relative_humidity_2m，实测该字段长期全为 null，于是退化成硬编码 55）
  // 用于能见度反演，却把 `max(aer.humidity, profile.local.humidity)` 用于浑浊惩罚。
  // 结果界面同时显示「湿度 93%」和「能见度 22km / 通透」—— RH 93% 实际对应约 12km。
  const humidity = aer.humidityMeasured ? Math.max(aer.humidity, profile.local.humidity) : profile.local.humidity;
  const visKm = profile.local.visibilityM > 0 ? profile.local.visibilityM / 1000 : visibilityFromAod(aer.aod, humidity);
  const spectral = calculateSpectralExtinction({
    aod: aer.aod,
    pm25: aer.pm25,
    dust: aer.dust,
    humidity,
    visibilityKm: visKm,
    aerosolAvailable: aer.aerosolAvailable,
    // PM / dust 缺测时不得判水晶天（第七轮 P1-05）
    particulateMeasured: aer.particulateMeasured,
    totalColumnWaterVapour: profile.local.totalColumnWaterVapour ?? undefined,
    ozoneColumnDu,
    ozoneMeasured,
  });

  // 逐帧否决条件要先算 —— 云海反转会改写低云层的 lit/cover。
  spectral.pm25Measured = aer.pm25Measured;

  // 传入 `aer.aod`：能见度缺测时用它反演有效能见度（第七轮 P1-03）。
  const guards = frameGuardsOf(profile, observerMslM, aer.aod);
  const cloudSea = { active: guards.cloudSeaActive, lowCover: guards.cloudSeaLowCover };

  // ── 云光学厚度反演（COT）──
  //
  // 补上「只有云覆盖率、没有云厚薄」这个此前的最大缺口：
  // 覆盖率相同的「薄纱卷云」与「厚重层云」会得到不同的消光。
  //
  // **关键设计：整场标定一次，不是逐帧算**（2026-11 第二次修正）
  //
  // 第一版逐帧反演，真实数据上崩了：太阳 5.1° 时模式给 T_obs=0.128，
  // 而晴空基线算 T_clear=0.163 —— 比值 0.78 被误读成"薄云"，反算 τ=3.7，
  // 而同帧静态表 τ=27（云量很大），差 7 倍。于是 cotFactor 被压到
  // 0.45 下限，把最关键时段的云消光砍掉 55%。
  //
  // 第二版加 15° 硬门槛，结果更糟：整条时间轴（-20~+40min）太阳高度角
  // 最大只有 4.9°，cotFactor 恒为 1.0 —— **功能完全死了**。
  //
  // 现在的做法：反演只回答「这一天头顶的云整体偏厚还是偏薄」，
  // 那是**天气尺度**的量，一个黄昏内基本不变。所以由调用方在日落前
  // 太阳足够高的参考时刻算一次（见 predictSunset 的 calibrateCot），
  // 通过 `cotFactorOverride` 传入整条时间轴复用。
  // 只有调用方没提供时，才尝试用当前帧（并受 15° 门槛约束）。
  const cotFactor = (() => {
    if (cotFactorOverride != null && Number.isFinite(cotFactorOverride)) {
      return clamp(cotFactorOverride, 0.6, 1.9);
    }
    const tauObs = inferCloudOpticalDepthFromRadiation(
      profile.local.shortwaveRadiation,
      profile.local.terrestrialRadiation,
      sunAltitudeDeg,
      aer.aod,
    );
    if (tauObs == null) return 1;
    let tauStatic = 0;
    for (const k of LEVEL_KEYS) {
      if (profile.local.cover[k] > 0.02) {
        tauStatic += levelFullOpticalDepth(k) * profile.local.cover[k];
      }
    }
    return cotCalibrationFactor(tauObs, tauStatic);
  })();

  const rayCache = new Map<string, RayMarchResult>();

  const layers: LayerEval[] = [];
  let sum = 0;

  // ── 层贡献怎么合成「整片天的颜色量」──
  //
  // 上一版是逐层线性求和：`sum = Σ ROLE_WEIGHT[role] × score`。
  // 这会**重复计算天空面积** —— 600hPa 和 500hPa 的同一块天空被算了两次，
  // 于是「45% 黄金层」的分数超过「黄金层 + 满铺卷云」的一半以上，
  // 而实测排名里最优配置（含 7 层）反而不如单层。
  //
  // 物理上正确的合成是**同一视野内的并集**：整个天空被 N 层云覆盖 q_i，
  // 可见的"发光面积"是 1 − Π(1 − q_i)，而不是 Σ q_i。所以按**角色**分组，
  // 组内取并集（同一天空位置的互补），组间再按权重相加。
  const byRole: Record<Role, number[]> = { low: [], mid: [], golden: [], high: [] };

  for (const lk of LEVEL_KEYS) {
    const role = ROLE_OF(lk);
    const meta = LEVEL_BY_KEY[lk];
    const nearCover = profile.local.cover[lk];
    const heightM = profile.local.heightM[lk];

    const ev = evaluateLayer(profile, lk, role, sunAltitudeDeg, terrainM, cloudSea, rayCache, aer.aod, cotFactor);

    // 该层「被点亮且看得见的那部分天空占比」
    const screen = ev.best.score;
    byRole[role].push(clamp(screen, 0, 1));

    const repCover = ev.best.score > 0 ? ev.best.cloudAtRing : nearCover;

    layers.push({
      key: lk,
      label: meta.label,
      role,
      cover: repCover,
      heightM: ev.best.score > 0 ? ev.best.heightM : heightM,
      quality: ev.best.quality,
      lit: ev.best.lit,
      transmittance: ev.best.transmittance,
      visible: ev.best.visible,
      score: screen,
      proximity: ev.best.proximity,
      // contribution 仍按线性给出，用于「逐层可追溯」表格的横向比较，
      // 不参与总分合成（总分走下面的并集）。
      contribution: ROLE_WEIGHT[role] * screen,
      terrainBlocked: ev.terrainBlocked,
      opticalDepth: ev.opticalDepth,
      groundHitKm: ev.groundHitKm,
      bestRingKm: ev.best.ringKm,
      pathKm: ev.pathKm,
      ringScores: ev.ringScores,
    });
  }

  // ── 逐帧云墙与地形否决（审查 P1）──
  //
  // 上一版把云墙与地形遮挡**冻结在 eventMs 那一刻**，再乘进整条时间线 ——
  // 事件时刻的一块低云会惩罚事件前后所有帧，与已修复的"逐帧 guards"自相矛盾。
  // 而且云墙/地形只按**主源**剖面算一次，再套给所有对照模型，违反
  // "切换主源不改变其他模型自身预测"的契约。
  //
  // 现在：每一帧、每一个模型都用自己那份剖面、自己那条黄金层光路求值。
  // 各层的本地（0km）光路已在上面逐层循环里算过并缓存，直接复用，零额外开销。
  const ray0Of = (k: LevelKey): RayMarchResult | undefined =>
    rayCache.get(`${k}|0|${sunAltitudeDeg.toFixed(3)}|${cotFactor.toFixed(3)}`);
  const goldenRay0 = ray0Of('600');

  const contributing = layers.filter((l) => l.contribution > 0);
  const representative = contributing.length
    ? contributing.reduce((a, b) => (b.contribution > a.contribution ? b : a))
    : null;
  const activeLayers = layers.filter((l) => l.cover > 0.05);
  const representativeLevel: LevelKey = representative
    ? representative.key
    : activeLayers.length
      ? activeLayers.reduce((a, b) =>
          b.cover * ROLE_WEIGHT[b.role] > a.cover * ROLE_WEIGHT[a.role] ? b : a,
        ).key
      : '600';

  // 地形否决口径：
  // · 当 600hPa 主黄金层有云（cover > 0.05）且其太阳光路被远山切断时，触发地形否决；
  // · 当 600hPa 无云（如纯高空 300hPa 卷云）时，仅在所有活跃层全部被地形切断时才触发，不误杀高云；
  // · 无活跃云层时回退 600hPa 判定。
  const goldenActive = activeLayers.some((l) => l.key === '600');
  const { rawTerrainBlockedKm, terrainBlockedLevel } = ((): {
    rawTerrainBlockedKm: number | null;
    terrainBlockedLevel: LevelKey;
  } => {
    if (activeLayers.length > 0) {
      if (goldenActive && goldenRay0?.blockedAtKm !== null) {
        return { rawTerrainBlockedKm: goldenRay0?.blockedAtKm ?? null, terrainBlockedLevel: '600' };
      }
      const allBlocked = activeLayers.every((l) => ray0Of(l.key)?.blockedAtKm !== null);
      if (!allBlocked) return { rawTerrainBlockedKm: null, terrainBlockedLevel: representativeLevel };
      return {
        rawTerrainBlockedKm: ray0Of(representativeLevel)?.blockedAtKm ?? null,
        terrainBlockedLevel: representativeLevel,
      };
    }
    return { rawTerrainBlockedKm: goldenRay0?.blockedAtKm ?? null, terrainBlockedLevel: '600' };
  })();
  const terrainBlockedKm =
    rawTerrainBlockedKm !== null && rawTerrainBlockedKm < 280
      ? rawTerrainBlockedKm
      : null;
  const terrainFactor =
    rawTerrainBlockedKm !== null
      ? lerp(1, 0.22, 1 - smoothstep(250, 300, rawTerrainBlockedKm))
      : 1;

  const wall = (() => {
    if (!goldenRay0) return { factor: 1, closed: false, bestIllum: 1 };
    // 判据只统计**真正的拦截体**：各层用自己的本地光路（几何各自正确），
    // 取黄金层与高层的有效照明度。同一层云不会挡住照到它自己的光。
    const golden = Math.max(
      goldenRay0.perLevelTransmittance['600'],
      ray0Of('500')?.perLevelTransmittance['500'] ?? 1,
    );
    const high = Math.max(
      ray0Of('400')?.perLevelTransmittance['400'] ?? 1,
      ray0Of('300')?.perLevelTransmittance['300'] ?? 1,
    );
    const closed =
      terrainBlockedKm === null &&
      golden < 0.55 &&
      high < 0.55 &&
      // 真正的"封死"还需要物理上确实有厚云+降水在挡路，
      // 不能仅凭照明度偏低（那可能只是太阳位置低）
      (profile.local.precipitation > 0.5 ||
        Math.max(profile.local.cover['700'], profile.local.cover['850'], profile.local.cover['925']) > 0.75);
    const best = Math.max(golden, high);
    return { factor: closed ? clamp(0.12 + best * 0.9, 0.12, 0.62) : 1, closed, bestIllum: best };
  })();

  let unionArea = 0;
  for (const role of ['golden', 'high', 'mid', 'low'] as Role[]) {
    const screens = byRole[role];
    if (!screens.length) continue;

    // 该角色内各层的层高（用于算垂直间距）
    const roleLayers = layers.filter((l) => l.role === role);
    if (roleLayers.length <= 1) {
      // 单层：重叠公式退化为自身
      unionArea += ROLE_WEIGHT[role] * clamp(screens[0], 0, 1);
      continue;
    }

    // 发光面积的重叠：把每层的「被点亮且可见的天空占比」当作该层的覆盖率，
    // 按指数-随机重叠合成。
    const combined = combinedCloudCover(
      roleLayers.map((l, idx) => ({
        cover01: screens[idx] ?? 0,
        heightKm: l.heightM / 1000,
      })),
    );
    unionArea += ROLE_WEIGHT[role] * combined;
  }
  sum = unionArea / ROLE_UNION_NORM;

  const angstrom = angstromFromAod(aer.dust, aer.pm25);
  const representativeRingKm = representative?.bestRingKm ?? 0;
  const representativeRingIndex = Math.max(0, profile.rings.findIndex((r) => r.ringKm === representativeRingKm));
  const representativeRing = representative ? profile.rings[representativeRingIndex] : null;
  const representativeHeightM = representativeRing?.heightM[representative!.key] ?? profile.local.heightM[representativeLevel];
  const representativeGroundM = representative
    ? Math.max(terrainM[representativeRingIndex] ?? profile.local.groundMslM, 0)
    : profile.local.groundMslM;
  const repSunAltEff = localSunAltEffDeg(sunAltitudeDeg, representativeRingKm);
  const radiativeGeometry: RadiativeGeometry = {
    sunAltitudeDeg: repSunAltEff,
    cloudMslM: representativeHeightM,
    groundMslM: representativeGroundM,
    ringKm: representativeRingKm,
    observerMslM,
    aod: aer.aod,
    angstrom,
    humidity,
    ozoneColumnDu,
  };
  const spectrum = sampleSpectrum(radiativeGeometry, [610, 550, 465]);
  const beam = { rgb: { r: spectrum.direct[0], g: spectrum.direct[1], b: spectrum.direct[2] } };
  const view = { rgb: { r: spectrum.view[0], g: spectrum.view[1], b: spectrum.view[2] } };
  const tanH = beamTangentHeightM(representativeHeightM, repSunAltEff);
  const composite = compositeCloudColor(beam.rgb, view.rgb);
  const chroma = colorChroma(composite.color);
  // 红/蓝比必须是**连续**量。上一版用 `b > 1e-6 ? r/b : 1` 做硬阈值：
  // 蓝通道在天文黄昏跌破 1e-6 时，比值瞬间从 854 掉到 1，purity 随之从
  // 1.000 断崖跌到 0.740 —— 时间曲线恰好在日落时刻出现 20% 的台阶。
  // 正确做法：分子分母加同一个下限，b→0 时比值平滑趋向大而有限的值。
  //
  // **Path 2 必须进入主评分（审查 P1）**：合成色度来自 Path 1×Path 2；
  // 亮度也用同一份合成 RGB。这里只保留有界的相对对比度修正，避免在
  // stage 已经表示暮光强度后再按绝对亮度重复惩罚深暮光。
  // 三通道**全部** underflow 到 0 时（深暮光），r/b 会退化成 1 —— 这在物理上完全
  // 错误：那时天空恰恰是纯度最高的深红。用三通道总量判定能否测到比值，
  // 测不到时把纯度量交给气柱长度（后者仍单调），见 vividnessOf 里的 purity 计算。
  const RB_FLOOR = 1e-5;
  const compositeTotal = composite.color.r + composite.color.g + composite.color.b;
  const beamMeasurable = compositeTotal > 1e-6;
  const redBlue = beamMeasurable
    ? (composite.color.r + RB_FLOOR) / (composite.color.b + RB_FLOOR)
    : 1;
  const path1Lum = colorChroma(beam.rgb).luminance;
  const rawViewRatio = path1Lum > 1e-12
    ? composite.intensity / path1Lum
    : colorChroma(view.rgb).luminance;
  const viewRatio = Number.isFinite(rawViewRatio) ? clamp(rawViewRatio, 0, 1) : 1;
  const observedContrast = 0.75 + 0.25 * Math.sqrt(viewRatio);
  /**
   * 光束相对高度 0~1（= 切点高度 / 垂直气柱特征高度）。
   *
   * 它随太阳下沉**单调趋近 0**，且在 underflow 之后仍然有定义 ——
   * 所以能接管纯度量。不要用气柱长度：气柱在掠射端会撞上 220 的硬上限，
   * 那里 (1−depth) 恒为 0，反而丢掉全部信息。
   */
  const beamDepth = clamp(tanH / Math.max(representativeHeightM, 1), 0, 1);

  return {
    timeMs, layers, sum, spectral,
    hue: chroma.hue, chroma: chroma.saturation,
    redBlue, beamMeasurable, beamDepth, observedContrast,
    radiativeGeometry, spectrum,
    profile, aer, guards, wall, representativeLevel, terrainBlockedKm, terrainBlockedLevel, terrainFactor,
  };
}

/**
 * 逐帧否决条件 —— **每一帧用自己的云场算**。
 *
 * 上一版把所有否决条件（低云锁死 / 雾锁 / 整层阴天 / 云墙 / 地形）都在
 * eventMs 那一刻算一次，然后乘进 −20…+40min 的每一帧。后果：
 *   · 日落时刻恰好一朵积云飘过 → 整条曲线被 ×0.30（实测峰值 0.923 → 0.276，−70%）
 *   · 日落时刻恰好云散 → 日落前明明烧得通红，却按"晴朗"满分输出
 * 黄昏时段云在明显移动，这是最典型的失效场景。
 *
 * 现在改为逐帧求值：`LowLocks.compute(profile)` 在 evaluateSnapshot 里对
 * 当前帧的剖面调用一次，主评分与二烧共用同一份结果。
 */
export interface FrameGuards {
  lowLock: boolean;
  fogLock: boolean;
  hazeLock: boolean;
  overcastLock: boolean;
  thickDeckLock: boolean;
  /**
   * 深对流（积雨云黑幕）：CAPE 高 + 有降水 + 云体垂直深厚。
   * 单看云量无法与层状云画布区分，必须单独判据。
   */
  deepConvection: boolean;
  cloudSeaActive: boolean;
  cloudSeaLowCover: number;
  lowTopM: number;
  cloudBaseM: number | null;
  visM: number;
  /** 实测能见度；缺测时由本帧 AOD/RH 反演，判据与文案共用 */
  effectiveVisM: number;
  observerMslM: number;
  /** 边界层高度 m（霾层厚度） */
  boundaryLayerM: number;
  /** 观测者是否在边界层之上 —— 决定霾惩罚是否减轻 */
  aboveBoundaryLayer: boolean;
  /** 连续平滑守卫乘子（消除硬阈值断崖与雾/霾双重惩罚） */
  lowFactor: number;
  visGuardFactor: number;
  deckFactor: number;
  deepConvectionFactor: number;
  guardPenalty: number;
}

function frameGuardsOf(
  profile: VerticalProfile,
  observerMslM: number,
  /**
   * 本帧 550nm AOD —— 能见度缺测时用它反演有效能见度。
   *
   * 必须由调用方传入真实值：上一版在内部硬编码 `0.22`，而 ECMWF/ICON
   * 的 visibility 恒为 null，于是默认主源永远拿气候学 AOD 去判霾，
   * AOD 0.9 的重霾天被判成"能见度良好"（第七轮 P1-03）。
   */
  aod = 0.1,
): FrameGuards {
  const lowTopM = Math.max(profile.local.heightM['925'], profile.local.heightM['850']);
  const lowCoverLocal = Math.max(profile.local.cover['925'], profile.local.cover['850']);
  // **云海反转要求观测者确实**在低云之上，且**是抬升上去的**（AGL > 0）。
  //
  // 高原地面站的兜底：地下等压面已在 parseVerticalCloudProfile 里清零，
  // 但 700hPa 在拉萨（3650m）略高于地面、850/925 在地下 —— 清零后
  // lowCoverLocal 自然为 0，不会误触发。这里再加一道 AGL 门槛：
  // 站在地面（AGL=0）不可能"俯视云海"，那只是站在山上看更远的地形。
  const observerAglM = Math.max(observerMslM - (profile.local.groundMslM ?? 0), 0);
  const cloudSeaActive =
    observerAglM > 50 && observerMslM > lowTopM + 120 && lowCoverLocal > 0.4;

  const cloudBase = profile.cloudBaseM;
  const belowBase = cloudBase === null || observerMslM < cloudBase;
  const visM = profile.local.visibilityM;
  const boundaryLayerM = profile.local.boundaryLayerM ?? 0;

  // 有效低层云幕：把 1000hPa（雾/层云）也算进来 —— 它比 925hPa 更贴近地面，
  // 满铺时是真正的「贴地灰幕」，比 850hPa 满铺更致命。
  const lowDeck = Math.max(
    profile.local.cover['1000'] ?? 0,
    profile.local.cover['925'],
    profile.local.cover['850'],
  );

  // 低云锁死：**只看云**。上一版把 `visM < 3000` 塞进了这里，
  // 于是"云量 0%、能见度 2.5km 的干霾天"被报成「低云锁死 · 阴天」，
  // 文案自相矛盾（"本地低云 0%"）且建议"把机位升到云层之上"（对霾无用）。
  // 雾层锁定：1000hPa（≈110m）云量 >70% 说明观测者基本在云/雾内部，
  // 这种情况不需要看 925/850 —— 贴地灰幕已经把整个视野吃掉。
  const fogDeckLocked = (profile.local.cover['1000'] ?? 0) >= 0.7 && observerMslM < 400;

  const lowLock =
    !cloudSeaActive &&
    belowBase &&
    (fogDeckLocked ||
      lowDeck > 0.8 ||
      (profile.local.cover['925'] > 0.75 && profile.local.cover['850'] > 0.55));

  // 雾/霾单独一档：能见度太差导致近地层米氏消光吞掉地平线余晖。
  //
  // **用边界层高度区分「浅霾」与「深霾」**（2026-11 新增）：
  // 气溶胶基本都被约束在边界层内。边界层 400m 时，霾层只在脚下 400m，
  // 抬到 900m 的机位就完全越过了 —— 那种情况不该按"地平线被吞没"处理。
  // 反过来边界层 3km 的深霾，再怎么抬机位也没用。
  // 这直接对应 SunsetBot 教程里的「垂直逃逸」表：气溶胶标高 0.5km 时
  // 抬升 500m 可减少 63% 的气柱，标高 4km 时只减少 12%。
  // **能见度缺测时用本帧真实 AOD 反演，不能用硬编码 0.22**（第七轮 P1-03）。
  //
  // 上一版写的是 `visibilityFromAod(0.22, rh)` —— 0.22 是气候学中值，
  // 与这一帧的 AOD 完全无关。而 ECMWF / ICON 的 `visibility` 实测恒为 null
  // （README 自己也记了这一条），所以**默认主源永远走这条分支**：
  // AOD 0.9、RH 85 的重霾天，被反演成"能见度良好"，hazeLock 不触发，
  // 页面顶部显示「✓ 光路通畅」而实际肉眼一片灰白。
  const effVisM = visM > 0 ? visM : visibilityFromAod(aod, profile.local.humidity) * 1000;
  // **观测者是否在边界层之上，必须用 AGL 比较**（第七轮 P1-04）。
  //
  // `boundary_layer_height` 是离地高度（AGL，气象惯例 / Open-Meteo 同义），
  // 而 `observerMslM` 是海拔（MSL）。上一版直接比：拉萨地面 3650m
  // + BLH 900m → `3650 > 1050` 恒成立 → aboveBoundaryLayer 恒为 true
  // → 全部高原站点的霾/雾否决**整条失效**（实测拉萨 3650m + vis 2km
  // 判 veto=none，而海平面同条件判 veto=haze）。
  //
  // 这是本项目历史上第 4 次 MSL/AGL 混淆（前三次：有效地面高度、
  // TacticalCard 云底、气溶胶标高）。`observerAglM` 已在上面定义。
  const aboveBoundaryLayer = boundaryLayerM > 0 && observerAglM > boundaryLayerM + 150;
  // 先算 fogLock，再令 hazeLock 互斥（&& !fogLock），消除 vis<1000 & RH>95 时双重惩罚回归。
  const fogLock =
    !cloudSeaActive &&
    !lowLock &&
    !aboveBoundaryLayer &&
    visM > 0 &&
    visM < 1000 &&
    profile.local.humidity > 95;

  const hazeLock =
    !cloudSeaActive &&
    !lowLock &&
    !fogLock &&
    effVisM > 0 &&
    effVisM < 3000 &&
    !aboveBoundaryLayer;

  const overcastLock =
    !cloudSeaActive &&
    profile.local.cover['700'] > 0.85 &&
    profile.local.cover['600'] > 0.8 &&
    profile.local.cover['500'] > 0.8 &&
    profile.local.cover['400'] > 0.85;

  const thickDeckLock =
    !cloudSeaActive &&
    !overcastLock &&
    profile.local.cover['600'] > 0.88 &&
    profile.local.cover['500'] > 0.88 &&
    profile.local.cover['400'] > 0.88;

  const deepConvection =
    !cloudSeaActive &&
    profile.local.cape > 800 &&
    profile.local.precipitation > 0.5 &&
    Math.max(profile.local.cover['600'], profile.local.cover['500'], profile.local.cover['400']) > 0.6;

  // ── 连续平滑守卫系数（消除阈值处硬阶跃断崖，同时保持互斥、不双重叠加）──
  const cover1000 = profile.local.cover['1000'] ?? 0;
  const lowSeverity =
    cloudSeaActive || !belowBase
      ? 0
      : Math.max(
          observerMslM < 400 ? smoothstep(0.65, 0.75, cover1000) : 0,
          smoothstep(0.75, 0.85, lowDeck),
          smoothstep(0.70, 0.80, profile.local.cover['925']) *
            smoothstep(0.50, 0.60, profile.local.cover['850']),
        );
  const lowFactor = lerp(1, 0.30, lowSeverity);

  const visEligible = !cloudSeaActive && !aboveBoundaryLayer ? 1 - lowSeverity : 0;
  const fogSeverity =
    visM > 0
      ? (1 - smoothstep(800, 1200, visM)) * smoothstep(93, 97, profile.local.humidity) * visEligible
      : 0;
  const hazeSeverity =
    effVisM > 0
      ? (1 - smoothstep(2500, 3500, effVisM)) * visEligible
      : 0;
  // 雾与霾同属近地层低能见度消光，取更严项而非相乘，避免交叉区双重惩罚低于 0.50
  const visGuardFactor = Math.min(lerp(1, 0.50, fogSeverity), lerp(1, 0.72, hazeSeverity));

  const overcastSeverity = cloudSeaActive
    ? 0
    : Math.min(
        smoothstep(0.80, 0.90, profile.local.cover['700']),
        smoothstep(0.75, 0.85, profile.local.cover['600']),
        smoothstep(0.75, 0.85, profile.local.cover['500']),
        smoothstep(0.80, 0.90, profile.local.cover['400']),
      );
  const thickDeckSeverity = cloudSeaActive
    ? 0
    : Math.min(
        smoothstep(0.83, 0.93, profile.local.cover['600']),
        smoothstep(0.83, 0.93, profile.local.cover['500']),
        smoothstep(0.83, 0.93, profile.local.cover['400']),
      );
  // 整层阴天与中高层厚云幕互斥：取较严项而非双重相乘
  const deckFactor = Math.min(lerp(1, 0.26, overcastSeverity), lerp(1, 0.58, thickDeckSeverity));

  const deepConvSeverity = cloudSeaActive
    ? 0
    : smoothstep(650, 950, profile.local.cape) *
      smoothstep(0.3, 0.7, profile.local.precipitation) *
      smoothstep(
        0.50,
        0.60,
        Math.max(profile.local.cover['600'], profile.local.cover['500'], profile.local.cover['400']),
      );
  const deepConvectionFactor = lerp(1, 0.18, deepConvSeverity);
  const guardPenalty = lowFactor * visGuardFactor * deckFactor * deepConvectionFactor;

  return {
    lowLock,
    fogLock,
    hazeLock,
    overcastLock,
    thickDeckLock,
    deepConvection,
    cloudSeaActive,
    cloudSeaLowCover: lowCoverLocal,
    lowTopM,
    cloudBaseM: cloudBase,
    visM,
    effectiveVisM: effVisM,
    observerMslM,
    boundaryLayerM,
    aboveBoundaryLayer,
    lowFactor,
    visGuardFactor,
    deckFactor,
    deepConvectionFactor,
    guardPenalty,
  };
}

function vividnessOf(
  snap: Snapshot,
  stage: number,
  guards: {
    lowLock: boolean;
    fogLock: boolean;
    hazeLock?: boolean;
    overcastLock: boolean;
    thickDeckLock: boolean;
    /** 深对流积雨云黑幕（可选，旧调用点不传则视为 false） */
    deepConvection?: boolean;
    /** 连续平滑守卫总乘子（提供时替代硬阶跃布尔分支） */
    guardPenalty?: number;
    cloudSeaBonus: number;
    terrainFactor: number;
    wallFactor: number;
  },
  vividnessScale = 1.32,
): number {
  const { spectral, sum, redBlue, beamMeasurable, beamDepth } = snap;

  // 红/蓝比 → 纯度增益（实际光路算出来的，不是经验常数）
  //
  // 三段处理：
  //  · 可测时用真实 r/b（对数压缩到 [1,6]）
  //  · 不可测（深暮光三通道全部 underflow）时用光束穿透深度接管 ——
  //    越贴地平线气柱越长、纯度越高。这是物理量，不是补丁。
  //  · 保证连续：两者在 measurable 边界处都趋近 1.0（r/b 极大 / 深度极小）
  // **纯度映射必须在整个暮光窗口内保持动态范围**（第七轮 P1-01）。
  //
  // 上一版是 `clamp(log10(r/b) / log10(6), 0, 1)`：分母 log10(6)≈0.778，
  // 而日落窗口内实测 r/b = 11.3（α=0°）→ 19.4（−1°）→ 82.9（−3°），
  // log10 分别是 1.05 / 1.29 / 1.92 —— **全部 > 0.778，恒等于 1.000**。
  // 于是那 26% 的乘子在整个关键时段是个常数，完全没有动态范围：
  // 「色相/纯度进入评分」这句话在数值上不成立。
  //
  // 改成对 ln(r/b) 的分段 logistic：
  //   · r/b =  1 → 0.00（灰白，无纯度）
  //   · r/b =  4 → 0.42
  //   · r/b = 11 → 0.74（α=0°，金黄）
  //   · r/b = 20 → 0.87（α=−1°，橙红）
  //   · r/b = 83 → 1.00（α=−3°，绯红，接近饱和）
  // 上端在 r/b≈80 处才真正饱和 —— 这是肉眼已难分辨的红端，
  // 而不是上一版在 r/b=6 就提前锁死。
  const purityFromRatio = (() => {
    const ratio = Math.max(redBlue, 1);
    const lnR = Math.log(ratio);
    // logistic(中心 ln(12)≈2.48、尺度 1.15)：单调、连续、两端平滑
    return clamp(1 / (1 + Math.exp(-(lnR - 2.4849) / 1.15)), 0, 1);
  })();
  // 取 0.35 次方把「越贴地平线」的陡峭变化压平：beamDepth 在掠射端很快触顶 1，
  // 若直接用 (1-depth) 线性，会在两帧之间从 1.0 摔到 0.0 —— 断崖的最后一处来源。
  const purityFromDepth = Math.pow(clamp(1 - beamDepth, 0, 1), 0.35);
  const purityT = beamMeasurable ? purityFromRatio : Math.max(purityFromRatio, purityFromDepth);
  const purity = 0.74 + 0.26 * purityT;

  // 鲜艳度标定
  // ─────────────
  // VIVIDNESS_SCALE 是连接「归一化物理量」与「SunsetBot 0–2.5 鲜艳度」的唯一换算系数。
  //
  // **2026-11 重新标定（必须记录原因）**：
  // P0-1 修复把云隙透射改成物理正确值后，掠射路径上的透过率从「虚高 2–43 倍」
  // 回落到真值，于是复合物理量的实测上限从 ~1.05 掉到 **0.875**
  // （576 组网格搜索：g=0.40/0.45、h=0.7、AOD=0.02 处取到 0.9797，SCALE=1.12 时）。
  // 旧常数 1.12 是按虚高值调的，继续用会让「大烧天花板」掉到 0.89 ——
  // 比「大烧」门槛 0.6 只高一点，量级标尺整体塌缩。
  //
  // 新值由**实测上限反解**，而不是再手工微调：
  //     v_max = 0.8747(物理复合上限) × SCALE = 1.15（「特大烧」上沿）
  //     ⇒ SCALE = 1.31
  //
  // 诚实的边界：SunsetBot 的 0–2.5 尺度本身是经验尺度，不存在"物理真值"，
  // 所以任何换算系数都是标定选择。这里保证的是
  //   ① **形状**（相对排序、单调性）完全由物理决定，不参与标定；
  //   ② 只有一个全局乘子，不做分档修正 —— 一旦分档修正，就是在往物理里掺拟合；
  //   ③ 标定锚点写进 `tests/calibration.test.ts`，改动必须同步更新测试。
  //
  // 定标锚点（2026-11-18 第五轮审查修复后重测，
  // 由 `scratch/anchor-probe.ts` + `scratch/ceiling-probe.ts` 复现）：
  //   · 水晶天 · 低 AOD 高能见度      → 0.958（大烧）
  //   · 黄金层 + 满铺卷云 · 双层大烧  → 0.925（大烧）
  //   · 洁净天空 · 45% 黄金层        → 0.901（大烧）
  //   · 卷云+高积云双层 · 大烧典型    → 0.878（大烧）
  //   · 纯净卷云满铺 · 紫霞型        → 0.530（中烧）
  //   · 网格搜索绝对上限              → 1.0665（大烧上沿，第七轮实测）
  //   · 低云满铺 / 整层阴天          → 0.010 / 0.063（无烧 ~ 微烧）
  //
  // 改注释里的锚点前先跑那两个脚本 —— 手写的数字会和物理一起过期。
  // **2026-11 第七轮重标定**：`purity` 从「r/b≥6 饱和」改成连续 logistic 后，
  // 整个关键时段不再恒为 1.000，而是 0.74–0.95 浮动，于是复合物理量整体
  // 下降约 8%。实测可行缩放区间是 [1.0005, 1.3001]，取 1.32 留出
  // 上沿余量（1.31×1.0005≈1.31，1.31×1.30≈1.70 —— 这里取略高于下沿的值，
  // 让十个锚点都落在区间中段而不是贴边）。
  let v = vividnessScale * sum * stage * spectral.saturationGain * spectral.hazePenalty * purity * snap.observedContrast;
  if (snap.profile.clearSky) {
    const clearBase = (0.016 + 0.040 * stage) * spectral.saturationGain;
    v = Math.max(v, clearBase);
  }

  if (guards.guardPenalty !== undefined) {
    v *= guards.guardPenalty;
  } else {
    if (guards.lowLock) v *= 0.30;
    if (guards.fogLock) v *= 0.5;
    if (guards.hazeLock && !guards.fogLock) v *= 0.72;
    if (guards.overcastLock) v *= 0.26;
    if (guards.thickDeckLock && !guards.overcastLock) v *= 0.58;
    if (guards.deepConvection) v *= 0.18;
  }
  v *= guards.terrainFactor * guards.wallFactor;

  v += guards.cloudSeaBonus * stage * spectral.saturationGain;


  return compressVividness(Math.max(v, 0));
}

/**
 * 加权**圆弧**均值色相（度）。
 *
 * 修两个独立缺陷（2026-12-12 第十一轮复审计）：
 *
 * ① **不可测帧不得以 hue=0 计入**。`colorChroma` 在三通道全部 underflow
 *    （`max <= 1e-9`）时返回 `hue: 0`，那是"没有信息"，不是"纯红"。
 *    旧实现直接把它按 vividness 加权平均 —— 实测这些帧吞掉 **16.9%–53.6%**
 *    的权重（「全天无云」高达 53.6%），把均值系统性拉向红色：
 *
 *     场景                 旧 meanHue   仅有效帧
 *     全天无云                13.50       29.09
 *     卷云+高积云 · 大烧      23.77       30.05
 *     水晶天                  26.36       32.00
 *     黄金层+满铺卷云         20.73       26.04
 *
 *    配合 `>32 → 紫粉烈焰` 的阈值，等于"暗到算不出颜色"被算成更红，
 *    而真正明亮的帧被算成"紫粉"—— 两个错误互相抵消，所以长期没暴露。
 *
 * ② **色相是圆弧量，不能算术平均**。35° 与 5° 的算术均值是 20°（偏黄），
 *    而它们在色环上其实很接近，正确结果应接近 20° 附近的短弧中点之外——
 *    真正的问题是跨 0° 时（例如 350° 与 10°）算术均值给 180°（青），
 *    差了一个色环。这里用向量平均：Σw·(cos h, sin h) 的幅角。
 *
 * 同时还按**饱和度**加权：接近消色的帧（max≈min）色相数值上是噪声，
 * 不应与高饱和的烈焰帧同权。
 *
 * @returns 0–360 度；若无任何可测且有色彩帧，回退到有效帧的算术均值，
 *          再无则返回 0（此时 `skyTheme` 的档位判定不会用到它）。
 */
export function weightedCircularHue(
  snapshots: Array<{ hue: number; chroma: number; beamMeasurable: boolean }>,
  series: Array<{ vividness: number }>,
): number {
  let x = 0;
  let y = 0;
  let wsum = 0;
  let arithmeticNum = 0;
  let arithmeticDen = 0;
  for (let i = 0; i < snapshots.length; i++) {
    const s = snapshots[i];
    const v = Number.isFinite(series[i]?.vividness) ? Math.max(series[i].vividness, 0) : 0;
    if (v <= 0) continue;
    arithmeticNum += s.hue * v;
    arithmeticDen += v;
    // `beamMeasurable` 是"三通道总量足以测比值"的判据；`chroma` 是饱和度。
    // 两者任一为假都说明这一帧的 hue 不可信。
    if (!s.beamMeasurable) continue;
    const sat = Number.isFinite(s.chroma) ? s.chroma : 0;
    if (sat <= 1e-6) continue;
    const w = v * sat;
    if (!(w > 0)) continue;
    const rad = (s.hue * Math.PI) / 180;
    x += Math.cos(rad) * w;
    y += Math.sin(rad) * w;
    wsum += w;
  }
  if (wsum > 0 && (x !== 0 || y !== 0)) {
    const deg = (Math.atan2(y, x) * 180) / Math.PI;
    return ((deg % 360) + 360) % 360;
  }
  if (arithmeticDen > 0) return arithmeticNum / arithmeticDen;
  return 0;
}

function skyTheme(spectral: SpectralReport, grade: GradeKey, meanHue: number): SkyColorTheme {
  const base = GRADE_THEME[grade];
  let toneName = '金橙';
  if (spectral.tone === 'hazy') toneName = '浑浊灰橙';
  else if (spectral.tone === 'dusty') toneName = '沙尘铜黄';
  else if (grade === 'none') toneName = '阴天灰';
  // **色相分档必须按 HSV 语义命名**（2026-12-12 第十一轮复审计）。
  //
  // 上一版写的是 `meanHue < 22 ? 绯红 : < 32 ? 金橙 : 紫粉烈焰`。
  // 「>32 → 紫粉」名不符实：HSV 里 32–60° 是黄橙到琥珀，60–150° 是黄绿；
  // 真正的紫（270–330°）需要 **b > g 且 r > g**，即绿通道被单独吸收。
  //
  // 实测 85781 组（太阳高度 −10…+5° × AOD 0–2 × 臭氧 150–700DU ×
  // 云高 2–11.8km × Ångström 0.6–1.8 × RH 20–99%）网格：
  // 复合色 hue 最高只到 **211°**，那是臭氧 Chappuis 吃掉 575–620nm 之后的
  // **蓝调端**，240° 以上一次都没出现。物理上也可解释：550nm 夹在 610 与
  // 465 之间，任何单调的消光谱都让 g 不可能同时低于 r 和 b；能造出紫的
  // 只有"绿通道被单独吸收"的吸收体，而 Chappuis 吸收峰在 575/603nm（红侧）。
  //
  // 所以按实际可达区间重命名，并把蓝端单列 —— 宁可说"蓝调"，
  // 也不要把蓝调时刻标成"紫粉烈焰"。
  else if (
    grade === 'moderatePlus' ||
    grade === 'majorLow' ||
    grade === 'major' ||
    grade === 'premium' ||
    grade === 'extreme' ||
    grade === 'epic'
  ) {
    toneName = hueToneName(meanHue);
  } else if (grade === 'faint' || grade === 'minor') {
    toneName = '淡玫瑰金';
  }

  return {
    key: grade,
    label: grade,
    gradient: [base.from, base.via, base.to],
    accent: base.accent,
    text: base.text,
    toneName,
  };
}

/**
 * 色相角 → 中文色调名，**按实际可达区间**分档。
 *
 * 实测边界（85781 组几何 × 气溶胶 × 臭氧网格，
 * 见 `skyTheme` 里的注释与 `tests/audit-2026-12-12-hue.test.ts`）：
 *   · 0–12°   朱砂 / 深绯 —— 太阳贴地平线以下、气柱最长的窗口
 *   · 12–24°  绯红 —— 一烧的典型色
 *   · 24–38°  金橙 —— 黄金时刻的高积云
 *   · 38–60°  琥珀 —— 云幕薄、太阳还偏高
 *   · 60–150° 大黄绿 —— 只在太阳仍在地平线上（stage 很低）时出现，几乎不算霞
 *   · 150–240° 群青 / 蓝调 —— 臭氧 Chappuis 吃掉 575–620nm 后蓝端抬升
 *   · >240°   未观测到（需要绿通道被单独吸收，本光谱模型不含这种吸收体）
 *
 * 不再使用「紫粉烈焰」标注：实测紫（270–330°）在 85781 组中**从未出现**，
 * 而旧实现的 `>32 → 紫粉` 实际落在琥珀区。若将来引入真正吸收绿光的
 * 气溶胶（如特定矿物尘）或改用三刺激值以外的色彩空间，需要重新标定本表。
 */
function hueToneName(hue: number): string {
  if (!Number.isFinite(hue)) return '金橙';
  const h = ((hue % 360) + 360) % 360;
  if (h < 12) return '朱砂深绯';
  if (h < 24) return '绯红烈焰';
  if (h < 38) return '金橙';
  if (h < 60) return '琥珀';
  if (h < 150) return '黄绿淡霞';
  if (h < 240) return '群青蓝调';
  return '紫罗兰';
}

/**
 * 16 方位中文名 —— **全站唯一来源**，按中国气象局规范命名。
 *
 * 上一版有两套并存（第四轮 NEW-07）：
 *   · 引擎：`北东北 / 东东北 / 西西南` —— 英文 NE-by-N 的**字面直译**，
 *     中文气象里没有这种说法
 *   · HeroScore：独立的 8 方位函数，同一页顶部写「西南」、下方写「西西南」
 *
 * CMA 规范用「偏」表示 by-N/NE/E/S/W：
 *   N-by-E → 北偏东，NE-by-N → 东北偏北，SW-by-W → 西南偏西。
 */
export const COMPASS_CN16 = [
  '北', '北偏东', '东北', '东偏北',
  '东', '东偏南', '东南', '南偏东',
  '南', '南偏西', '西南', '西偏南',
  '西', '西偏北', '西北', '北偏西',
] as const;

/** 角度 → 16 方位索引（0=北，顺时针） */
export function compassIndex16(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  return Math.round((((deg % 360) + 360) % 360) / 22.5) % 16;
}

/** 角度 → `西南偏西 248°`（CMA 规范 16 方位） */
export function compassCn16(deg: number): string {
  if (!Number.isFinite(deg)) return '—';
  return `${COMPASS_CN16[compassIndex16(deg)]} ${deg.toFixed(0)}°`;
}

/** 角度 → 仅方位名（不带度数），供 UI 的副标签使用 */
export function compassName16(deg: number): string {
  if (!Number.isFinite(deg)) return '—';
  return COMPASS_CN16[compassIndex16(deg)];
}

/**
 * 角度 → `西南偏西 248°`。保留旧名作为唯一入口的别名，
 * 避免调用点散落 —— 新代码请直接用 `compassCn16`。
 */
export function compassLabel(deg: number): string {
  return compassCn16(deg);
}

function buildTactical(p: {
  bestRingKm: number;
  goldenCover: number;
  highCover: number;
  lowCover: number;
  clearSky: boolean;
  /** 峰值鲜艳度太低（无论是因为无云还是因为阴天） */
  noBurn: boolean;
  spectral: SpectralReport;
  grade: GradeKey;
  sunAzimuth: number;
  godRay: number;
}): TacticalAdvice {
  const { bestRingKm, goldenCover, highCover, lowCover, spectral, grade } = p;

  let focalLength: string;
  let focalReason: string;

  if (p.clearSky) {
    focalLength = '24–70mm + 渐变镜';
    focalReason = '全天几乎无云，只有天边余晖渐变；压低地平线、用渐变镜平衡曝光。';
  } else if (p.noBurn) {
    // 有云但不烧（阴天 / 霾 / 云墙 / 地形）：此时"广角拍云海"和"渐变镜拍余晖"都是错的建议
    focalLength = '24–70mm (标准) · 以地面为主体';
    focalReason = '云幕本次未被点亮，天空缺乏可拍色彩；建议改拍地面剪影、长曝云流或改期。';
  } else if (bestRingKm >= 150) {
    focalLength = '70–200mm (长焦)';
    focalReason = `主要受光云幕位于 ${Math.round(bestRingKm)}km 外，长焦压缩能把天边火烧云拉满画面，避免天空占比过小。`;
  } else if (bestRingKm >= 80) {
    focalLength = '24–105mm (中焦)';
    focalReason = `有效云幕在 ${Math.round(bestRingKm)}km 处，中焦兼顾地面剪影与云带层次。`;
  } else if (goldenCover > 0.42 || highCover > 0.5) {
    focalLength = '16–35mm (广角)';
    focalReason = '头顶 600–300hPa 云幕充盈，广角才能容纳整片被点燃的云海与放射状霞光。';
  } else {
    focalLength = '24–70mm (标准)';
    focalReason = '云量稀疏，主体是天边渐变与地景，标准焦段最稳妥。';
  }

  const exposureHint =
    grade === 'none' || grade === 'faint'
      ? '以天空中央为测光基准 −0.7EV 保住高光，地面走剪影。'
      : grade === 'major' || grade === 'extreme' || grade === 'epic'
        ? '以最亮云斑测光后 −1.3EV，包围曝光 3 张合成，避免绯红过曝成白。'
        : '以中天云带测光 −1.0EV，保留暖调层次。';

  const compositionHint = lowCover > 0.6
    ? '近地层云量偏多，抬高机位越过云层，让云顶成为前景。'
    : goldenCover > 0.3 && highCover > 0.3
      ? '存在双层云幕：以高云为背景、黄金层为前景，形成纵深。'
      : '寻找水面/湿地/玻璃幕墙做反射面，扩大可拍色彩面积。';

  const isoHint = !spectral.available
    ? '气溶胶缺测，请现场检查通透度后再确定曝光。'
    : spectral.aod > 0.5
    ? `AOD ${spectral.aod.toFixed(2)} 偏高，画面偏灰：ISO 100 + 轻度去雾后期。`
    : `参考 AOD ${spectral.aod.toFixed(2)}，ISO 100 长曝 1–8s 可拉出丝绢云流。`;

  const godRayProbability = clamp(p.godRay, 0, 0.95);
  const godRayNote = godRayProbability > 0.55
    ? '中高云存在 25–60% 的缝隙，太阳斜射穿越形成丁达尔光（霞光道）概率高，用长焦对准缝隙。'
    : godRayProbability > 0.25
      ? '云隙尚可，偶发丁达尔光；对准云洞边缘连拍，+0.3EV 提亮光柱。'
      : '云层过于密实或过于稀疏，丁达尔光条件不足。';

  return {
    focalLength,
    focalReason,
    directionDeg: p.sunAzimuth,
    directionLabel: compassLabel(p.sunAzimuth),
    godRayProbability,
    godRayNote,
    exposureHint,
    compositionHint,
    isoHint,
  };
}

/** 仅报告主峰所在的连续达标区间。采样点本身不额外占用一个步长。 */
export function peakWindow(series: Pick<TimeSample, 'timeMs' | 'vividness'>[], peakIdx: number) {
  const peak = series[peakIdx];
  if (!peak || peak.vividness < 0.12) return { onsetMs: null, endMs: null, durationMin: 0 };
  const threshold = Math.max(0.12, peak.vividness * 0.35);
  let first = peakIdx;
  let last = peakIdx;
  while (first > 0 && series[first - 1].vividness >= threshold) first--;
  while (last + 1 < series.length && series[last + 1].vividness >= threshold) last++;
  const onsetMs = series[first].timeMs;
  const endMs = series[last].timeMs;
  return { onsetMs, endMs, durationMin: Math.round((endMs - onsetMs) / 60000) };
}

/**
 * 主预测入口。
 */
export function predictSunset(input: EngineInput): SunsetPredictionOutput {
  const { bundle, primaryModel, observerHeightM, point, eventMs } = input;
  const dataset = bundle.models[primaryModel];
  const grid = generateLightPathGrid(point.lat, point.lon, eventMs, input.mode);
  const terrainM = bundle.terrain.map((t) => t.elevationM);

  // ── 观测者海拔 (MSL) ──
  // 用户输入的 observerHeightM 是 AGL（离地高度）。所有光学判据（地影线、
  // 云底、双地平线可见性、云海反转）都必须在**海拔**坐标系里做，否则站在
  // 3650m 高原上的摄影师会被当成在 0m 海平面，云底遮挡判断全错。
  const groundM = Number.isFinite(bundle.localElevationM) ? Math.max(bundle.localElevationM, 0) : 0;
  const observerMslM = groundM + Math.max(observerHeightM, 0);
  // 臭氧总柱量（实测优先，缺省标准 300 DU）
  //
  // **必须把"是否实测"一路传到 UI**：上一版 `ozoneMeasured` 在
  // `evaluateSnapshot` 里默认 false 且主流程从不传入，于是即使拿到了
  // NASA POWER 的真实柱量，界面仍永远显示「DU (气候值)」——
  // 用户无法区分"实测 260 DU"和"不知道，用 300 DU"。
  const ozoneMeasured = Number.isFinite(input.ozoneColumnDu) && (input.ozoneColumnDu as number) > 0;
  const ozoneDu = ozoneMeasured ? (input.ozoneColumnDu as number) : 300;

  // 顶层 cloudBaseM / cloudTopM 统一取自峰值帧 peakSnap.profile（与 layers / veto / tactical 同源）。

  // 「低云锁死 / 雾锁 / 整层阴天 / 云墙 / 地形切断」等否决条件已全部改为
  // **逐帧逐模型**（在 evaluateSnapshot 里对当前帧、当前模型自己的剖面求值，
  // 随 Snapshot 的 wall / terrainBlockedKm 带出），不再在这里冻结一次后
  // 乘进整条时间线 —— 事件时刻恰好一朵积云飘过，不应惩罚事件前后所有帧；
  // 对照模型也不该吃主源的否决（审查 P1）。

  // ── COT 标定（逐模型各一次，带缓存）──
  //
  // 「这一天头顶的云整体偏厚还是偏薄」是天气尺度的量，一个黄昏内基本不变。
  // 但它只能在太阳够高时反演（SW/TOA 比值在低角下不可用，实测差 7 倍）。
  //
  // 策略：在**太阳足够高的参考时刻**反演一次，把结果作为该模型整条时间轴的乘子。
  //   · 绝不逐帧反演 —— 那会让临界帧拿到错 7 倍的乘子
  //   · **必须逐模型**（审查 P1）：各模式的辐射量与云量各自独立，
  //     拿主源的标定值去缩放对照模型的消光，会系统性错配。
  //
  // **方向必须按 mode 取**（P0 修复）：晚霞往回（日落前）、朝霞往前（日出后）。
  // 上一版无条件写 `eventMs - 90min`，于是朝霞永远落在**天文黑夜**里
  // （实测上海 −11.8°、哈尔滨 −15.4°），`refAlt < 15` 恒成立 ⇒
  // 所有朝霞的 COT 反演 100% 失效。
  //
  // **门槛必须放宽到 10°**（同一处 P0）：硬编码 15° + 「−90min」在中纬秋冬
  // 大面积失效 —— 实测 11 月 18 日北京日落前 90min 只有 13.19°、
  // 哈尔滨 3.73°。改为在 [60,180] 分钟窗内挑太阳最高的可行时刻，
  // 达到 18°（高信噪比）即提前锁定，避免把参考时刻推得离事件太远
  // （云场已不是同一片）。门槛取 `COT_MIN_SUN_ALT_DEG`（=10°）。
  //
  // 辐射相位：Open-Meteo 的 `shortwave_radiation` 是**前一小时的平均值**，
  // 与瞬时太阳高度角之间有约 30min 相位差，故反演时取窗口中点的高度角。
  const cotCandidates = (() => {
    // 晚霞向过去找、朝霞向未来找；辐射是前一小时平均，物理对应时刻为 midMs = ms - 30min
    const sign = input.mode === 'sunrise' ? 1 : -1;
    const list: Array<{ offMin: number; ms: number; midMs: number; alt: number }> = [];
    for (const offMin of [60, 90, 120, 150, 180]) {
      const ms = eventMs + sign * offMin * 60000;
      const midMs = ms - 30 * 60000;
      const midAlt = sunPosition(midMs, point.lat, point.lon).altitude;
      if (midAlt >= COT_MIN_SUN_ALT_DEG) {
        list.push({ offMin, ms, midMs, alt: midAlt });
      }
    }
    // 优先取达到高信噪比仰角（>=18°）且离事件最近的时刻；若都不满 18°，按仰角从高到低依次回退
    const highSnr = list.filter((c) => c.alt >= 18);
    const lowSnr = list.filter((c) => c.alt < 18).sort((a, b) => b.alt - a.alt);
    return [...highSnr, ...lowSnr];
  })();

  const cotFactorFor = (() => {
    const cache = new Map<ModelId, number>();
    return (model: ModelId): number => {
      if (!cotCandidates.length) return 1;
      const hit = cache.get(model);
      if (hit !== undefined) return hit;
      let factor = 1;
      for (const cotRef of cotCandidates) {
        // shortwave/terrestrial 是前一小时平均，读窗口末端 cotRef.ms；
        // 瞬时云量与气溶胶采在窗口中点 cotRef.midMs，保证辐射与云场相位对齐。
        const radProfile = parseVerticalCloudProfile(bundle, model, cotRef.ms, observerMslM);
        const refProfile = parseVerticalCloudProfile(bundle, model, cotRef.midMs, observerMslM);
        const refAer = sampleAerosol(bundle, model, cotRef.midMs);
        const tauObs = inferCloudOpticalDepthFromRadiation(
          radProfile.local.shortwaveRadiation,
          radProfile.local.terrestrialRadiation,
          cotRef.alt,
          refAer.aod,
        );
        if (tauObs != null) {
          let tauStatic = 0;
          for (const k of LEVEL_KEYS) {
            if (refProfile.local.cover[k] > 0.02) {
              tauStatic += levelFullOpticalDepth(k) * refProfile.local.cover[k];
            }
          }
          factor = cotCalibrationFactor(tauObs, tauStatic);
          break;
        }
      }
      cache.set(model, factor);
      return factor;
    };
  })();
  const primaryCot = cotFactorFor(primaryModel);

  // ── 时序评分 ──
  const series: TimeSample[] = [];
  const snapshots: Snapshot[] = [];
  for (const s of grid.samples) {
    // cloudSea 现在由 evaluateSnapshot 按当前帧自己判定（逐帧），
    // 不再由调用方用 eventMs 那一刻的剖面固定传入。
    const snap = evaluateSnapshot(bundle, primaryModel, terrainM, s.timeMs, s.altitudeDeg, observerMslM, ozoneDu, ozoneMeasured, s.azimuthDeg, primaryCot);
    snapshots.push(snap);
    const g = snap.guards;
    const v = vividnessOf(snap, s.stage, {
      lowLock: g.lowLock,
      fogLock: g.fogLock,
      hazeLock: g.hazeLock,
      overcastLock: g.overcastLock,
      thickDeckLock: g.thickDeckLock,
      deepConvection: g.deepConvection,
      guardPenalty: g.guardPenalty,
      cloudSeaBonus: g.cloudSeaActive ? 0.16 * g.cloudSeaLowCover : 0,
      terrainFactor: snap.terrainFactor,
      wallFactor: snap.wall.factor,
    }, input.vividnessScale);
    series.push({
      offsetMin: s.offsetMin,
      timeMs: s.timeMs,
      altitudeDeg: s.altitudeDeg,
      azimuthDeg: s.azimuthDeg,
      stage: s.stage,
      vividness: v,
      score: scoreOf(v),
      grade: gradeOf(v).key,
    });
  }

  // ── 峰值 / 时间轴 ──
  const peakIdx = series.reduce((best, s, i) => (s.vividness > series[best].vividness ? i : best), 0);
  const peak = series[peakIdx];
  const peakSnap = snapshots[peakIdx];

  const { onsetMs, endMs, durationMin } = peakWindow(series, peakIdx);

  // ── 二烧（紫霞 / afterglow）──
  //
  // 力学依据（Lee & Hernández-Andrés 2003 的 35 次实测统计）：
  //   紫光起始 α ≈ −1.4°，峰值 α ≈ −3.9°，结束 α ≈ −7.4°
  // 窗口按**太阳高度角**选取，而不是写死分钟数 —— 不同纬度/季节的
  // 太阳角速度相差很大（赤道 0.25°/min，高纬可低至 0.13°/min），
  // 用固定分钟数会让高纬的二烧窗口整体错位。
  const AFTERGLOW_MIN_ALT = -7.4;
  const AFTERGLOW_MAX_ALT = -1.4;
  // 计入 ±0.6° 的边界宽容度（云顶高于代表性高度、以及实测统计的 σ）
  const AFTERGLOW_FEATHER = 0.6;

  let afterglowVivid = 0;
  let afterglowFromMin = 20;
  let afterglowToMin = 35;
  let afterglowSeen = false;
  for (let i = 0; i < series.length; i++) {
    const s = series[i];
    if (s.altitudeDeg > AFTERGLOW_MAX_ALT + AFTERGLOW_FEATHER) continue;
    if (s.altitudeDeg < AFTERGLOW_MIN_ALT - AFTERGLOW_FEATHER) continue;
    // 边界处线性淡出，避免窗口端点发生硬跳变
    const edgeFade =
      s.altitudeDeg > AFTERGLOW_MAX_ALT
        ? 1 - (s.altitudeDeg - AFTERGLOW_MAX_ALT) / AFTERGLOW_FEATHER
        : s.altitudeDeg < AFTERGLOW_MIN_ALT
          ? 1 - (AFTERGLOW_MIN_ALT - s.altitudeDeg) / AFTERGLOW_FEATHER
          : 1;
    const snap = snapshots[i];

    // 二烧只由**高云**贡献：此时黄金层已基本入影，只有 8km 以上的卷云还在亮。
    //
    // **必须与主评分同源（角色并集）**：上一版对 400/300/250/200 四个高云层
    // **线性求和**，而主评分已改用 `1 − Π(1−s)`。后果：四层同时有云时
    // 二烧概率被系统性放大 2–4 倍（同一片天空被算了四次）。
    // 这里按角色分组后取并集，黄金层只作为极弱的辅助项（×0.12）。
    // 与主评分同源：直接复用 ev.best.score（已含 crossFactor、最优环 RH 与近远权重），
    // 高云与黄金辅助层均走 combinedCloudCover 指数-随机重叠。
    const highUnion = combinedCloudCover(
      snap.layers
        .filter((l) => l.role === 'high')
        .map((l) => ({
          cover01: clamp(l.score, 0, 1),
          heightKm: l.heightM / 1000,
        })),
    );
    const goldenAux = combinedCloudCover(
      snap.layers
        .filter((l) => l.role === 'golden')
        .map((l) => ({
          cover01: clamp(l.score, 0, 1),
          heightKm: l.heightM / 1000,
        })),
    );
    const highSum = ROLE_WEIGHT.high * highUnion + ROLE_WEIGHT.golden * 0.12 * goldenAux;

    // 与主分数同源的锁死/否决（上一版遗漏了，导致阴天也可能报二烧）
    //
    // **不能**乘 s.stage：那是"一烧"的晨昏辉光权重，在 α<−3° 后按设计
    // 快速衰减到 0.02。二烧恰恰发生在这个区间，乘上去会把峰值硬生生拉回
    // 日落前 —— 上一版二烧概率恒为 0~2% 的根因之一。
    // 二烧用自己的包络：以 α≈−3.9°（实测紫光峰值）为中心的高斯窗。
    const altCenter = -3.9;
    const altSigma = 2.2;
    const afterglowEnvelope = Math.exp(
      -0.5 * Math.pow((s.altitudeDeg - altCenter) / altSigma, 2),
    );

    let v =
      1.05 *
      highSum *
      afterglowEnvelope *
      snap.spectral.saturationGain *
      snap.spectral.hazePenalty *
      edgeFade;
    // 与主评分同源，使用该帧连续平滑守卫乘子
    v *= snap.guards.guardPenalty * snap.terrainFactor * snap.wall.factor;

    if (v > afterglowVivid) {
      afterglowVivid = v;
      afterglowFromMin = s.offsetMin;
      afterglowToMin = s.offsetMin;
      afterglowSeen = true;
    }
  }
  if (afterglowSeen) {
    const { startMin, endMin } = timelineBounds(input.mode);
    afterglowFromMin = Math.round((afterglowFromMin - 6) / 2) * 2;
    afterglowToMin = Math.round((afterglowToMin + 6) / 2) * 2;
    if (input.mode === 'sunrise') {
      afterglowFromMin = Math.max(startMin, afterglowFromMin);
      afterglowToMin = Math.min(0, afterglowToMin);
    } else {
      afterglowFromMin = Math.max(0, afterglowFromMin);
      afterglowToMin = Math.min(endMin, afterglowToMin);
    }
  }
  const afterglowProbability = clamp(afterglowVivid / 1.05, 0, 0.92);

  const timeline: TimelineReport = {
    onsetMs,
    peakMs: peak.timeMs,
    endMs,
    durationMin,
    peakVividness: peak.vividness,
    peakScore: peak.score,
    afterglowProbability,
    afterglowWindow: afterglowSeen && afterglowVivid > 0 && afterglowToMin >= afterglowFromMin
      ? { fromMin: afterglowFromMin, toMin: afterglowToMin }
      : null,
    afterglowPeakVividness: compressVividness(afterglowVivid),
  };

  // ── 否决标记 ──
  //
  // 报告取**峰值帧**的否决状态（而不是 eventMs）：用户看到的是峰值时刻的画面，
  // 否决条也必须描述那一刻。逐帧 guards 已随 snapshots 一起算出。
  const peakGuards = peakSnap.guards;

  let veto: VetoFlag = {
    active: false,
    kind: 'none',
    title: '光路通畅',
    detail: '无地形或云墙遮挡，本地云幕与远端进光天窗均成立。',
    penalty: 1,
  };

  if (peakSnap.terrainBlockedKm !== null) {
    const blockKm = peakSnap.terrainBlockedKm;
    const repLevel = peakSnap.terrainBlockedLevel;
    const targetM = peakSnap.profile.rings[0]?.heightM[repLevel] ?? peakSnap.profile.local.heightM[repLevel];
    const rayH = Math.round(rayHeightM(targetM, peak.altitudeDeg, blockKm));
    const distances = peakSnap.profile.rings.map((r) => r.ringKm);
    const blockTerrain = (() => {
      if (!distances.length) return 0;
      if (blockKm <= distances[0]) return terrainM[0] ?? 0;
      for (let i = 0; i < distances.length - 1; i++) {
        if (blockKm <= distances[i + 1]) {
          const f = (blockKm - distances[i]) / Math.max(distances[i + 1] - distances[i], 1e-6);
          return lerp(terrainM[i] ?? 0, terrainM[i + 1] ?? 0, f);
        }
      }
      return terrainM[terrainM.length - 1] ?? 0;
    })();
    const terrM = Math.round(blockTerrain);
    veto = {
      active: true,
      kind: 'terrain',
      title: '远山遮蔽 · 地形否决',
      detail: `观测点 ${compassLabel(grid.eventAzimuthDeg)} 方向 ${blockKm}km 处地形 ${
        terrM !== null ? `${terrM}m` : ''
      } 高于太阳光线的几何高度${rayH !== null ? `（光路仅 ${rayH}m）` : ''}，${LEVEL_BY_KEY[repLevel].label}光路被山体切断。`,
      penalty: peakSnap.terrainFactor,
    };
  } else if (peakGuards.lowLock) {
    const lowDeck = Math.max(
      peakSnap.profile.local.cover['1000'] ?? 0,
      peakSnap.profile.local.cover['925'],
      peakSnap.profile.local.cover['850'],
    );
    veto = {
      active: true,
      kind: 'low-cloud-lock',
      title: '低云锁死 · 阴天',
      detail: `峰值时刻观测海拔 ${Math.round(observerMslM)}m（地面 ${Math.round(groundM)}m + 机位 ${Math.round(
        observerHeightM,
      )}m）位于云底 ${peakGuards.cloudBaseM ? Math.round(peakGuards.cloudBaseM) : '—'}m 之下，本地低云 ${Math.round(
        lowDeck * 100,
      )}%，直射光无法抵达受光云幕。试试把机位升到云层之上。`,
      penalty: peakGuards.lowFactor,
    };
  } else if (peakGuards.fogLock) {
    veto = {
      active: true,
      kind: 'fog',
      title: '晨雾锁死',
      detail: `能见度 ${(peakGuards.visM / 1000).toFixed(1)}km、湿度 ${peakSnap.profile.local.humidity.toFixed(
        0,
      )}%，近地层米氏消光过强，地平线余晖被吞没。`,
      penalty: peakGuards.visGuardFactor,
    };
  } else if (peakGuards.hazeLock) {
    veto = {
      active: true,
      kind: 'haze',
      title: '近地层霾层',
      detail: `有效能见度仅 ${(peakGuards.effectiveVisM / 1000).toFixed(1)}km（露天云量不高），米氏散射把暖光洗白、对比度下降。抬高机位可越过浅霾层。`,
      penalty: peakGuards.visGuardFactor,
    };
  } else if (peakGuards.overcastLock) {
    veto = {
      active: true,
      kind: 'overcast',
      title: '整层阴天封顶',
      detail: '700 / 600 / 500 / 400hPa 云量均超过 80%，云幕自身沉入阴影，没有受光面。',
      penalty: peakGuards.deckFactor,
    };
  } else if (peakGuards.deepConvection) {
    // P1 修复：主评分里 deepConvection 会把鲜艳度砍到 ×0.18，
    // 但 veto 链表从未包含它 —— 于是强雷暴天页面顶部显示
    // 「✓ 光路通畅 · 光路无否决」，分数却几乎归零，自相矛盾。
    veto = {
      active: true,
      kind: 'deep-convection',
      title: '强对流积雨云黑幕',
      detail: `CAPE ${Math.round(
        peakSnap.profile.local.cape,
      )} J/kg 且伴随 ${peakSnap.profile.local.precipitation.toFixed(
        1,
      )}mm/h 降水，云体垂直深厚。积雨云光学厚度是层云的十倍以上，整条光路被封死 —— 这种天只能拍闪电。`,
      penalty: peakGuards.deepConvectionFactor,
    };
  } else if (peakGuards.thickDeckLock) {
    // 同上：thickDeckLock（×0.58）也漏在 veto 之外。
    // 它排在 overcast 之后、云墙之前：overcast 是四层全满，这里只是
    // 600/500/400 三层满铺，程度略轻。
    veto = {
      active: true,
      kind: 'thick-deck',
      title: '中高层厚云幕遮蔽',
      detail: '600 / 500 / 400hPa 云量均超过 88%，云幕自身沉入阴影，受光面被削薄。',
      penalty: peakGuards.deckFactor,
    };
  } else if (peakSnap.wall.closed) {
    veto = {
      active: true,
      kind: 'cloud-wall',
      title: '下方云墙封死天窗',
      detail: `峰值时刻黄金层有效照明仅剩 ${(peakSnap.wall.bestIllum * 100).toFixed(
        0,
      )}%，直射与散射光在抵达受光云幕前已被沿途云系消耗殆尽。`,
      penalty: peakSnap.wall.factor,
    };
  }

  // ── 分层报告 ──
  const layers: LayerReport[] = peakSnap.layers.map((l) => ({
    key: l.key,
    label: l.label,
    cover: l.cover * 100,
    altitudeM: l.heightM,
    quality: l.quality,
    transmittance: l.transmittance,
    visible: l.visible,
    contribution: l.contribution,
    role: l.role,
    terrainBlocked: l.terrainBlocked,
  }));

  // 战术与丁达尔都需要「代表性层覆盖」（取最优受光环，而非只在头顶）
  const goldenLayerRep = peakSnap.layers.find((l) => l.key === '600')!;
  const highLayerRep = Math.max(
    peakSnap.layers.find((l) => l.key === '400')?.cover ?? 0,
    peakSnap.layers.find((l) => l.key === '300')?.cover ?? 0,
  );
  const midLayerRep = peakSnap.layers.find((l) => l.key === '700')?.cover ?? 0;
  // 「完全没有烧」看的是整条链路的结果（含否决、雾霾、散射照明），
  // 不是原始的云层并集 —— 整层阴天时 sum 可能不低，但实际 V≈0（审查 P2）。
  const noBurnAtAll = timeline.peakVividness < 0.05;

  // ── 环报告 ──
  //
  // 与主评分**同源**（审查 P0-1）：每环的得分与透过率直接取自峰值帧
  // 逐层评估时算好的「该环自己的光路」（layer.ringScores），不再另起
  // 一条简化评分。上一版这里有两个可见 bug：
  //  · score 用 `Σ quality×lit` 再 clamp 到 1 → 每环都是 100%，无分辨力
  //  · transmittance 用 exp(−(τ_total − τ_here)) → 0km 处读 0.00，即
  //    「本地一点光都到不了」，与预报的大烧自相矛盾
  //
  // 与主评分的差异仅在合成方式：主评分按角色并集合成「整片天空」，
  // 环报告要回答「这一环单独看有多好」，所以按角色权重求和后归一。
  const repLevel = peakSnap.representativeLevel;
  const repLayer = peakSnap.layers.find((l) => l.key === repLevel) ?? goldenLayerRep;
  const repHeightM = peakSnap.profile.rings[0]?.heightM[repLevel] ?? peakSnap.profile.local.heightM[repLevel];

  const rings: RingReport[] = dataset.rings.map((r, i) => {
    const prof = peakSnap.profile.rings.find((p) => p.ringKm === r.ringKm);
    const coverTotal = prof ? Math.max(...LEVEL_KEYS.map((k) => prof.cover[k])) : 0;
    const terr = bundle.terrain[i]?.elevationM ?? 0;
    // 显示用：主导活跃层光路在该环距离上的几何高度（无活跃层时回退 600hPa）
    const rayAtRep = rayHeightM(repHeightM, peak.altitudeDeg, r.ringKm);

    let score = 0;
    if (prof) {
      let ringUnion = 0;
      for (const role of ['golden', 'high', 'mid', 'low'] as Role[]) {
        const roleItems: Array<{ cover01: number; heightKm: number }> = [];
        for (const l of peakSnap.layers) {
          if (l.role !== role) continue;
          const rs = l.ringScores[i];
          if (!rs || rs.ringKm !== r.ringKm) continue;
          roleItems.push({
            cover01: clamp(rs.score, 0, 1),
            heightKm: (prof.heightM[l.key] ?? l.heightM) / 1000,
          });
        }
        if (!roleItems.length) continue;
        const combined = roleItems.length === 1 ? roleItems[0].cover01 : combinedCloudCover(roleItems);
        ringUnion += ROLE_WEIGHT[role] * combined;
      }
      score = clamp(ringUnion / ROLE_UNION_NORM, 0, 1);
    }

    // 环报告阻断状态与透过率与主导活跃层对齐（无活跃层时回退 600hPa）
    const repRs = repLayer.ringScores[i];
    const blocked = repRs?.ringKm === r.ringKm ? repRs.terrainBlocked : false;
    const transmittance =
      repRs && repRs.ringKm === r.ringKm && !blocked
        ? repRs.transmittance
        : 0;

    return {
      ringKm: r.ringKm,
      point: r.point,
      cloudCoverTotal: coverTotal * 100,
      transmittance,
      terrainBlocked: blocked,
      terrainElevationM: terr,
      rayHeightM: rayAtRep,
      precipitation: prof?.sample?.precipitation ?? 0,
      score,
    };
  });

  // 无环数据时（上游 API 完全失败）不能让 reduce 拿到 undefined 初值
  const bestRing: RingReport = rings.length
    ? rings.reduce((b, r) => (r.score > b.score ? r : b), rings[0])
    : {
        ringKm: 0,
        point,
        cloudCoverTotal: 0,
        transmittance: 0,
        terrainBlocked: false,
        terrainElevationM: groundM,
        rayHeightM: 0,
        precipitation: 0,
        score: 0,
      };

  // ── 多模型对照 ──
  const compare = (input.compareModels ?? (['ecmwf', 'gfs', 'icon'] as ModelId[])).filter((m) => bundle.models[m]);
  const cloudCoverageOf = (model: ModelId): number => {
    const rings = bundle.models[model]?.rings ?? [];
    if (!rings.length) return 0;
    // 逐环归一，缺失环计零，避免单个环的密集采样掩盖其他环缺测。
    let sum = 0;
    for (const ring of rings) {
      let valid = 0;
      let total = 0;
      for (const sample of ring.samples) {
        if (Math.abs(sample.timeMs - eventMs) > 90 * 60000) continue;
        for (const k of LEVEL_KEYS) {
          total++;
          if ((sample.cloudValid?.[k] ?? true) && Number.isFinite(sample.cloud[k])) valid++;
        }
      }
      if (total) sum += valid / total;
    }
    return sum / rings.length;
  };

  // **每个模型必须用自己那份剖面算否决条件**。上一版对所有模型都复用主源的
  // `lowLock / fogLock / overcastLock / wallFactor`，于是"ECMWF 报晴、GFS 报整层阴天"
  // 这种最需要交叉验证的情形下，切换主源会让所有模型的峰值整体平移：
  // 实测同一份数据 GFS 从 0.33 掉到 0.003（差 100 倍），而 MultiModelCard
  // 的设计意图正是让用户点击主源来对比 —— 这个功能因此自相矛盾。
  const modelPeaks = compare.map((m) => {
    if (m === primaryModel) {
      return {
        model: m,
        label: bundle.models[m].label,
        peakVividness: timeline.peakVividness,
        peakScore: timeline.peakScore,
        series: series.map((s) => s.vividness),
      };
    }
    const cot = cotFactorFor(m);
    const vals = grid.samples.map((s) => {
      const snap = evaluateSnapshot(bundle, m, terrainM, s.timeMs, s.altitudeDeg, observerMslM, ozoneDu, ozoneMeasured, s.azimuthDeg, cot);
      const g = snap.guards;
      return vividnessOf(snap, s.stage, {
        lowLock: g.lowLock,
        fogLock: g.fogLock,
        hazeLock: g.hazeLock,
        overcastLock: g.overcastLock,
        thickDeckLock: g.thickDeckLock,
        deepConvection: g.deepConvection,
        guardPenalty: g.guardPenalty,
        cloudSeaBonus: g.cloudSeaActive ? 0.16 * g.cloudSeaLowCover : 0,
        terrainFactor: snap.terrainFactor,
        wallFactor: snap.wall.factor,
      }, input.vividnessScale);
    });
    const pk = vals.length ? Math.max(...vals) : 0;
    return {
      model: m,
      label: bundle.models[m].label,
      peakVividness: pk,
      peakScore: scoreOf(pk),
      series: vals,
    };
  }).filter((m) => cloudCoverageOf(m.model) > 0);

  const comparablePeaks = modelPeaks.filter((m) => cloudCoverageOf(m.model) >= 0.5);
  const hasAgreement = comparablePeaks.length >= 2;
  const peaks = comparablePeaks.map((m) => m.peakVividness);
  const spread = hasAgreement ? Math.max(...peaks) - Math.min(...peaks) : 0;
  // 用固定参考尺度（0.55 鲜艳度单位）而非均值归一：
  // 均值接近 0 时（各源都说无烧）不该被判成「100% 分歧」。
  // 至少两个云量完整度合格的模型才能谈“一致”；单模型是中性未知，
  // 无可比较模型则是 0，绝不能回退到缺测模型的峰值制造一致性。
  const disagreement = hasAgreement ? clamp(spread / (spread + 0.55), 0, 0.95) : 0;
  const agreement = hasAgreement ? 1 - disagreement : comparablePeaks.length === 1 ? 0.5 : 0;

  // 数据完整度按变量有效样本计算；0% 云量有效，明确缺测无效。
  const completeness = (() => {
    let ringCount = 0;
    let ringsWithSamples = 0;
    let cloudValid = 0;
    let cloudTotal = 0;
    let heightValid = 0;
    let heightTotal = 0;
    let hasHeightValidity = false;
    for (const m of [primaryModel]) {
      const ds = bundle.models[m];
      if (!ds.rings.length) continue;
      for (const ring of ds.rings) {
        ringCount++;
        const eventSamples = ring.samples.filter((sample) => Math.abs(sample.timeMs - eventMs) <= 90 * 60000);
        if (eventSamples.length > 0) ringsWithSamples++;
        for (const sample of eventSamples) {
          for (const k of LEVEL_KEYS) {
            cloudTotal++;
            if ((sample.cloudValid?.[k] ?? true) && Number.isFinite(sample.cloud[k])) cloudValid++;
            if (sample.levelHeightValid) {
              hasHeightValidity = true;
              heightTotal++;
              if (sample.levelHeightValid[k]) heightValid++;
            }
          }
        }
      }
    }
    const primaryCloudCoverage = cloudCoverageOf(primaryModel);
    if (!ringCount || primaryCloudCoverage <= 0) return 0;
    const ringCoverage = ringsWithSamples / ringCount;
    const cloudCoverage = cloudTotal ? cloudValid / cloudTotal : 0;
    const heightCoverage = hasHeightValidity && heightTotal
      ? heightValid / heightTotal
      : bundle.gphAvailable === false
        ? 0
        : bundle.gphAvailable === true
          ? 1
          : 0.7;
    const aerOk = peakSnap.aer.aerosolAvailable ? 1 : 0;
    const visOk =
      peakSnap.profile.local.visibilityM > 0 &&
      peakSnap.profile.local.scalarSources.visibilityM === primaryModel
        ? 1
        : 0;
    const terrainOk =
      bundle.terrainAvailable === true
        ? 1
        : bundle.terrainAvailable === false
          ? 0
          : bundle.terrain.length > 0
            ? 1
            : 0;
    return clamp(
      0.20 * ringCoverage +
        0.25 * cloudCoverage +
        0.18 * heightCoverage +
        0.17 * aerOk +
        0.12 * visOk +
        0.08 * terrainOk,
      0,
      1,
    );
  })();

  const primaryComparable = cloudCoverageOf(primaryModel) >= 0.5;
  const modelCoverage = compare.length > 1 && primaryComparable
    ? clamp((comparablePeaks.length - 1) / (compare.length - 1), 0, 1)
    : 0;
  const crossValidationFactor = 0.65 + 0.35 * modelCoverage;
  const agreementFactor = hasAgreement ? 1 - 0.55 * disagreement : 1;
  const uncertainty = clamp(
    disagreement * 0.8 + (1 - completeness) * 0.6 + (1 - modelCoverage) * 0.35,
    0,
    0.95,
  );
  const confidence = clamp(completeness * crossValidationFactor * agreementFactor, 0, 0.97);

  // ── 丁达尔 ──
  // 丁达尔需要「有云可挡、也有缝可透」：中云 10%~70% 的过渡带最理想。
  // 用近场 + 代表性环的较大值，避免只有头顶无云时被误判为 0。
  // ── 丁达尔 ──
  // 丁达尔需要「有云可挡、也有缝可透」：中云 10%~70% 的过渡带最理想。
  // 用近场 + 代表性环的较大值，避免只有头顶无云时被误判为 0。
  //
  // 这里的低云覆盖率取**峰值帧**的（逐帧 guards 已算好），不是 eventMs 的。
  const peakLowCover = peakGuards.cloudSeaLowCover;
  const midCover = Math.max(peakSnap.profile.local.cover['700'], midLayerRep * 0.75);
  const gapPotential = smoothstep(0.08, 0.28, midCover) * (1 - smoothstep(0.6, 0.88, midCover));
  const godRay = clamp(
    gapPotential *
      (0.42 + 0.58 * Math.max(peakSnap.profile.local.cover['400'], 0)) *
      (1 - smoothstep(0.4, 0.85, peakLowCover)) *
      peakSnap.spectral.hazePenalty *
      (peakSnap.profile.local.precipitation > 0.5 ? 0.35 : 1),
    0,
    0.95,
  );

  const grade = gradeOf(timeline.peakVividness);

  // ── 双头估计 ──
  //
  // 单头输出的结构性缺陷：把"会不会烧"与"烧多大"压进一个连续值再切档，
  // 会让「高概率小烧」和「低概率大烧」得到同样的分数，而它们对摄影决策
  // 完全不是一回事（前者值得去等，后者值得带长焦赌一把）。
  //
  // · burnProbability 由**稳健成分**给出：只看最可靠的那一层（黄金层或高云）
  //   是否"质量×受光×透过"三者同时成立，再过一条逻辑斯蒂曲线。
  //   故意不放大峰值细节 —— 峰值越极端，样本外越不可靠。
  // · gradeIfBurn 由**峰值强度**给出，与概率解耦。
  //
  // 两者都是**未校准**的（calibration=0），因为项目目前没有实测标签集。
  // 接上标签后（见 tools/validate.ts）应改为拟合值并填 calibration。
  //
  // P(burn) 的自变量必须是**整条链路**的结果，不能只看云层 ——
  // 上一版只用「最优层的 质量×受光×透过×可见」，于是整层阴天和重霾都给
  // 100%（云幕本身"质量"很高，但根本没有光），与结论完全相反。
  //
  // 用归一化峰值鲜艳度 `vNorm = peakVividness / VIVIDNESS_KNEE` 做自变量：
  //   · 它已经包含 veto、雾霾惩罚、散射照明、并集合成
  //   · 逻辑斯蒂中心取 0.42，斜率 0.17
  //
  // **实际曲线（第七轮核对，与上一版注释不符）**：
  //   V=0.03 → 10.4%   V=0.05 → 12.6%   V=0.2 → 41.8%   V=0.5 → 94.7%
  // 上一版注释写的是「V<0.05 概率 <5%，V≈0.2 概率 ~35%，V>0.5 概率 >75%」——
  // 那组数字对应 center=0.56 / slope=0.32，与实际代码差 1.2–2.7 倍。
  // 这里如实记录实测值；接线校准（tools/validate.ts 拟合出的系数）之前，
  // `dual.calibration` 必须保持 0，UI 也要标明这是未校准估计。
  const VIVIDNESS_KNEE = 0.55;
  const vNorm = clamp(timeline.peakVividness / VIVIDNESS_KNEE, 0, 1.6);
  let burnProbability = 1 / (1 + Math.exp(-(vNorm - 0.42) / 0.17));
  // 基于连续守卫总惩罚柔和缩放，消除 veto.active 阈值处的二次硬乘断崖
  const totalGuardPenalty = clamp(
    peakGuards.guardPenalty * peakSnap.terrainFactor * peakSnap.wall.factor,
    0,
    1,
  );
  burnProbability *= 0.45 + 0.55 * totalGuardPenalty;
  burnProbability = clamp(burnProbability, 0.005, 0.97);

  const gradeIfBurn = clamp(timeline.peakVividness, 0, 1.6);
  const advisory: 'none' | 'watch' | 'go' =
    burnProbability >= 0.6 ? 'go' : burnProbability >= 0.3 ? 'watch' : 'none';
  const meanHue = weightedCircularHue(snapshots, series);

  // `noBurnAtAll` 是"没有任何云幕被点亮"，不等于"天空无云"。
  // 上一版把它当作 `clearSky` 传给 buildTactical，于是整层阴天（V≈0）
  // 会被建议"全天几乎无云，只有天边余晖渐变；用渐变镜平衡曝光" —— 文案与天气相反。
  const trueClearSky = peakSnap.profile.clearSky;

  const tactical = buildTactical({
    bestRingKm: bestRing.ringKm,
    goldenCover: goldenLayerRep.cover,
    highCover: highLayerRep,
    lowCover: peakLowCover,
    clearSky: trueClearSky,
    noBurn: noBurnAtAll,
    spectral: peakSnap.spectral,
    grade: grade.key,
    sunAzimuth: grid.eventAzimuthDeg,
    godRay,
  });

  return {
    vividness: timeline.peakVividness,
    dual: { burnProbability, gradeIfBurn, advisory, calibration: 0 },
    score: timeline.peakScore,
    grade: grade.key,
    gradeLabel: grade.label,
    gradeEn: grade.en,
    confidence,
    uncertainty,
    modelDisagreement: disagreement,
    completeness,
    primaryCompleteness: completeness,
    modelCoverage,
    modelAgreement: agreement,

    eventMs,
    mode: input.mode,
    sunAltitudeDeg: peak.altitudeDeg,
    sunAzimuthDeg: grid.eventAzimuthDeg,
    observerHeightM: observerMslM,
    observerAglM: Math.max(observerHeightM, 0),
    groundElevationM: groundM,
    cloudBaseM: peakSnap.profile.cloudBaseM ?? 0,
    cloudTopM: peakSnap.profile.cloudTopM ?? 0,

    layers,
    rings,
    spectral: peakSnap.spectral,
    veto,
    cloudSeaReversal: peakGuards.cloudSeaActive,
    cloudSeaBonus: peakGuards.cloudSeaActive
      ? 0.16 * peakGuards.cloudSeaLowCover * peak.stage * peakSnap.spectral.saturationGain
      : 0,

    timeline,
    series,
    modelPeaks,

    tactical,
    theme: skyTheme(peakSnap.spectral, grade.key, meanHue),

    eventExists: input.eventExists ?? true,
    generatedAt: Date.now(),
    primaryModel,
    timezoneOffsetSeconds: input.timezoneOffsetSeconds,
    timezone: input.timezone,
    locationLabel: input.locationLabel,
    point,
    daily: input.daily,
    debug: {
      stageWeight: peak.stage,
      ringScores: rings.map((r) => r.score),
      /** 主源的整场 COT 标定乘子 —— 截面图必须与主评分同源（审查 P1） */
      cotFactor: primaryCot,
      radiativeGeometry: peakSnap.radiativeGeometry,
      spectrum: sampleSpectrum(
        peakSnap.radiativeGeometry,
        Array.from({ length: 41 }, (_, i) => 380 + (i / 40) * 400),
      ),
      layerDebug: peakSnap.layers.map((l) => ({
        key: l.key,
        cover: l.cover * 100,
        quality: l.quality,
        transmittance: l.transmittance,
        pathOpticalDepth: l.opticalDepth,
        pathKm: l.pathKm,
        bestRingKm: l.bestRingKm,
      })),
    },
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// Canvas / 图表辅助
// ═══════════════════════════════════════════════════════════════════════════

export interface CrossSection {
  profile: VerticalProfile;
  targetLevel: LevelKey;
  targetHeightM: number;
  ray: RayMarchResult;
  levels: Array<{ key: LevelKey; label: string; heightM: number; cover: number; role: Role; lit: number }>;
  stations: Array<RayStation & { bands: Array<{ key: LevelKey; heightM: number; cover: number; role: Role; lit: number }> }>;
  sunAltitudeDeg: number;
  shadowHeightM: number;
  /** 观测者海拔 MSL (m) = 地面 DEM + AGL */
  observerMslM: number;
  /** 与主评分同源的物理参数（审查 P1：截面图不能再用缺省值重算） */
  debug: { cotFactor: number };
}

/**
 * 生成某一时刻的光路截面（Canvas 绘制的唯一数据源）。
 *
 * @param observerAglM 机位离地高度 AGL (m)；内部会加上地面 DEM 换算成 MSL
 */
export function buildCrossSection(
  bundle: ForecastBundle,
  model: ModelId,
  timeMs: number,
  sunAltitudeDeg: number,
  observerAglM: number,
  targetLevel: LevelKey = '600',
  /** 与主评分同源的物理参数：整场 COT 乘子与太阳方位（平流修正） */
  opts: { cotFactor?: number; sightAzimuthDeg?: number; aod?: number; visibilityM?: number } = {},
): CrossSection {
  const groundM = Number.isFinite(bundle.localElevationM) ? Math.max(bundle.localElevationM, 0) : 0;
  const observerMslM = groundM + Math.max(observerAglM, 0);
  const profile = parseVerticalCloudProfile(bundle, model, timeMs, observerMslM, opts.sightAzimuthDeg);
  const target = profile.rings[0]?.heightM[targetLevel] ?? profile.local.heightM[targetLevel];
  const terrainM = bundle.terrain.map((t) => t.elevationM);
  const ray = rayMarchingTransmittance(target, sunAltitudeDeg, profile.rings, terrainM, {
    cotFactor: opts.cotFactor,
    refLevel: targetLevel,
  });
  const visM = opts.visibilityM ?? profile.local.visibilityM;

  const levels = LEVEL_KEYS.map((k) => {
    const h = profile.local.heightM[k];
    const litBase = cloudLitFactor(h, sunAltitudeDeg, ROLE_OF(k));
    const lit =
      opts.aod != null
        ? litBase * aerosolImmersionFactor(Math.max(h - groundM, 0), opts.aod, visM)
        : litBase;
    return {
      key: k,
      label: LEVEL_BY_KEY[k].label,
      heightM: h,
      cover: profile.local.cover[k],
      role: ROLE_OF(k),
      lit,
    };
  });

  return {
    profile,
    targetLevel,
    targetHeightM: target,
    ray,
    levels,
    stations: ray.stations.map((s) => ({
      ...s,
      bands: LEVEL_KEYS.map((k) => {
        const p = profile.rings.find((r) => r.ringKm === s.ringKm);
        const h = p?.heightM[k] ?? LEVEL_BY_KEY[k].nominalM;
        const ringAlphaGeo = localSunAltGeoDeg(sunAltitudeDeg, s.ringKm);
        const litBase = cloudLitFactor(h, ringAlphaGeo, ROLE_OF(k));
        const lit =
          opts.aod != null
            ? litBase * aerosolImmersionFactor(Math.max(h - Math.max(s.terrainM, 0), 0), opts.aod, visM)
            : litBase;
        return {
          key: k,
          heightM: h,
          cover: p?.cover[k] ?? 0,
          role: ROLE_OF(k),
          lit,
        };
      }),
    })),
    sunAltitudeDeg,
    shadowHeightM: earthShadowHeightM(sunAltitudeDeg),
    observerMslM,
    debug: { cotFactor: opts.cotFactor ?? 1 },
  };
}

export function localClock(utcMs: number, tzOffsetSeconds: number): string {
  return formatClock(utcMs, tzOffsetSeconds);
}

export function computeDailyEvents(utcDayStartMs: number, lat: number, lon: number) {
  const localMidnightUtcMs = utcDayStartMs - Math.round(lon / 15) * 3600_000;
  return {
    sunriseMs: sunEvent(localMidnightUtcMs, lat, lon, 'sunrise'),
    sunsetMs: sunEvent(localMidnightUtcMs, lat, lon, 'sunset'),
  };
}

export { PRESSURE_LEVELS, LEVEL_BY_KEY, RING_KM };
