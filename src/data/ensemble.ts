/**
 * 集合预报接入 —— 用 50 个 ECMWF 成员算「烧」的概率
 * ===========================================================================
 * 这是本项目唯一**真正统计意义上**的概率来源。
 *
 * 实现要点：
 *  · 只取近场 3 环（0/30/80km）
 *  · 只取 6 个标量（低/中/高云量、直射、散射、降水）
 *  · 每个成员跑一套轻量评分，保留最关键的四个乘子：
 *    云幕质量 × 受光 × 有效照明 × 近场权重
 *  · 最终概率 = 成员中"轻量分 ≥ 小烧门槛"的比例
 *
 * 失败时**必须返回 null**，让上层退回确定性估计 —— 绝不能因为集合请求挂了
 * 就给出一个看起来正常的假概率。
 */

import { clamp } from '../engine/astro';
import { LEVEL_BY_KEY, RING_KM, timelineBounds } from '../engine/constants';
import { CLOUD_OVERLAP_DECORR_KM, cloudLitFactor } from '../engine/optics';
import type { SunMode } from '../engine/types';

const ENSEMBLE_BASE = 'https://ensemble-api.open-meteo.com/v1/ensemble';
const ENSEMBLE_TIMEOUT_MS = 15_000;

/** 近场三环的加权系数（0km 0.6 / 30km 0.28 / 80km 0.12） */
const RING_W = [0.6, 0.28, 0.12] as const;

/**
 * **调用成本（实测，极其重要）**
 *
 * 一次「3 环 × 6 变量 × 50 成员」的请求会被计费 **91.8 个配额单位**
 * （`x-ratelimit-cost: 91.8`），而免费额度是 **600 单位/分钟** ——
 * 也就是**每分钟只能发起约 6 次集合请求**。
 */
const ENS_CACHE_PREFIX = 'aetherglow:ens:v2:';
const ENS_CACHE_TTL_MS = 30 * 60 * 1000;
const ensInflight = new Map<string, Promise<EnsembleProbability | null>>();

/** 最近一次观察到的剩余配额（跨请求共享）。用尽后暂停集合请求，保护主预测。 */
let quotaRemaining = Infinity;
let quotaResetAt = 0;
/** 进入冷却的时间戳（429 后） */
let cooldownUntil = 0;

/** 显式判空的数字响应头读取，避免 CORS 未暴露头时 `Number(null) === 0` */
function readHeaderNum(headers: Headers, name: string): number | null {
  const raw = headers.get(name);
  if (raw == null || raw.trim() === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

/**
 * 带超时的 fetch（兼容 Node 18 与浏览器）。
 * 始终使用本地 AbortController 实施超时中止（若传入外部 signal 则一并转发）。
 */
async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<Response> {
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  const ac = new AbortController();
  let timedOut = false;
  const onAbort = () => ac.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    ac.abort();
  }, timeoutMs);
  try {
    return await fetch(url, { ...init, signal: ac.signal });
  } catch (err) {
    if (timedOut && !signal?.aborted) {
      throw new Error(`Ensemble timeout (>${timeoutMs}ms)`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

/**
 * 是否应该跳过集合请求。
 *
 * 保护主预测：剩余额度不足 1.2 倍单次成本、或处于冷却期时，直接跳过集合。
 */
function shouldSkipEnsemble(): boolean {
  const now = Date.now();
  if (now < cooldownUntil) return true;
  if (now > quotaResetAt) return false; // 窗口已过，额度应已恢复
  return quotaRemaining < ENSEMBLE_QUOTA_COST * 1.2;
}

/**
 * 单次集合请求的配额成本（实测：3 环 × 50 成员 = **91.8** 单位，主要随环数 × 成员数扩展）
 */
export const ENSEMBLE_QUOTA_COST = 91.8;
/** 成本模型系数（实测拟合） */
export const ENSEMBLE_COST_COEFF = 0.102;

/**
 * 集合预报的**历史窗口只有约 3 天**。
 * 超过 ~3 天前的历史日期集合 API 返回全 null，直接拦截以避免白烧 91.8 配额单位。
 */
export const ENSEMBLE_HISTORY_DAYS = 3;
/** Open-Meteo 免费额度（单位/分钟） */
export const ENSEMBLE_QUOTA_PER_MIN = 600;

/**
 * 配额耗尽的处理契约：
 *  · 成本主要由环数 × 成员数决定（3 环 × 50 成员 ≈ 91.8）
 *  · 绝不能把集合请求放在主流程的关键路径上（异步追加）
 *  · 429 时不重试，进入冷却期
 *  · 缓存 TTL 30 分钟
 */
export const ENSEMBLE_COST_BY_RINGS_MEMBERS = 'cost ≈ rings × members';

/** 集合只需要这几个标量 */
const ENS_HOURLY = [
  'cloud_cover_low',
  'cloud_cover_mid',
  'cloud_cover_high',
  'direct_radiation',
  'diffuse_radiation',
  'precipitation',
] as const;

/** 近场环（km）—— 只用前 3 个 */
const ENS_RINGS = RING_KM.slice(0, 3);

export interface EnsembleProbability {
  /** 成员中"能烧"的比例 0~1 */
  probability: number;
  /** 参与统计的成员数 */
  members: number;
  /** 各成员峰值轻量分的分位数（用于 UI 展示不确定性区间） */
  p10: number;
  p50: number;
  p90: number;
  /** 数据来源说明 */
  source: 'ecmwf-ensemble' | 'gfs-ensemble';
  /**
   * 各成员"最亮时刻"相对事件时刻的分钟偏移分布（p10/p50/p90）。
   * 全体晴空时三者均为 NaN，UI 应隐藏该行。
   */
  peakOffsetP10: number;
  peakOffsetP50: number;
  peakOffsetP90: number;
}

interface EnsHourly {
  time: Array<string | number>;
  [key: string]: Array<number | null> | Array<string | number>;
}

/** 规范化从缓存读回的 EnsembleProbability（恢复 JSON 序列化为 null 的 NaN 偏移量） */
function normalizeEnsemble(v: EnsembleProbability): EnsembleProbability {
  const norm = (x: unknown): number =>
    typeof x === 'number' && Number.isFinite(x) ? x : Number.NaN;
  return {
    ...v,
    peakOffsetP10: norm(v.peakOffsetP10),
    peakOffsetP50: norm(v.peakOffsetP50),
    peakOffsetP90: norm(v.peakOffsetP90),
  };
}

/** 把 `2026-11-04T17:00` 按指定偏移解析成 UTC ms（兼容 unixtime 数字） */
function isoToUtcMs(raw: string | number, offsetSeconds: number): number {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw * 1000 : Number.NaN;
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(raw);
  if (!m) return Number.NaN;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) - offsetSeconds * 1000;
}

/** 分段线性插值（与引擎一致，避免引入依赖） */
function interp(xs: number[], ys: number[], x: number): number {
  if (!xs.length || x < xs[0] || x > xs[xs.length - 1]) return Number.NaN;
  if (x <= xs[0]) return ys[0];
  if (x >= xs[xs.length - 1]) return ys[ys.length - 1];
  let lo = 0;
  let hi = xs.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (xs[mid] <= x) lo = mid;
    else hi = mid;
  }
  if (xs[lo] === x) return ys[lo];
  const span = xs[hi] - xs[lo];
  if (span <= 0) return ys[lo];
  return ys[lo] + ((x - xs[lo]) / span) * (ys[hi] - ys[lo]);
}

/** R-7 线性插值分位数 */
function quantileR7(sorted: number[], p: number): number {
  if (!sorted.length) return Number.NaN;
  const idx = p * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return lo === hi ? sorted[lo] : sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

/** 云量偏好：薄云可满铺、厚云需缝隙。与主引擎的 ROLE_OPTIMUM_* 同源但更简化。 */
function deckQuality(cover01: number, role: 'low' | 'mid' | 'golden' | 'high'): number {
  const c = clamp(cover01, 0, 1);
  if (c <= 0.03) return 0;
  const optimum = role === 'low' ? 0.20 : role === 'mid' ? 0.42 : role === 'golden' ? 0.55 : 0.72;
  const sigma = role === 'low' ? 0.22 : role === 'mid' ? 0.26 : role === 'golden' ? 0.30 : 0.32;
  const pref = Math.exp(-0.5 * Math.pow((c - optimum) / sigma, 2));
  const presence = Math.min(1, Math.max(0, (c - 0.03) / 0.09));
  return clamp(presence * pref, 0, 1);
}

/** 各角色对"能烧"的权重（只用近场三环，简化为单环叠加） */
const ENS_ROLE_WEIGHT = { low: 0.10, mid: 0.24, golden: 0.66, high: 0.46 } as const;

/**
 * 单个成员的轻量评分。返回 0~1.3 的"能烧程度"。
 */
export function memberScore(
  low: number,
  mid: number,
  high: number,
  golden: number,
  direct: number,
  diffuse: number,
  precip: number,
  altDeg: number,
): number {
  const litLow = cloudLitFactor(LEVEL_BY_KEY['850'].nominalM, altDeg, 'low');
  const litMid = cloudLitFactor(LEVEL_BY_KEY['700'].nominalM, altDeg, 'mid');
  const litGolden = cloudLitFactor(LEVEL_BY_KEY['600'].nominalM, altDeg, 'golden');
  const litHigh = cloudLitFactor(LEVEL_BY_KEY['300'].nominalM, altDeg, 'high');

  // 该层「被点亮且看得见的那部分天空占比」
  const sLow = deckQuality(low, 'low') * litLow;
  const sMid = deckQuality(mid, 'mid') * litMid;
  const sGolden = deckQuality(golden, 'golden') * litGolden;
  const sHigh = deckQuality(high, 'high') * litHigh;

  // 角色内指数-随机重叠（与主引擎 `combinedCloudCover` 同源）
  const errOverlap = (a: number, b: number, dzKm: number): number => {
    const alpha = Math.exp(-Math.max(dzKm, 0) / CLOUD_OVERLAP_DECORR_KM);
    return alpha * Math.max(a, b) + (1 - alpha) * (a + b - a * b);
  };
  let sum = 0;
  sum += ENS_ROLE_WEIGHT.golden * errOverlap(sGolden, sGolden * 0.85, 1.3);
  sum += ENS_ROLE_WEIGHT.high * errOverlap(errOverlap(sHigh, sHigh * 0.9, 1.7), sHigh * 0.8, 2.6);
  sum += ENS_ROLE_WEIGHT.mid * sMid;
  sum += ENS_ROLE_WEIGHT.low * sLow;
  // 与主引擎同一归一化分母
  sum /= 1.25;

  // ── 否决判据（阈值与 frameGuardsOf 完全一致）──
  const overcast = mid > 0.85 && golden > 0.8 && high > 0.85;
  if (overcast) sum *= 0.26;
  else if (low > 0.8) sum *= 0.3;

  // 直射/散射比
  const beamTotal = direct + diffuse;
  const directShare = beamTotal > 5 ? clamp(direct / beamTotal, 0, 1) : 0.5;
  const beamFactor = 0.8 + 0.4 * directShare;

  // 降水扣分
  const rainPenalty = precip > 0.5 ? Math.max(0.25, 1 - precip * 0.35) : 1;

  return clamp(sum * beamFactor * rainPenalty, 0, 1.3);
}

export interface EnsembleOptions {
  point: { lat: number; lon: number };
  eventMs: number;
  mode: SunMode;
  /** 太阳高度角随时间变化的采样函数（由调用方提供，避免重复实现天文算法） */
  altitudeAt: (timeMs: number) => number;
  tzOffsetSeconds: number;
  /** 事件时刻的太阳方位角（度） */
  azimuthDeg: number;
  /** 采样步长（分钟），默认 10 */
  stepMin?: number;
  /** 强制忽略本地缓存 */
  force?: boolean;
}

/**
 * 拉取集合预报并计算「烧」的概率。
 *
 * @returns 概率与分位数；任何失败（网络、解析、成员全空、超出历史/预报窗口）都返回 null。
 */
export async function fetchEnsembleProbability(
  opts: EnsembleOptions,
  signal?: AbortSignal,
): Promise<EnsembleProbability | null> {
  const { point, eventMs, mode, force } = opts;
  if (!Number.isFinite(eventMs)) return null;

  const step = opts.stepMin ?? 10;
  if (!Number.isInteger(step) || step < 1 || step > 60) return null;
  const cacheKey = `${ENS_CACHE_PREFIX}${point.lat.toFixed(4)}|${point.lon.toFixed(4)}|${mode}|${eventMs}|${step}|${opts.azimuthDeg}`;
  if (!force) {
    try {
      const raw = localStorage.getItem(cacheKey);
      if (raw) {
        const parsed = JSON.parse(raw) as { t: number; v: EnsembleProbability };
        if (parsed && typeof parsed.t === 'number' && parsed.v && Date.now() - parsed.t < ENS_CACHE_TTL_MS) {
          return normalizeEnsemble(parsed.v);
        }
        localStorage.removeItem(cacheKey);
      }
    } catch {
      /* 无缓存也能跑 */
    }
  }

  // 可取消调用或强制刷新不共享 in-flight Promise
  const shared = !signal && !force;
  const existing = shared ? ensInflight.get(cacheKey) : undefined;
  if (existing) return existing;

  const task = (async (): Promise<EnsembleProbability | null> => {
    const result = await fetchEnsembleProbabilityUncached(opts, signal);
    if (result) {
      try {
        localStorage.setItem(cacheKey, JSON.stringify({ t: Date.now(), v: result }));
      } catch {
        /* 配额溢出：放弃缓存 */
      }
    }
    return result;
  })();
  if (shared) ensInflight.set(cacheKey, task);
  try {
    return await task;
  } finally {
    if (shared && ensInflight.get(cacheKey) === task) ensInflight.delete(cacheKey);
  }
}

async function fetchEnsembleProbabilityUncached(
  opts: EnsembleOptions,
  signal?: AbortSignal,
): Promise<EnsembleProbability | null> {
  const { point, eventMs, altitudeAt, tzOffsetSeconds } = opts;
  if (!Number.isFinite(eventMs)) return null;
  const now = Date.now();
  const dayMs = 86400000;
  if (now - eventMs > ENSEMBLE_HISTORY_DAYS * dayMs) return null;
  if (eventMs - now > 15 * dayMs) return null;
  if (shouldSkipEnsemble()) return null;

  const stepMin = opts.stepMin ?? 10;

  // 集合 API 日期窗（事件时刻 ±1 天，endDate 钳制至今天 +15 天）
  const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
  const startDate = iso(eventMs - dayMs);
  const maxEndDate = iso(now + 15 * dayMs);
  const rawEndDate = iso(eventMs + dayMs);
  const endDate = rawEndDate > maxEndDate ? maxEndDate : rawEndDate;

  // 球面大圆铺近场环
  const D = Math.PI / 180;
  const dest = (lat1: number, lon1: number, brg: number, distKm: number) => {
    const d = distKm / 6371.0088;
    const br = brg * D;
    const p1 = lat1 * D;
    const l1 = lon1 * D;
    const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(br));
    const l2 =
      l1 +
      Math.atan2(Math.sin(br) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
    return [p2 / D, ((l2 / D + 540) % 360) - 180] as const;
  };

  const azimuth = Number.isFinite(opts.azimuthDeg) ? opts.azimuthDeg : 250;
  const pts = ENS_RINGS.map((d) => (d === 0 ? ([point.lat, point.lon] as const) : dest(point.lat, point.lon, azimuth, d)));

  const q = new URLSearchParams({
    latitude: pts.map((p) => p[0].toFixed(4)).join(','),
    longitude: pts.map((p) => p[1].toFixed(4)).join(','),
    hourly: ENS_HOURLY.join(','),
    models: 'ecmwf_ifs025',
    start_date: startDate,
    end_date: endDate,
    timezone: 'auto',
    timeformat: 'unixtime',
  });

  let raw: unknown;
  try {
    const res = await fetchWithTimeout(
      `${ENSEMBLE_BASE}?${q}`,
      { headers: { Accept: 'application/json' } },
      ENSEMBLE_TIMEOUT_MS,
      signal,
    );

    // 使用 readHeaderNum 避免 CORS 环境下 Number(null) === 0 误判
    const remain = readHeaderNum(res.headers, 'x-ratelimit-remaining');
    const reset = readHeaderNum(res.headers, 'x-ratelimit-reset');
    if (remain != null) quotaRemaining = remain;
    if (reset != null && reset > 0) {
      quotaResetAt = reset > 1e12 ? reset : reset * 1000;
    } else if (remain != null) {
      quotaResetAt = Date.now() + 60_000;
    }

    if (!res.ok) {
      if (res.status === 429) {
        cooldownUntil = Date.now() + 65_000;
        quotaRemaining = 0;
      }
      return null;
    }
    raw = await res.json();
  } catch {
    return null;
  }

  const arr = Array.isArray(raw) ? raw : [raw];
  const first = arr[0] as { hourly?: EnsHourly; utc_offset_seconds?: number } | undefined;
  const hourly = first?.hourly;
  if (!hourly || !Array.isArray(hourly.time)) return null;

  const offset = Number.isFinite(first?.utc_offset_seconds) ? (first!.utc_offset_seconds as number) : tzOffsetSeconds;

  // 解析每个环的有效 (timestamp, rawIndex) 对，保证时间轴与变量序列严格同索引对应
  const extractRingTimeAxis = (
    h: EnsHourly | undefined,
    off: number,
  ): { times: number[]; indices: number[] } | null => {
    if (!h || !Array.isArray(h.time)) return null;
    const ts: number[] = [];
    const idx: number[] = [];
    for (let i = 0; i < h.time.length; i++) {
      const ms = isoToUtcMs(h.time[i], off);
      if (Number.isFinite(ms)) {
        ts.push(ms);
        idx.push(i);
      }
    }
    return ts.length ? { times: ts, indices: idx } : null;
  };

  const firstAxis = extractRingTimeAxis(hourly, offset);
  if (!firstAxis) return null;

  const axisPerRing: Array<{ times: number[]; indices: number[] }> = ENS_RINGS.map((_, ri) => {
    const resp = arr[ri] as { hourly?: EnsHourly; utc_offset_seconds?: number } | undefined;
    const off = Number.isFinite(resp?.utc_offset_seconds) ? (resp!.utc_offset_seconds as number) : offset;
    return extractRingTimeAxis(resp?.hourly, off) ?? { times: [], indices: [] };
  });

  // 找出成员编号
  const memberIds = new Set<string>();
  for (const k of Object.keys(hourly)) {
    const m = /_member(\d+)$/.exec(k);
    if (m) memberIds.add(m[1]);
  }
  if (!memberIds.size) return null;
  const members = [...memberIds].sort();

  const seriesOf = (base: string, member: string, ringIdx: number): number[] => {
    const resp = arr[ringIdx] as { hourly?: EnsHourly } | undefined;
    const h = resp?.hourly;
    const axis = axisPerRing[ringIdx] ?? firstAxis;
    if (!h) return axis.indices.map(() => Number.NaN);
    // 严禁回退控制成员 h[base]：缺失成员返回 NaN 由 usable 判定剔除，避免人为收窄离散度
    const key = `${base}_member${member}`;
    const a = h[key];
    if (!Array.isArray(a)) return axis.indices.map(() => Number.NaN);
    return axis.indices.map((rawIdx) => {
      const v = (a as Array<number | null>)[rawIdx];
      return typeof v === 'number' && Number.isFinite(v) ? v : Number.NaN;
    });
  };

  // 事件时刻窗口
  const { startMin, endMin } = timelineBounds(opts.mode);
  const fromMs = eventMs + startMin * 60000;
  const toMs = eventMs + endMin * 60000;

  type RingSeries = {
    low: number[];
    mid: number[];
    high: number[];
    direct: number[];
    diffuse: number[];
    precip: number[];
  };
  const seriesByMember = new Map<string, RingSeries[]>();
  for (const member of members) {
    const perRing: RingSeries[] = [];
    for (let ri = 0; ri < ENS_RINGS.length; ri++) {
      perRing.push({
        low: seriesOf('cloud_cover_low', member, ri),
        mid: seriesOf('cloud_cover_mid', member, ri),
        high: seriesOf('cloud_cover_high', member, ri),
        direct: seriesOf('direct_radiation', member, ri),
        diffuse: seriesOf('diffuse_radiation', member, ri),
        precip: seriesOf('precipitation', member, ri),
      });
    }
    seriesByMember.set(member, perRing);
  }

  const peakScores: number[] = [];
  const peakOffsets: number[] = [];
  let unusableMembers = 0;

  for (const member of members) {
    const perRing = seriesByMember.get(member)!;
    let peak = 0;
    let peakOffset = 0;
    let hasValidTimeStep = false;

    for (let t = fromMs; t <= toMs; t += stepMin * 60000) {
      let low = 0, mid = 0, high = 0, direct = 0, diffuse = 0, precip = 0, wsum = 0;
      let usable = true;
      for (let ri = 0; ri < ENS_RINGS.length; ri++) {
        const s = perRing[ri];
        const tx = axisPerRing[ri].times;
        const vLow = interp(tx, s.low, t);
        const vMid = interp(tx, s.mid, t);
        const vHigh = interp(tx, s.high, t);
        if (!Number.isFinite(vLow) || !Number.isFinite(vMid) || !Number.isFinite(vHigh)) {
          usable = false;
          break;
        }
        const w = RING_W[ri];
        low += (vLow / 100) * w;
        mid += (vMid / 100) * w;
        high += (vHigh / 100) * w;
        const vDir = interp(tx, s.direct, t);
        const vDif = interp(tx, s.diffuse, t);
        const vPre = interp(tx, s.precip, t);
        direct += (Number.isFinite(vDir) ? vDir : 0) * w;
        diffuse += (Number.isFinite(vDif) ? vDif : 0) * w;
        precip += (Number.isFinite(vPre) ? vPre : 0) * w;
        wsum += w;
      }
      if (!usable || wsum <= 0) continue;
      hasValidTimeStep = true;

      const midCover = mid / wsum;
      const goldenCover = midCover;
      const highCover = high / wsum;

      const score = memberScore(
        low / wsum,
        midCover,
        highCover,
        goldenCover,
        direct / wsum,
        diffuse / wsum,
        precip / wsum,
        altitudeAt(t),
      );
      if (score > peak) {
        peak = score;
        peakOffset = (t - eventMs) / 60000;
      }
    }

    if (hasValidTimeStep) {
      peakScores.push(peak);
      if (peak > 0) peakOffsets.push(peakOffset);
    } else {
      unusableMembers++;
    }
  }

  const totalMembers = members.length;
  if (peakScores.length < Math.max(5, Math.ceil(totalMembers * 0.5))) return null;
  if (unusableMembers > totalMembers * 0.5) return null;

  const sortedPeaks = [...peakScores].sort((a, b) => a - b);
  const sortedOffsets = [...peakOffsets].sort((a, b) => a - b);

  const BURN_THRESHOLD = 0.28;
  const probability = peakScores.filter((v) => v >= BURN_THRESHOLD).length / peakScores.length;

  const oq10 = quantileR7(sortedOffsets, 0.1);
  const oq50 = quantileR7(sortedOffsets, 0.5);
  const oq90 = quantileR7(sortedOffsets, 0.9);

  return {
    probability,
    members: peakScores.length,
    p10: quantileR7(sortedPeaks, 0.1),
    p50: quantileR7(sortedPeaks, 0.5),
    p90: quantileR7(sortedPeaks, 0.9),
    source: 'ecmwf-ensemble',
    peakOffsetP10: Number.isFinite(oq10) ? Math.round(oq10) : Number.NaN,
    peakOffsetP50: Number.isFinite(oq50) ? Math.round(oq50) : Number.NaN,
    peakOffsetP90: Number.isFinite(oq90) ? Math.round(oq90) : Number.NaN,
  };
}
