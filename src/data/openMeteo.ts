/**
 * Open-Meteo 数据接入层
 * ---------------------------------------------------------------------------
 *  · 单次请求合并 6 个光路采样点 × 多模型（Open-Meteo 支持逗号批量坐标）
 *  · 三期数据源：forecast / air-quality / elevation
 *  · localStorage TTL 缓存 + 内存级 in-flight 去重 + 429 指数退避 + 超时控制
 *
 * 注意：ECMWF (ecmwf_ifs025) 不提供 visibility，此时 engine 会由 AOD 反演兜底。
 */

import { clamp, sunEvent, sunPosition, destinationPoint } from '../engine/astro';
import { LEVEL_KEYS, PRESSURE_LEVELS, RING_KM } from '../engine/constants';
import type { LevelKey } from '../engine/constants';
import type {
  AerosolSample,
  ForecastBundle,
  GeoPoint,
  HourlySample,
  HourlyScalarField,
  ModelDataset,
  ModelId,
  RingAerosol,
  RingSeries,
  TerrainSample,
} from '../engine/types';
import { generateLightPathGrid } from '../engine/SunsetPhysicsEngine';

export const MODEL_META: Record<ModelId, { api: string; label: string; short: string; color: string }> = {
  ecmwf: { api: 'ecmwf_ifs025', label: 'ECMWF IFS 0.25°', short: 'ECMWF', color: '#236B5E' },
  gfs: { api: 'gfs_seamless', label: 'NOAA GFS Seamless', short: 'GFS', color: '#B23A1A' },
  icon: { api: 'icon_seamless', label: 'DWD ICON Seamless', short: 'ICON', color: '#274472' },
};

/**
 * 全部模型（固定顺序，作为缓存键与请求的基准）。
 *
 * 缓存键**必须**用它而不是调用方传入的 `models` 子集：否则用户
 * 关掉某个模型再切换城市，重新勾选该模型时缓存键不匹配，会触发
 * 三模型全量重请求（第四轮 RES-11）。见 `cacheKey` 处注释。
 */
export const MODEL_ALL: ModelId[] = ['ecmwf', 'gfs', 'icon'];

const FORECAST_BASE = 'https://api.open-meteo.com/v1/forecast';
const AIR_BASE = 'https://air-quality-api.open-meteo.com/v1/air-quality';
const ELEV_BASE = 'https://api.open-meteo.com/v1/elevation';
const FETCH_TIMEOUT_MS = 15_000;

/**
 * 请求变量清单。
 *
 * 每一项都经过实测确认「真的返回数据」——Open-Meteo 会接受很多参数名但恒返回 null
 * （例如 `cloud_base` / `cloud_top` / `cloud_optical_depth` 全部是空壳，
 *  虽然 200 通过但 48/48 全是 null）。下面这些是逐个验证过非空率的。
 */
const HOURLY_VARS = [
  ...PRESSURE_LEVELS.map((l) => `cloud_cover_${l.hpa}hPa`),
  ...PRESSURE_LEVELS.map((l) => `geopotential_height_${l.hpa}hPa`),
  ...PRESSURE_LEVELS.map((l) => `temperature_${l.hpa}hPa`),
  ...PRESSURE_LEVELS.map((l) => `relative_humidity_${l.hpa}hPa`),
  // ── 低/中/高云量（用于第 5 项的格点噪声校验，见 crossCheckLayerCloud）──
  'cloud_cover_low',
  'cloud_cover_mid',
  'cloud_cover_high',
  'cloud_cover',
  'precipitation',
  'relative_humidity_2m',
  'visibility',
  'surface_pressure',
  // ── 2026-11 新增（均已实测非空）──
  'boundary_layer_height',
  'freezing_level_height',
  'direct_radiation',
  'diffuse_radiation',
  'total_column_integrated_water_vapour',
  // ── 2026-11 算法升级：云光学厚度反演所需 ──
  'shortwave_radiation',
  'terrestrial_radiation',
  // 深对流识别：CAPE 高 + 强降水 = 积雨云黑幕，不该当画布
  'cape',
  // ── 高空风场：用于云量的风场启发时间平移修正 ──
  'wind_speed_500hPa',
  'wind_direction_500hPa',
];

const AIR_VARS = ['aerosol_optical_depth', 'dust', 'pm2_5', 'pm10', 'relative_humidity_2m'];

// ═══════════════════════════════════════════════════════════════════════════
// 通用 fetch：429 / 5xx 退避 + 超时 + 去重
// ═══════════════════════════════════════════════════════════════════════════

const inflight = new Map<string, Promise<unknown>>();

/**
 * 显式判空的数字响应头读取，避免浏览器 CORS 环境下 `Number(null) === 0` 误判。
 */
export function readHeaderNum(headers: Headers, name: string): number | null {
  const raw = headers.get(name);
  if (raw == null || raw.trim() === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

/**
 * 解析 `Retry-After` 头：兼容秒数与 HTTP-date 格式。
 */
function parseRetryAfterMs(headers: Headers): number {
  const raw = headers.get('retry-after');
  if (raw == null || raw.trim() === '') return 0;
  const sec = Number(raw);
  if (Number.isFinite(sec) && sec > 0) return sec * 1000;
  const dateMs = Date.parse(raw);
  if (Number.isFinite(dateMs)) return Math.max(0, dateMs - Date.now());
  return 0;
}

/**
 * 支持 AbortSignal 的退避等待。
 */
function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new DOMException('Aborted', 'AbortError'));
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * 带超时的 fetch（兼容 Node 18 与浏览器）。
 * 始终使用本地 `AbortController` 实施超时中止（若调用方传入外部 `signal` 则一并转发），
 * 确保超时后立即中止底层 HTTP 连接而不泄漏。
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
      throw new Error(`请求超时（>${Math.round(timeoutMs / 1000)}s）`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

/**
 * 额度耗尽错误。
 *
 * 将两种 429 分开：
 *  · `QuotaExhaustedError` —— 小时/日额度打满。**绝不重试**，携带 `resetAtMs` 供 UI 显示倒计时
 *  · `RateLimitError` —— 瞬时突发限流（分钟窗口）。可以短退避重试
 */
export class QuotaExhaustedError extends Error {
  /** 额度恢复的时刻 (epoch ms)；未知时为 0 */
  resetAtMs: number;
  /** 服务端建议的重试等待 (ms) */
  retryAfterMs: number;
  constructor(resetAtMs: number, retryAfterMs: number) {
    const mins = resetAtMs > 0 ? Math.max(1, Math.ceil((resetAtMs - Date.now()) / 60000)) : 0;
    super(
      mins > 0
        ? `Open-Meteo 小时额度已用尽，约 ${mins} 分钟后恢复。这不是本地故障 —— 免费额度为 5000 单位/小时，本应用单次查询消耗约 106.5 单位（3 模型 × 6 环 × 58 变量）。`
        : 'Open-Meteo 小时额度已用尽。这不是本地故障 —— 请稍后重试。',
    );
    this.name = 'QuotaExhaustedError';
    this.resetAtMs = resetAtMs;
    this.retryAfterMs = retryAfterMs;
  }
}

class RateLimitError extends Error {
  retryAfterMs: number;
  constructor(retryAfterMs: number) {
    super(`Rate limited, retry after ${retryAfterMs}ms`);
    this.retryAfterMs = retryAfterMs;
  }
}

/**
 * 解析 429 响应，区分「额度耗尽」与「瞬时限流」。
 *
 * 判据：
 *  · `X-RateLimit-Remaining: 0` 且 `X-RateLimit-Window` ≥ 60 → 窗口额度用尽
 *  · 响应体包含 "Hourly API request limit exceeded" / "Daily API request limit exceeded" → 额度用尽
 *  · CORS 未暴露 `remaining` 且 `retryAfterMs >= 60_000` → 视为长窗口额度用尽
 *  · 其余情况 → 突发限流，可短退避
 */
function classify429(res: Response, attempt: number, bodyText = ''): Error {
  const resetSec = readHeaderNum(res.headers, 'x-ratelimit-reset');
  const remaining = readHeaderNum(res.headers, 'x-ratelimit-remaining');
  const windowSec = readHeaderNum(res.headers, 'x-ratelimit-window');
  const retryAfterHeaderMs = parseRetryAfterMs(res.headers);

  let resetAtMs =
    resetSec != null && resetSec > 1e9 ? (resetSec > 1e12 ? resetSec : resetSec * 1000) : 0;
  const retryAfterMs =
    retryAfterHeaderMs > 0
      ? retryAfterHeaderMs
      : resetAtMs > Date.now()
        ? resetAtMs - Date.now()
        : 0;

  const bodyIndicatesQuota = /Hourly API request limit exceeded|Daily API request limit exceeded/i.test(bodyText);
  const exhausted =
    bodyIndicatesQuota ||
    (remaining != null && remaining <= 0 && windowSec != null && windowSec >= 60) ||
    (remaining === null && retryAfterMs >= 60_000);

  if (exhausted) {
    if (resetAtMs === 0 && retryAfterMs > 0) {
      resetAtMs = Date.now() + retryAfterMs;
    }
    return new QuotaExhaustedError(resetAtMs, retryAfterMs);
  }
  return new RateLimitError(retryAfterMs > 0 ? retryAfterMs : 2500 * Math.pow(2, attempt));
}

export async function fetchJson<T>(url: string, attempt = 0, signal?: AbortSignal): Promise<T> {
  // 只有不携带 AbortSignal 的调用参与共享。带 signal 的请求必须拥有独立
  // 生命周期：既不能复用别人的 Promise，也不能在完成/重试时删掉别人的条目。
  const shared = !signal;
  const existing = shared ? inflight.get(url) : undefined;
  if (existing) return existing as Promise<T>;

  const task = (async (): Promise<T> => {
    for (let cur = attempt; ; cur++) {
      try {
        const res = await fetchWithTimeout(
          url,
          { headers: { Accept: 'application/json' } },
          FETCH_TIMEOUT_MS,
          signal,
        );
        if (res.status === 429) {
          const body = await res.text().catch(() => '');
          throw classify429(res, cur, body);
        }
        if (!res.ok) {
          const body = await res.text().catch(() => '');
          throw new Error(`HTTP ${res.status} ${res.statusText} — ${body.slice(0, 180)}`);
        }
        return (await res.json()) as T;
      } catch (err) {
        if (signal?.aborted || (err as Error)?.name === 'AbortError') {
          throw err;
        }
        // **额度耗尽绝不重试**
        const retryable =
          (err instanceof RateLimitError || /HTTP 5\d\d/.test(String(err))) &&
          !(err instanceof QuotaExhaustedError);
        if (cur < 3 && retryable) {
          const wait = err instanceof RateLimitError ? err.retryAfterMs : 800 * Math.pow(2, cur);
          await sleepWithSignal(Math.min(wait, 8000), signal);
          continue;
        }
        throw err;
      }
    }
  })();

  if (shared) inflight.set(url, task);
  try {
    return await task;
  } finally {
    if (shared && inflight.get(url) === task) inflight.delete(url);
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// 缓存
// ═══════════════════════════════════════════════════════════════════════════

const CACHE_PREFIX = 'aetherglow:v4:';
const CACHE_TTL_LIVE_MS = 18 * 60 * 1000; // 实时预报
const CACHE_TTL_PAST_MS = 6 * 3600 * 1000;
const CACHE_DEGRADED_TTL_MS = 2 * 60 * 1000; // 气溶胶或地形缺失时的短 TTL
/**
 * 过期缓存的保留上限：
 *  · 新鲜（< ttl）      → 直接用，`stale: false`
 *  · 过期但 < 24h       → 仍然返回，标注 `stale: true` + 数据年龄
 *  · 超过 24h           → 删除
 */
const CACHE_MAX_STALE_MS = 24 * 3600 * 1000;

interface CacheEntry<T> {
  t: number;
  v: T;
}

/**
 * 读取缓存。过期条目在 24h 内保留，通过 `stale` 标记上报。
 */
function cacheGetEntry<T>(
  key: string,
  ttl: number,
): { value: T; stale: boolean; ageMs: number } | null {
  try {
    const raw = localStorage.getItem(CACHE_PREFIX + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CacheEntry<T>;
    if (!parsed || typeof parsed.t !== 'number') return null;
    const ageMs = Date.now() - parsed.t;
    if (ageMs > CACHE_MAX_STALE_MS) {
      localStorage.removeItem(CACHE_PREFIX + key);
      return null;
    }
    return { value: parsed.v, stale: ageMs > ttl, ageMs };
  } catch {
    return null;
  }
}

/**
 * 统一按时间戳 `t` 升序 LRU 驱逐所有 `aetherglow:*` 缓存键。
 */
function evictOldestCaches(keepFullKey?: string): void {
  const entries: Array<{ key: string; t: number }> = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (!k || !k.startsWith('aetherglow:') || k === keepFullKey) continue;
    let t = 0;
    try {
      const raw = localStorage.getItem(k);
      if (raw) {
        const parsed = JSON.parse(raw) as { t?: unknown };
        if (typeof parsed?.t === 'number' && Number.isFinite(parsed.t)) t = parsed.t;
      }
    } catch {
      t = 0;
    }
    entries.push({ key: k, t });
  }
  entries.sort((a, b) => a.t - b.t);
  const removeCount = Math.max(1, Math.ceil(entries.length / 2));
  for (let i = 0; i < removeCount && i < entries.length; i++) {
    localStorage.removeItem(entries[i].key);
  }
}

function cacheSet<T>(key: string, value: T, timestamp = Date.now()): void {
  const fullKey = CACHE_PREFIX + key;
  const serialized = JSON.stringify({ t: timestamp, v: value });
  try {
    localStorage.setItem(fullKey, serialized);
  } catch {
    // 配额溢出：按时间戳升序 LRU 清理所有 aetherglow:* 键
    try {
      evictOldestCaches(fullKey);
      localStorage.setItem(fullKey, serialized);
    } catch {
      /* 无缓存也能跑 */
    }
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// 时间工具
// ═══════════════════════════════════════════════════════════════════════════

/** 把 `2026-10-31T08:00` 视为指定偏移下的本地时间 → UTC ms */
function localIsoToUtcMs(iso: string, offsetSeconds: number): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(iso);
  if (!m) return Number.NaN;
  const [, y, mo, d, hh, mm] = m;
  return Date.UTC(+y, +mo - 1, +d, +hh, +mm) - offsetSeconds * 1000;
}

/** 解析 Open-Meteo 时间戳：优先 unixtime（UTC epoch 秒 × 1000，消除 DST 漂移），兼容 ISO 串 */
function parseApiTimeMs(raw: number | string, offsetSeconds: number): number {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw * 1000 : Number.NaN;
  }
  return localIsoToUtcMs(raw, offsetSeconds);
}

/** 由经度估算时区偏移（在拿到 API 真实 `utc_offset_seconds` 前的初始估算） */
export function estimateOffsetSeconds(lon: number): number {
  return Math.round(lon / 15) * 3600;
}

export interface ResolvedEvent {
  eventMs: number;
  azimuthDeg: number;
  mode: 'sunrise' | 'sunset';
  /** 参考时间的 UTC 起点（本地日期 00:00） */
  localDayStartUtcMs: number;
  /**
   * 该本地日是否真的存在这个事件。
   * false = 极夜 / 极昼，eventMs 只是兜底值。
   */
  exists: boolean;
}

/**
 * 在本地日期 dateISO 上解析日出/日落时刻（纯天文，不需网络）。
 *
 * @param point           观测点
 * @param dateISO         本地日期 YYYY-MM-DD
 * @param mode            sunrise | sunset
 * @param tzOffsetSeconds 可选真实时区偏移（秒）；省略时按经度估算
 */
export function resolveEvent(
  point: GeoPoint,
  dateISO: string,
  mode: 'sunrise' | 'sunset',
  tzOffsetSeconds?: number,
): ResolvedEvent {
  const offset =
    typeof tzOffsetSeconds === 'number' && Number.isFinite(tzOffsetSeconds)
      ? tzOffsetSeconds
      : estimateOffsetSeconds(point.lon);
  const [y, mo, d] = dateISO.split('-').map(Number);
  const localMidnightUtc = Date.UTC(y, mo - 1, d, 0, 0) - offset * 1000;

  // 从本地零点稍早处开始（-2h 覆盖时区估算误差），扫到 +36h，
  // 然后**按本地日期筛选**，保证拿到的是当天的那个事件。
  const searchFrom = localMidnightUtc - 2 * 3600 * 1000;
  const candidates = sunEventsInWindow(searchFrom, 38, point.lat, point.lon, mode);

  const localDateOf = (ms: number): string =>
    new Date(ms + offset * 1000).toISOString().slice(0, 10);

  const onDay = candidates.find((ms) => localDateOf(ms) === dateISO);
  const dayStartMs = localMidnightUtc;
  const dayEndMs = localMidnightUtc + 24 * 3600 * 1000;
  const localNoonUtc = (dayStartMs + dayEndMs) / 2;
  const exists = onDay !== undefined;
  const eventMs =
    onDay ??
    (candidates.length
      ? candidates.reduce((best, ms) =>
          Math.abs(ms - localNoonUtc) < Math.abs(best - localNoonUtc) ? ms : best,
        )
      : localMidnightUtc + (mode === 'sunrise' ? 6 : 18) * 3600 * 1000);

  const sun = sunPosition(eventMs, point.lat, point.lon);
  return { eventMs, azimuthDeg: sun.azimuth, mode, localDayStartUtcMs: localMidnightUtc, exists };
}

/** 在给定时间窗内枚举某模式的所有事件时刻（最多 3 个）。 */
function sunEventsInWindow(
  fromMs: number,
  spanHours: number,
  lat: number,
  lon: number,
  mode: 'sunrise' | 'sunset',
): number[] {
  const out: number[] = [];
  const end = fromMs + spanHours * 3600 * 1000;
  let t = fromMs;
  while (t < end && out.length < 3) {
    const ev = sunEvent(t, lat, lon, mode);
    if (ev === null) break;
    out.push(ev);
    t = ev + 3 * 3600 * 1000;
  }
  return out;
}

// ═══════════════════════════════════════════════════════════════════════════
// 数据解析
// ═══════════════════════════════════════════════════════════════════════════

interface OmHourly {
  time: Array<number | string>;
  [key: string]: Array<number | null> | Array<number | string>;
}

interface OmPointResponse {
  latitude: number;
  longitude: number;
  elevation?: number;
  utc_offset_seconds: number;
  timezone?: string;
  timezone_abbreviation?: string;
  hourly: OmHourly;
}

const num = (v: unknown, fallback = 0): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : fallback;

const numOrNull = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;

function keyFor(varName: string, model: ModelId): string {
  return `${varName}_${MODEL_META[model].api}`;
}

/** 取某变量序列（带模型后缀），缺失返回 null 以便在循环外预提取，避免冗余分配 */
function seriesOrNull(hourly: OmHourly, varName: string, model: ModelId): Array<number | null> | null {
  const k = keyFor(varName, model);
  const arr = hourly[k] ?? hourly[varName];
  if (!Array.isArray(arr) || typeof arr[0] === 'string') {
    return null;
  }
  return arr as Array<number | null>;
}

/** 合法位势高度范围：允许 1000hPa 在低压系统下取负值（如 -50m MSL） */
function isValidGph(v: number | null): v is number {
  return v != null && v > -500 && v < 30000;
}

/**
 * 位势高度缺测 → 由标准大气压高公式反演 MSL 高度，并按地面气压做线性修正。
 */
function levelHeightM(
  gph: number | null,
  level: (typeof PRESSURE_LEVELS)[number],
  surfacePressure: number,
): number {
  if (isValidGph(gph)) return gph;

  // 标准大气：以 1013.25hPa 为海平面基准 → 直接得到 MSL
  const zStd = 44330 * (1 - Math.pow(level.hpa / 1013.25, 0.1903));
  const sp = clamp(Number.isFinite(surfacePressure) && surfacePressure > 0 ? surfacePressure : 1013.25, 300, 1100);
  const corr = 1 + (1013.25 - sp) * 0.00008;
  const z = zStd * corr;
  return Number.isFinite(z) ? clamp(z, 100, 12000) : level.nominalM;
}

function buildSamples(hourly: OmHourly, model: ModelId, offsetSeconds: number): HourlySample[] {
  const times = hourly.time;
  if (!Array.isArray(times) || times.length === 0) return [];

  // 循环外一次性提取所有变量序列引用，避免 72h 循环内数千次冗余数组分配
  const spArr = seriesOrNull(hourly, 'surface_pressure', model);
  const blhArr = seriesOrNull(hourly, 'boundary_layer_height', model);
  const flhArr = seriesOrNull(hourly, 'freezing_level_height', model);
  const dirArr = seriesOrNull(hourly, 'direct_radiation', model);
  const difArr = seriesOrNull(hourly, 'diffuse_radiation', model);
  const swArr = seriesOrNull(hourly, 'shortwave_radiation', model);
  const terArr = seriesOrNull(hourly, 'terrestrial_radiation', model);
  const capeArr = seriesOrNull(hourly, 'cape', model);
  const ws500Arr = seriesOrNull(hourly, 'wind_speed_500hPa', model);
  const wd500Arr = seriesOrNull(hourly, 'wind_direction_500hPa', model);
  const tcwvArr = seriesOrNull(hourly, 'total_column_integrated_water_vapour', model);
  const clLowArr = seriesOrNull(hourly, 'cloud_cover_low', model);
  const clMidArr = seriesOrNull(hourly, 'cloud_cover_mid', model);
  const clHighArr = seriesOrNull(hourly, 'cloud_cover_high', model);
  const clTotArr = seriesOrNull(hourly, 'cloud_cover', model);
  const precipArr = seriesOrNull(hourly, 'precipitation', model);
  const rh2mArr = seriesOrNull(hourly, 'relative_humidity_2m', model);
  const visArr = seriesOrNull(hourly, 'visibility', model);

  const levelSeries = PRESSURE_LEVELS.map((lv) => ({
    lv,
    cloud: seriesOrNull(hourly, `cloud_cover_${lv.hpa}hPa`, model),
    gph: seriesOrNull(hourly, `geopotential_height_${lv.hpa}hPa`, model),
    temp: seriesOrNull(hourly, `temperature_${lv.hpa}hPa`, model),
    rh: seriesOrNull(hourly, `relative_humidity_${lv.hpa}hPa`, model),
  }));

  const out: HourlySample[] = [];
  for (let i = 0; i < times.length; i++) {
    const timeMs = parseApiTimeMs(times[i], offsetSeconds);
    if (!Number.isFinite(timeMs)) continue;
    const scalarValid: NonNullable<HourlySample['scalarValid']> = {};
    const scalar = (field: HourlyScalarField, value: unknown, fallback = 0): number => {
      const parsed = numOrNull(value);
      scalarValid[field] = parsed != null;
      return parsed ?? fallback;
    };
    const sp = scalar('surfacePressureHpa', spArr?.[i], 1013.25);

    const cloud = {} as Record<LevelKey, number>;
    const cloudValid: NonNullable<HourlySample['cloudValid']> = {};
    const levelHeight = {} as Record<LevelKey, number>;
    const levelHeightValid: NonNullable<HourlySample['levelHeightValid']> = {};
    const levelTemp: Partial<Record<LevelKey, number>> = {};
    const levelHumidity: Partial<Record<LevelKey, number>> = {};
    for (const { lv, cloud: cArr, gph: gArr, temp: tArr, rh: rArr } of levelSeries) {
      const cloudRaw = numOrNull(cArr?.[i]);
      cloudValid[lv.key] = cloudRaw != null;
      cloud[lv.key] = cloudRaw == null ? 0 : clamp(cloudRaw, 0, 100);
      const gphRaw = numOrNull(gArr?.[i]);
      levelHeightValid[lv.key] = isValidGph(gphRaw);
      levelHeight[lv.key] = levelHeightM(gphRaw, lv, sp);
      const t = numOrNull(tArr?.[i]);
      if (t != null) levelTemp[lv.key] = t;
      const rh = numOrNull(rArr?.[i]);
      if (rh != null) levelHumidity[lv.key] = clamp(rh, 0, 100);
    }

    out.push({
      timeMs,
      cloud,
      cloudValid,
      levelHeightM: levelHeight,
      levelHeightValid,
      scalarValid,
      levelTempC: levelTemp,
      levelHumidity,
      boundaryLayerM: Math.max(0, scalar('boundaryLayerM', blhArr?.[i])),
      freezingLevelM: Math.max(0, scalar('freezingLevelM', flhArr?.[i])),
      directRadiation: Math.max(0, scalar('directRadiation', dirArr?.[i])),
      diffuseRadiation: Math.max(0, scalar('diffuseRadiation', difArr?.[i])),
      shortwaveRadiation: Math.max(0, scalar('shortwaveRadiation', swArr?.[i])),
      terrestrialRadiation: Math.max(0, scalar('terrestrialRadiation', terArr?.[i])),
      cape: Math.max(0, scalar('cape', capeArr?.[i])),
      windSpeed500: Math.max(0, scalar('windSpeed500', ws500Arr?.[i])),
      windDir500: scalar('windDir500', wd500Arr?.[i], Number.NaN),
      totalColumnWaterVapour: Math.max(0, scalar('totalColumnWaterVapour', tcwvArr?.[i])),
      cloudLow: clamp(scalar('cloudLow', clLowArr?.[i]), 0, 100),
      cloudMid: clamp(scalar('cloudMid', clMidArr?.[i]), 0, 100),
      cloudHigh: clamp(scalar('cloudHigh', clHighArr?.[i]), 0, 100),
      cloudTotal: clamp(scalar('cloudTotal', clTotArr?.[i]), 0, 100),
      precipitation: Math.max(0, scalar('precipitation', precipArr?.[i])),
      humidity: clamp(scalar('humidity', rh2mArr?.[i], 55), 0, 100),
      visibilityM: clamp(scalar('visibilityM', visArr?.[i]), 0, 120000),
      surfacePressureHpa: sp,
    });
  }
  return out;
}

function buildAerosol(hourly: OmHourly, offsetSeconds: number): AerosolSample[] {
  const times = hourly.time;
  if (!Array.isArray(times) || times.length === 0) return [];
  const aodArr = hourly['aerosol_optical_depth'] as Array<number | null> | undefined;
  const dustArr = hourly['dust'] as Array<number | null> | undefined;
  const pm25Arr = hourly['pm2_5'] as Array<number | null> | undefined;
  const pm10Arr = hourly['pm10'] as Array<number | null> | undefined;
  const rhArr = hourly['relative_humidity_2m'] as Array<number | null> | undefined;

  const out: AerosolSample[] = [];
  for (let i = 0; i < times.length; i++) {
    const timeMs = parseApiTimeMs(times[i], offsetSeconds);
    if (!Number.isFinite(timeMs)) continue;
    const aodRaw = numOrNull(aodArr?.[i]);
    const dustRaw = numOrNull(dustArr?.[i]);
    const pm25Raw = numOrNull(pm25Arr?.[i]);
    const pm10Raw = numOrNull(pm10Arr?.[i]);
    const rhRaw = numOrNull(rhArr?.[i]);
    out.push({
      timeMs,
      aod: clamp(aodRaw ?? CLIMATOLOGICAL_AOD, 0, 3),
      dust: Math.max(0, dustRaw ?? 10),
      pm25: Math.max(0, pm25Raw ?? 20),
      pm10: Math.max(0, pm10Raw ?? 30),
      humidity: clamp(rhRaw ?? 55, 0, 100),
      aodValid: aodRaw != null && aodRaw >= 0,
      pmValid: pm25Raw != null && pm25Raw >= 0,
      dustValid: dustRaw != null && dustRaw >= 0,
      humidityValid: rhRaw != null && rhRaw >= 0,
    });
  }
  return out;
}

/** 气溶胶缺测时的气候学中值（典型城市背景 AOD@550nm） */
export const CLIMATOLOGICAL_AOD = 0.22;

// ═══════════════════════════════════════════════════════════════════════════
// URL 构造（保留安全逗号列表未编码，减少 URL 长度膨胀）
// ═══════════════════════════════════════════════════════════════════════════

function coordsParam(points: GeoPoint[]): string {
  return points.map((p) => p.lat.toFixed(4)).join(',');
}
function lonParam(points: GeoPoint[]): string {
  return points.map((p) => p.lon.toFixed(4)).join(',');
}

/** 仅允许逗号分隔的纯安全标识串保留裸逗号 */
const SAFE_CSV_RE = /^[A-Za-z0-9_.,-]+$/;
function buildQueryString(params: Record<string, string>): string {
  return Object.entries(params)
    .map(([k, v]) => {
      const ek = encodeURIComponent(k);
      const ev = SAFE_CSV_RE.test(v) ? v : encodeURIComponent(v);
      return `${ek}=${ev}`;
    })
    .join('&');
}

function forecastUrl(points: GeoPoint[], models: ModelId[], startDate: string, endDate: string): string {
  const qs = buildQueryString({
    latitude: coordsParam(points),
    longitude: lonParam(points),
    hourly: HOURLY_VARS.join(','),
    models: models.map((m) => MODEL_META[m].api).join(','),
    start_date: startDate,
    end_date: endDate,
    timezone: 'auto',
    timeformat: 'unixtime',
    windspeed_unit: 'kmh',
  });
  return `${FORECAST_BASE}?${qs}`;
}

function airUrl(points: GeoPoint[], startDate: string, endDate: string): string {
  const qs = buildQueryString({
    latitude: coordsParam(points),
    longitude: lonParam(points),
    hourly: AIR_VARS.join(','),
    start_date: startDate,
    end_date: endDate,
    timezone: 'auto',
    timeformat: 'unixtime',
  });
  return `${AIR_BASE}?${qs}`;
}

function elevUrl(points: GeoPoint[]): string {
  const qs = buildQueryString({
    latitude: coordsParam(points),
    longitude: lonParam(points),
  });
  return `${ELEV_BASE}?${qs}`;
}

function asArray<T>(v: T | T[]): T[] {
  return Array.isArray(v) ? v : [v];
}

// ═══════════════════════════════════════════════════════════════════════════
// 主加载函数
// ═══════════════════════════════════════════════════════════════════════════

export interface LoadOptions {
  point: GeoPoint;
  dateISO: string;
  mode: 'sunrise' | 'sunset';
  models: ModelId[];
  /** 强制忽略缓存 */
  force?: boolean;
  /** 仅读取本地缓存（配额冷却期使用，不发网络请求） */
  cacheOnly?: boolean;
  signal?: AbortSignal;
}

export interface LoadResult {
  bundle: ForecastBundle;
  /** 使用 API 真实 `tzOffsetSeconds` 解析后的事件时刻与方位 */
  resolved: ResolvedEvent;
  tzOffsetSeconds: number;
  tzName: string;
  modelLabels: Record<ModelId, string>;
  /** 本次结果是否来自过期缓存（网络/额度失败时的兜底） */
  stale?: boolean;
  /** 过期数据的年龄 (ms) */
  staleAgeMs?: number;
  /** 为什么回退到过期数据（原始错误信息） */
  staleReason?: string;
}

export async function loadForecastBundle(opts: LoadOptions): Promise<LoadResult> {
  const { point, dateISO, mode, models, force, cacheOnly } = opts;
  const resolved = resolveEvent(point, dateISO, mode);
  const grid = generateLightPathGrid(point.lat, point.lon, resolved.eventMs, mode);

  // 采样环：严格按距观测点的大圆距离
  const ringPoints: GeoPoint[] = RING_KM.map((d) => {
    if (d === 0) return { lat: point.lat, lon: point.lon };
    return destinationPoint(point.lat, point.lon, resolved.azimuthDeg, d);
  });

  // ── 请求日期窗 ──
  // 钳制 endDate 至 UTC 今天 +15 天上限，避免 16 天越界触发 HTTP 400
  const pad = (iso: string, deltaDays: number): string => {
    const t = Date.parse(`${iso}T00:00:00Z`) + deltaDays * 86400000;
    return new Date(t).toISOString().slice(0, 10);
  };
  const maxEndDate = new Date(Date.now() + 15 * 86400000).toISOString().slice(0, 10);
  const rawEndDate = pad(dateISO, 1);
  const endDate = rawEndDate > maxEndDate ? maxEndDate : rawEndDate;
  const rawStartDate = pad(dateISO, -1);
  const startDate = rawStartDate > endDate ? endDate : rawStartDate;

  const cacheKey = [
    point.lat.toFixed(4),
    point.lon.toFixed(4),
    dateISO,
    mode,
    MODEL_ALL.join('-'),
  ].join('|');

  const isPast = Date.parse(`${dateISO}T00:00:00Z`) < Date.now() - 86400000;
  const ttl = isPast ? CACHE_TTL_PAST_MS : CACHE_TTL_LIVE_MS;

  const cachedEntry = force ? null : cacheGetEntry<CachedBundle>(cacheKey, ttl);
  const cachedModels = new Set<ModelId>(cachedEntry ? modelsInCache(cachedEntry.value) : []);
  const missingModels = models.filter((m) => !cachedModels.has(m));
  const hasAnyCachedModel = cachedEntry != null && models.some((m) => cachedModels.has(m));
  if (cachedEntry && !cachedEntry.stale && missingModels.length === 0) {
    const finalResolved = resolveEvent(point, dateISO, mode, cachedEntry.value.tzOffsetSeconds);
    return hydrate(cachedEntry.value, ringPoints, grid, models, finalResolved, true);
  }

  // 配额冷却期仅读本地缓存：只要命中至少一个请求模型的未超 24h 缓存即返回，否则明确报错
  if (cacheOnly) {
    if (cachedEntry && hasAnyCachedModel) {
      const finalResolved = resolveEvent(point, dateISO, mode, cachedEntry.value.tzOffsetSeconds);
      return hydrate(cachedEntry.value, ringPoints, grid, models, finalResolved, true, {
        stale: cachedEntry.stale,
        staleAgeMs: cachedEntry.ageMs,
        staleReason: 'Open-Meteo 额度冷却中，展示本地缓存数据',
      });
    }
    throw new Error('当前城市无可用本地缓存');
  }

  // 仅在基础缓存本身新鲜时复用旧模型；过期缓存必须全量刷新，避免给旧数据打上新时间戳
  const cachedBase =
    cachedEntry && !cachedEntry.stale && missingModels.length > 0 ? cachedEntry.value : null;
  const requestModels = cachedBase ? missingModels : models;
  const signal = opts.signal;

  const baseHasAerosol = cachedBase
    ? cachedBase.rings.some((r) => readCachedAerosol(r).length > 0)
    : false;
  const needAir = !cachedBase || !baseHasAerosol;
  const needElev = !cachedBase || !cachedBase.terrainAvailable;

  let fcByModel: Partial<Record<ModelId, OmPointResponse[]>> = {};
  let succeededModels: ModelId[] = [];
  let aqRaw: OmPointResponse | OmPointResponse[] | null = null;
  let elRaw: { elevation: number[] } | null = null;
  let forecastApiCalls = 1;

  const fetchForecastWithFallback = async (): Promise<{
    byModel: Partial<Record<ModelId, OmPointResponse[]>>;
    succeeded: ModelId[];
    calls: number;
  }> => {
    try {
      const raw = await fetchJson<OmPointResponse | OmPointResponse[]>(
        forecastUrl(ringPoints, requestModels, startDate, endDate),
        0,
        signal,
      );
      const arr = asArray(raw);
      const byModel: Partial<Record<ModelId, OmPointResponse[]>> = {};
      for (const m of requestModels) byModel[m] = arr;
      return { byModel, succeeded: [...requestModels], calls: 1 };
    } catch (e) {
      if (signal?.aborted || (e as Error)?.name === 'AbortError') throw e;
      if (e instanceof QuotaExhaustedError || e instanceof RateLimitError) throw e;
      // 多模型合并请求遇到非 429 的 4xx/5xx 时，自动降级为逐模型并发拉取
      if (requestModels.length > 1) {
        const settled = await Promise.allSettled(
          requestModels.map((m) =>
            fetchJson<OmPointResponse | OmPointResponse[]>(
              forecastUrl(ringPoints, [m], startDate, endDate),
              0,
              signal,
            ).then((raw) => ({ m, arr: asArray(raw) })),
          ),
        );
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        const byModel: Partial<Record<ModelId, OmPointResponse[]>> = {};
        const succeeded: ModelId[] = [];
        let firstErr: unknown = null;
        for (const item of settled) {
          if (item.status === 'fulfilled') {
            byModel[item.value.m] = item.value.arr;
            succeeded.push(item.value.m);
          } else {
            if (item.reason instanceof QuotaExhaustedError) throw item.reason;
            if (!firstErr) firstErr = item.reason;
          }
        }
        if (succeeded.length > 0) {
          return { byModel, succeeded, calls: 1 + requestModels.length };
        }
        throw new Error(`气象场请求失败：${((firstErr ?? e) as Error).message}`);
      }
      throw new Error(`气象场请求失败：${(e as Error).message}`);
    }
  };

  try {
    const [fcRes, aqRes, elRes] = await Promise.all([
      fetchForecastWithFallback(),
      needAir
        ? fetchJson<OmPointResponse | OmPointResponse[]>(airUrl(ringPoints, startDate, endDate), 0, signal).catch(() => null)
        : Promise.resolve(null),
      needElev
        ? fetchJson<{ elevation: number[] }>(elevUrl(ringPoints), 0, signal).catch(() => null)
        : Promise.resolve(null),
    ]);
    fcByModel = fcRes.byModel;
    succeededModels = fcRes.succeeded;
    forecastApiCalls = fcRes.calls;
    aqRaw = aqRes;
    elRaw = elRes;
  } catch (err) {
    // ── 网络/额度失败时的缓存兜底（含部分模型新鲜缓存与过期缓存） ──
    if (signal?.aborted || (err as Error)?.name === 'AbortError') throw err;
    if (cachedEntry && hasAnyCachedModel) {
      const ageMin = Math.round(cachedEntry.ageMs / 60000);
      console.warn(
        `[aetherglow] 网络请求失败，回退到 ${ageMin} 分钟前的缓存数据：`,
        (err as Error).message,
      );
      const finalResolved = resolveEvent(point, dateISO, mode, cachedEntry.value.tzOffsetSeconds);
      return hydrate(cachedEntry.value, ringPoints, grid, models, finalResolved, true, {
        stale: cachedEntry.stale,
        staleAgeMs: cachedEntry.ageMs,
        staleReason: (err as Error).message,
      });
    }
    throw err;
  }

  // 请求返回后若已被取消，丢弃结果（不写缓存、不覆盖新结果）
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

  const firstFc = succeededModels.length ? fcByModel[succeededModels[0]] ?? [] : [];
  const allFcResponses: OmPointResponse[] = [];
  for (const m of succeededModels) {
    const list = fcByModel[m];
    if (list) allFcResponses.push(...list);
  }
  const aq = aqRaw ? asArray(aqRaw) : [];
  const tzOffsetSeconds =
    cachedBase?.tzOffsetSeconds ?? firstFc[0]?.utc_offset_seconds ?? estimateOffsetSeconds(point.lon);
  const tzName = cachedBase?.tzName ?? firstFc[0]?.timezone ?? 'GMT';

  // 拿到 API 真实 tzOffsetSeconds 后重算事件时刻与方位
  const finalResolved = resolveEvent(point, dateISO, mode, tzOffsetSeconds);

  const elevations = elRaw?.elevation ?? ringPoints.map(() => 0);
  const hasNewTerrain = elRaw != null && Array.isArray(elRaw.elevation) && elRaw.elevation.length > 0;
  const terrain: TerrainSample[] =
    hasNewTerrain || !cachedBase
      ? ringPoints.map((p, i) => ({
          ringKm: RING_KM[i],
          point: p,
          elevationM: Math.max(0, num(elevations[i])),
        }))
      : cachedBase.terrain;
  const localElevationM = hasNewTerrain || !cachedBase ? terrain[0].elevationM : cachedBase.localElevationM;
  const terrainAvailable = hasNewTerrain ? true : (cachedBase?.terrainAvailable ?? false);

  const ringSeries: Partial<Record<ModelId, RingSeries[]>> = {};
  const offsetOf = (resp: OmPointResponse | undefined): number =>
    Number.isFinite(resp?.utc_offset_seconds) ? (resp!.utc_offset_seconds as number) : tzOffsetSeconds;

  for (const m of succeededModels) {
    const fcList = fcByModel[m] ?? [];
    ringSeries[m] = ringPoints.map((p, i) => {
      const resp = fcList[i];
      return {
        ringKm: RING_KM[i],
        point: p,
        samples: resp ? buildSamples(resp.hourly, m, offsetOf(resp)) : [],
      };
    });
  }

  // 单份共享 CAMS 气溶胶序列（避免按模型复制 3 份）
  const sharedAerosolByRing: AerosolSample[][] = ringPoints.map((_p, i) => {
    const resp = aq[i];
    if (resp) return buildAerosol(resp.hourly, offsetOf(resp));
    return readCachedAerosol(cachedBase?.rings[i]);
  });

  const baseModels = cachedBase ? modelsInCache(cachedBase) : [];
  const presentModels = [...new Set<ModelId>([...baseModels, ...succeededModels])];
  const extraCalls = (needAir ? 1 : 0) + (needElev ? 1 : 0);

  const payload: CachedBundle = {
    fetchedAt: cachedBase?.fetchedAt ?? Date.now(),
    tzOffsetSeconds,
    tzName,
    localElevationM,
    terrain,
    terrainAvailable,
    gphAvailable: hasRealGph(allFcResponses) || cachedBase?.gphAvailable === true,
    gridLat: cachedBase?.gridLat ?? firstFc[0]?.latitude ?? point.lat,
    gridLon: cachedBase?.gridLon ?? firstFc[0]?.longitude ?? point.lon,
    modelsPresent: presentModels,
    rings: ringPoints.map((p, i) => {
      const series = { ...cachedBase?.rings[i]?.series } as Record<ModelId, HourlySample[]>;
      for (const m of succeededModels) {
        series[m] = ringSeries[m]![i].samples;
      }
      return { ringKm: RING_KM[i], point: p, series, aerosol: sharedAerosolByRing[i] };
    }),
    apiCalls: cachedBase ? cachedBase.apiCalls + forecastApiCalls + extraCalls : forecastApiCalls + extraCalls,
  };

  // 若本次需要拉取气溶胶或地形但失败，将缓存 TTL 缩至 2 分钟以便尽快恢复
  const degraded = (needAir && aqRaw == null) || (needElev && elRaw == null);
  const cacheTimestamp = degraded ? Date.now() - ttl + CACHE_DEGRADED_TTL_MS : Date.now();
  cacheSet(cacheKey, payload, cacheTimestamp);

  return hydrate(payload, ringPoints, grid, models, finalResolved, false);
}

// ── 缓存结构（扁平化，便于 JSON 存储） ────────────────────────────────

interface CachedRing {
  ringKm: number;
  point: GeoPoint;
  series: Record<ModelId, HourlySample[]>;
  /** 新格式为单份共享 AerosolSample[]；向后兼容旧缓存的按模型字典格式 */
  aerosol: AerosolSample[] | Record<ModelId, AerosolSample[]>;
}

interface CachedBundle {
  fetchedAt: number;
  tzOffsetSeconds: number;
  tzName: string;
  localElevationM: number;
  terrain: TerrainSample[];
  terrainAvailable?: boolean;
  gphAvailable?: boolean;
  gridLat: number;
  gridLon: number;
  rings: CachedRing[];
  apiCalls: number;
  modelsPresent?: ModelId[];
}

function readCachedAerosol(ring: CachedRing | undefined): AerosolSample[] {
  if (!ring?.aerosol) return [];
  if (Array.isArray(ring.aerosol)) return ring.aerosol;
  return Object.values(ring.aerosol).find((s) => Array.isArray(s) && s.length > 0) ?? [];
}

function modelsInCache(payload: CachedBundle): ModelId[] {
  const declared = payload.modelsPresent ?? MODEL_ALL;
  return declared.filter((m) => payload.rings.some((r) => (r.series[m]?.length ?? 0) > 0));
}

/**
 * 检查响应里是否真的有位势高度序列。
 */
function hasRealGph(responses: Array<OmPointResponse | undefined>): boolean {
  for (const resp of responses) {
    if (!resp?.hourly) continue;
    const hourly = resp.hourly as unknown as Record<string, Array<number | null> | Array<number | string>>;
    for (const key of Object.keys(hourly)) {
      if (!key.startsWith('geopotential_height_')) continue;
      const arr = hourly[key];
      if (!Array.isArray(arr)) continue;
      if (arr.some((v) => typeof v === 'number' && Number.isFinite(v) && v > -500 && v < 30000)) return true;
    }
  }
  return false;
}

/**
 * 用其他模型的非空值补齐本模型缺失的大尺度标量。
 */
function backfillModelScalars(datasets: Record<ModelId, ModelDataset>, models: ModelId[]): void {
  const fields = ['boundaryLayerM', 'freezingLevelM', 'visibilityM', 'totalColumnWaterVapour'] as const;
  for (const m of models) {
    const ds = datasets[m];
    if (!ds?.rings.length) continue;
    const donors = models
      .filter((x) => x !== m)
      .map((x) => datasets[x])
      .filter((d) => d?.rings?.length);

    for (const field of fields) {
      const allowZero = field === 'freezingLevelM' || field === 'boundaryLayerM';
      const isValidDonorSample = (s: HourlySample): boolean => {
        const v = s[field];
        if (typeof v !== 'number' || !Number.isFinite(v)) return false;
        if (s.scalarValid?.[field] === true) return allowZero ? v >= 0 : v > 0;
        return v > 0;
      };

      for (const ring of ds.rings) {
        const donorRing = donors
          .map((d) => d.rings.find((r) => r.ringKm === ring.ringKm))
          .find((r) => r && r.samples.some(isValidDonorSample));
        if (!donorRing) continue;
        for (const sample of ring.samples) {
          const own = sample[field] ?? 0;
          const ownValid = sample.scalarValid?.[field] === true || (sample.scalarValid?.[field] === undefined && own > 0);
          if (ownValid) continue;
          let best: HourlySample | null = null;
          let bestDt = Infinity;
          for (const ds2 of donorRing.samples) {
            if (!isValidDonorSample(ds2)) continue;
            const dt = Math.abs(ds2.timeMs - sample.timeMs);
            if (dt < bestDt) {
              bestDt = dt;
              best = ds2;
            }
          }
          const borrowed = best?.[field];
          if (typeof borrowed === 'number' && Number.isFinite(borrowed) && bestDt <= 45 * 60000) {
            sample[field] = borrowed;
            if (sample.scalarValid) sample.scalarValid[field] = true;
          }
        }
      }
    }
  }
}

function hydrate(
  payload: CachedBundle,
  ringPoints: GeoPoint[],
  _grid: unknown,
  models: ModelId[],
  resolved: ResolvedEvent,
  cached: boolean,
  stale?: { stale: boolean; staleAgeMs: number; staleReason: string },
): LoadResult {
  const sharedAerosol: RingAerosol[] = payload.rings.map((r) => ({
    ringKm: r.ringKm,
    point: r.point,
    samples: readCachedAerosol(r),
  }));

  const modelDatasets = {} as Record<ModelId, ModelDataset>;
  for (const m of models) {
    modelDatasets[m] = {
      model: m,
      label: MODEL_META[m].label,
      gridLat: payload.gridLat,
      gridLon: payload.gridLon,
      gridElevationM: payload.localElevationM,
      rings: payload.rings.map((r) => ({
        ringKm: r.ringKm,
        point: r.point,
        samples: r.series[m] ?? [],
      })),
      aerosol: sharedAerosol,
    };
  }

  backfillModelScalars(modelDatasets, models);

  const bundle: ForecastBundle = {
    models: modelDatasets,
    terrain: payload.terrain.length ? payload.terrain : ringPoints.map((p, i) => ({ ringKm: RING_KM[i], point: p, elevationM: 0 })),
    localElevationM: payload.localElevationM,
    fetchedAt: payload.fetchedAt,
    apiCalls: payload.apiCalls,
    cached,
    terrainAvailable: payload.terrainAvailable,
    gphAvailable: payload.gphAvailable,
  };

  return {
    bundle,
    resolved,
    tzOffsetSeconds: payload.tzOffsetSeconds,
    tzName: payload.tzName,
    modelLabels: Object.fromEntries(models.map((m) => [m, MODEL_META[m].label])) as Record<ModelId, string>,
    stale: stale?.stale,
    staleAgeMs: stale?.staleAgeMs,
    staleReason: stale?.staleReason,
  };
}

/** 清理所有 AetherGlow 缓存 */
export function clearCache(): number {
  let n = 0;
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (key?.startsWith('aetherglow:')) {
        localStorage.removeItem(key);
        n++;
      }
    }
  } catch {
    return 0;
  }
  return n;
}

export { LEVEL_KEYS };
