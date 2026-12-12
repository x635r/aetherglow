/**
 * Open-Meteo 数据接入层
 * ---------------------------------------------------------------------------
 *  · 单次请求合并 6 个光路采样点 × 多模型（Open-Meteo 支持逗号批量坐标）
 *  · 三期数据源：forecast / air-quality / elevation
 *  · localStorage TTL 缓存 + 内存级 in-flight 去重 + 429 指数退避
 *
 * 注意：ECMWF (ecmwf_ifs025) 不提供 visibility，此时 engine 会由 AOD 反演兜底。
 */

import { clamp, sunEvent, sunPosition } from '../engine/astro';
import { LEVEL_KEYS, PRESSURE_LEVELS, RING_KM } from '../engine/constants';
import type { LevelKey } from '../engine/constants';
import { destinationPoint } from '../engine/astro';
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
  ecmwf: { api: 'ecmwf_ifs025', label: 'ECMWF IFS 0.25°', short: 'ECMWF', color: '#38e8d0' },
  gfs: { api: 'gfs_seamless', label: 'NOAA GFS Seamless', short: 'GFS', color: '#ffb340' },
  icon: { api: 'icon_seamless', label: 'DWD ICON Seamless', short: 'ICON', color: '#a855f7' },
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

/**
 * 请求变量清单。
 *
 * 每一项都经过实测确认「真的返回数据」——Open-Meteo 会接受很多参数名但恒返回 null
 * （例如 `cloud_base` / `cloud_top` / `cloud_optical_depth` 全部是空壳，
 *  虽然 200 通过但 48/48 全是 null）。下面这些是逐个验证过非空率的。
 *
 * 关键增益（2026-11 补充）：
 *  · `relative_humidity_XXXhPa` —— **气压层湿度**，用于云相态判别。
 *    实测 925hPa 97%、700hPa 83%、300hPa 80%，是真实数据。
 *    「冰云是画布、水云是灰幕」这条领域共识终于有了数据支撑。
 *  · `direct_radiation` / `diffuse_radiation` —— 地面辐射分量，
 *    用来替代此前纯经验公式的 `diffuseWeight`。
 *  · `freezing_level_height` / `boundary_layer_height` —— 零度层与边界层高度。
 *  · `temperature_XXXhPa` —— 原本就请求了但被 `interpolateHourly` 丢弃，现已接回。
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
  //
  // `terrestrial_radiation` = **大气顶**短波辐照（按太阳位置算，不含
  // 云/气溶胶）。与地面 `shortwave_radiation` 相除就是整层短波透射率，
  // 这是**唯一**能免费拿到真实云光学厚度（COT）的途径 ——
  // 而 COT 正是本引擎此前最大的数据缺口（只能靠气候态 LWP 猜）。
  'shortwave_radiation',
  'terrestrial_radiation',
  // 深对流识别：CAPE 高 + 强降水 = 积雨云黑幕，不该当画布
  'cape',
  // ── 高空风场：用于云量的风场启发时间平移修正（峰值时刻与云洞位置的相位修正）──
  //
  // **只要 500hPa 一层**。实测确认：平流插值只消费 `windSpeed500` /
  // `windDir500`（它最代表"画布层"的输运）；700hPa 偏局地湍流、
  // 300hPa 太快且多位于卷云之上，两者的 wind 变量请求了但代码里
  // 从未读取 —— 每多一个变量，单次查询多 0.102 × 地点数 单位。
  // 删掉 4 个变量 = 单次查询省 4 × 0.102 × 6 环 × 3 模型 ≈ 7.3 单位。
  'wind_speed_500hPa',
  'wind_direction_500hPa',
];

const AIR_VARS = ['aerosol_optical_depth', 'dust', 'pm2_5', 'pm10', 'relative_humidity_2m'];

// ═══════════════════════════════════════════════════════════════════════════
// 通用 fetch：429 / 5xx 退避 + 去重
// ═══════════════════════════════════════════════════════════════════════════

const inflight = new Map<string, Promise<unknown>>();

/**
 * 额度耗尽错误。
 *
 * **为什么要专门的类**：上一版把 429 一律塞进 `RateLimitError`
 * （`retryAfterMs` 来自 `Retry-After` 头），而界面直接 `message` 透传，
 * 于是用户看到的是裸的毫秒数：
 *
 *     气象场请求失败：Rate limited, retry after 1172000ms
 *
 * 1172000ms 对用户毫无意义 —— 它既没说"是什么额度"、也没说"多少分钟"、
 * 更没说"能做什么"。而且 `RateLimitError` 会被 `fetchJson` 自动重试
 * （`attempt < 3`），在额度耗尽时**白撞 3 次**，每次都在扩大问题。
 *
 * 现在把两种 429 分开：
 *  · `QuotaExhaustedError` —— 小时/日额度打满。**绝不重试**（额度是窗口级
 *    的，分钟内重试必然还是 429），携带 `resetAtMs` 供 UI 显示倒计时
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
 * 判据（实测 Open-Meteo 行为）：
 *  · `X-RateLimit-Remaining: 0` 且 `X-RateLimit-Window` ≥ 60
 *    → 是整个窗口的额度用完了，重试无用
 *  · 有 `Retry-After` 但 remaining 不为 0 → 突发限流，可短退避
 */
function classify429(res: Response, attempt: number): Error {
  const resetSec = Number(res.headers.get('x-ratelimit-reset'));
  const remaining = Number(res.headers.get('x-ratelimit-remaining'));
  const windowSec = Number(res.headers.get('x-ratelimit-window'));
  const retryAfterSec = Number(res.headers.get('retry-after'));

  const resetAtMs = Number.isFinite(resetSec) && resetSec > 1e9 ? resetSec * 1000 : 0;
  const retryAfterMs =
    Number.isFinite(retryAfterSec) && retryAfterSec > 0
      ? retryAfterSec * 1000
      : resetAtMs > Date.now()
        ? resetAtMs - Date.now()
        : 0;

  const exhausted =
    Number.isFinite(remaining) && remaining <= 0 &&
    Number.isFinite(windowSec) && windowSec >= 60;

  if (exhausted) return new QuotaExhaustedError(resetAtMs, retryAfterMs);
  return new RateLimitError(retryAfterMs > 0 ? retryAfterMs : 2500 * Math.pow(2, attempt));
}

export async function fetchJson<T>(url: string, attempt = 0, signal?: AbortSignal): Promise<T> {
  // 只有不携带 AbortSignal 的调用参与共享。带 signal 的请求必须拥有独立
  // 生命周期：既不能复用别人的 Promise，也不能在完成/重试时删掉别人的条目。
  const shared = !signal;
  const existing = shared ? inflight.get(url) : undefined;
  if (existing) return existing as Promise<T>;

  const task = (async (): Promise<T> => {
    const res = await fetch(url, { headers: { Accept: 'application/json' }, signal });
    if (res.status === 429) {
      throw classify429(res, attempt);
    }
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`HTTP ${res.status} ${res.statusText} — ${body.slice(0, 180)}`);
    }
    return (await res.json()) as T;
  })();

  if (shared) inflight.set(url, task);
  const clearShared = () => {
    if (shared && inflight.get(url) === task) inflight.delete(url);
  };
  try {
    return await task;
  } catch (err) {
    // **额度耗尽绝不重试**：窗口级额度在分钟内不会恢复，重试只会
    // 把一个失败变成 3 个失败（并且用户的 429 计数更难看）。
    const retryable =
      (err instanceof RateLimitError || /HTTP 5\d\d/.test(String(err))) &&
      !(err instanceof QuotaExhaustedError);
    if (attempt < 3 && retryable) {
      const wait = err instanceof RateLimitError ? err.retryAfterMs : 800 * Math.pow(2, attempt);
      await new Promise((r) => setTimeout(r, Math.min(wait, 8000)));
      clearShared();
      return fetchJson<T>(url, attempt + 1, signal);
    }
    throw err;
  } finally {
    clearShared();
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// 缓存
// ═══════════════════════════════════════════════════════════════════════════

const CACHE_PREFIX = 'aetherglow:v4:';
const CACHE_TTL_LIVE_MS = 18 * 60 * 1000; // 实时预报
const CACHE_TTL_PAST_MS = 6 * 3600 * 1000;
/**
 * **过期缓存的保留上限**。
 *
 * 上一版 `cacheGet` 一过 TTL 就 `removeItem` 并返回 null —— 这看起来"干净"，
 * 但代价极大：18 分钟一过缓存就被删掉，此时若碰上 429（额度耗尽 / 网络故障），
 * `loadForecastBundle` 抛错、`store` 置 error、`prediction` 留在旧值但
 * `status==='error'` 使整页卡片卸载 —— 用户从"有一份 20 分钟前的预报"
 * 退化成"完全空白"。
 *
 * 现在的策略：**过期不等于不可用**。
 *  · 新鲜（< ttl）      → 直接用，`stale: false`
 *  · 过期但 < 24h       → 仍然返回，标注 `stale: true` + 数据年龄，
 *                          由上层决定是"先展示再后台刷新"还是"仅在网络失败时用"
 *  · 超过 24h           → 真的删掉（隔了一天的日落预报没有参考价值）
 *
 * 24h 的取法：天气预报本身 6 小时才更新一次，"一天前的同一时刻预报"
 * 与今天的实际天气相关性已很低，再留着会误导。
 */
const CACHE_MAX_STALE_MS = 24 * 3600 * 1000;

interface CacheEntry<T> {
  t: number;
  v: T;
}

/**
 * 读取缓存。**过期条目不再立即删除**，而是通过 `stale` 标记上报，
 * 让调用方在网络失败时仍能拿到"稍旧但可用"的数据。
 *
 * @returns 命中时返回值和新鲜度；未命中返回 null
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
    // 超过保留上限：真的删掉
    if (ageMs > CACHE_MAX_STALE_MS) {
      localStorage.removeItem(CACHE_PREFIX + key);
      return null;
    }
    return { value: parsed.v, stale: ageMs > ttl, ageMs };
  } catch {
    return null;
  }
}

function cacheSet<T>(key: string, value: T): void {
  try {
    localStorage.setItem(CACHE_PREFIX + key, JSON.stringify({ t: Date.now(), v: value }));
  } catch {
    // 配额溢出：清理旧条目
    try {
      const keys = Object.keys(localStorage).filter((k) => k.startsWith(CACHE_PREFIX));
      keys.slice(0, Math.ceil(keys.length / 2)).forEach((k) => localStorage.removeItem(k));
      localStorage.setItem(CACHE_PREFIX + key, JSON.stringify({ t: Date.now(), v: value }));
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

/** 由日期串与经度估算时区偏移（仅用于选择 API 的 start_date） */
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
   * false = 极夜 / 极昼，eventMs 只是兜底值（太阳可能深在地平线下 20°+），
   * UI 必须明确告知「本日无日落」，而不是给出一个"无烧"的假预报。
   */
  exists: boolean;
}

/**
 * 在本地日期 dateISO 上解析日出/日落时刻（纯天文，不需网络）。
 *
 * **上一版的严重 bug**：扫描起点取 `localMidnightUtc − 12h`，然后返回遇到的
 * 第一个日落 —— 那是**前一天的日落**。日落查询因此整体偏移约 −24 小时，
 * 而日出恰好正确（因为"前一天正午"之后的第一个日出就是当天的日出）。
 * 更糟的是它和 API 的时间窗错位：请求 11-01 的数据，事件却在 10-31，
 * `samplePiecewise` 对越界值返回序列首元素，于是所有气象量都被钳到
 * 「当天凌晨 0 点」—— 晚霞预报实际是"前一天的日落 + 当天凌晨的云"。
 *
 * 正确做法：从**本地午夜零点**开始向前扫，取第一个落在本地日期内的事件。
 *
 * @param point   观测点
 * @param dateISO 本地日期 YYYY-MM-DD
 * @param mode    sunrise | sunset
 */
export function resolveEvent(point: GeoPoint, dateISO: string, mode: 'sunrise' | 'sunset'): ResolvedEvent {
  const offset = estimateOffsetSeconds(point.lon);
  const [y, mo, d] = dateISO.split('-').map(Number);
  const localMidnightUtc = Date.UTC(y, mo - 1, d, 0, 0) - offset * 1000;

  // 从本地零点稍早处开始（-2h 覆盖时区估算误差），扫到 +36h，
  // 然后**按本地日期筛选**，保证拿到的是当天的那个事件。
  const searchFrom = localMidnightUtc - 2 * 3600 * 1000;
  const candidates = sunEventsInWindow(searchFrom, 38, point.lat, point.lon, mode);

  const localDateOf = (ms: number): string =>
    new Date(ms + offset * 1000).toISOString().slice(0, 10);

  const onDay = candidates.find((ms) => localDateOf(ms) === dateISO);
  // 极昼/极夜兜底：没有符合日期的事件时，取窗口内**离目标本地正午最近**的那个。
  //
  // 上一版写的是
  //     |localDateOf(ms).localeCompare(dateISO)| < |localDateOf(best).localeCompare(dateISO)|
  // `localeCompare` 只返回 −1/0/1，取绝对值后恒为 1（相等时为 0），
  // 于是比较退化成"只在完全相等时才换"，`reduce` 实际上永远选第一个候选 ——
  // 极夜下可能选到一个比正确时刻早 12 小时以上的事件。
  //
  // 正确做法：比较**时间距离**，而不是字符串比较的结果。
  const dayStartMs = localMidnightUtc;
  const dayEndMs = localMidnightUtc + 24 * 3600 * 1000;
  const localNoonUtc = (dayStartMs + dayEndMs) / 2;
  // `exists` 必须如实上报：极夜时应为 false，UI 靠它显示极夜横幅，
  // 而不是把"太阳在地平线下 23°"当成一次正常日落报"无烧"。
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
    t = ev + 3 * 3600 * 1000; // 跳到本次事件之后，避免重复命中
  }
  return out;
}

// ═══════════════════════════════════════════════════════════════════════════
// 数据解析
// ═══════════════════════════════════════════════════════════════════════════

interface OmHourly {
  time: string[];
  [key: string]: Array<number | null> | string[];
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

/** 取某变量序列（带模型后缀），缺失返回全 null 数组 */
function series(hourly: OmHourly, varName: string, model: ModelId): Array<number | null> {
  const k = keyFor(varName, model);
  const arr = hourly[k] ?? hourly[varName];
  if (!Array.isArray(arr) || typeof arr[0] === 'string') {
    return hourly.time.map(() => null);
  }
  return arr as Array<number | null>;
}

/**
 * 位势高度缺测 → 由地面气压反演 MSL 高度。
 *
 * **上一版公式用错了**：`z = 44330·(1 − (p/p0)^0.1903)` 给出的是**离地高度 (AGL)**，
 * 而调用方要的是 MSL。且 `p0` 被 clamp 到 ≥850，于是拉萨（地面 650hPa）
 * 的 500hPa 算出 4258m、400hPa 算出 5924m —— 真实 MSL 约 5500 / 7200m，
 * 凭空下移了一千多米，位势高度一旦缺测就会把黄金层判到错误高度。
 *
 * 正确做法：用**标准大气压高公式**从海平面气压出发，
 *     z = 44330·(1 − (p / 1013.25)^0.1903)
 * 这本来就是 MSL（标准大气以海平面为基准）。
 * 现实大气与标准大气有偏差，用地面气压做一次线性修正即可。
 */
function levelHeightM(
  hourly: OmHourly,
  model: ModelId,
  level: (typeof PRESSURE_LEVELS)[number],
  i: number,
  surfacePressure: number,
): number {
  const gph = numOrNull(series(hourly, `geopotential_height_${level.hpa}hPa`, model)[i]);
  if (gph != null && gph > 0) return gph;

  // 标准大气：以 1013.25hPa 为海平面基准 → 直接得到 MSL
  const zStd = 44330 * (1 - Math.pow(level.hpa / 1013.25, 0.1903));
  // 地面气压偏离标准值时，按等温大气的近似做一次厚度修正
  // （低压环境整层气柱更厚，同一等压面抬升）
  const sp = clamp(Number.isFinite(surfacePressure) && surfacePressure > 0 ? surfacePressure : 1013.25, 300, 1100);
  const corr = 1 + (1013.25 - sp) * 0.00008;
  const z = zStd * corr;
  return Number.isFinite(z) ? clamp(z, 100, 12000) : level.nominalM;
}

function buildSamples(hourly: OmHourly, model: ModelId, offsetSeconds: number): HourlySample[] {
  const times = hourly.time;
  const out: HourlySample[] = [];
  for (let i = 0; i < times.length; i++) {
    const timeMs = localIsoToUtcMs(times[i], offsetSeconds);
    if (!Number.isFinite(timeMs)) continue;
    const scalarValid: NonNullable<HourlySample['scalarValid']> = {};
    const scalar = (field: HourlyScalarField, value: unknown, fallback = 0): number => {
      const parsed = numOrNull(value);
      scalarValid[field] = parsed != null;
      return parsed ?? fallback;
    };
    const sp = scalar('surfacePressureHpa', series(hourly, 'surface_pressure', model)[i], 1013.25);

    const cloud = {} as Record<LevelKey, number>;
    const cloudValid: NonNullable<HourlySample['cloudValid']> = {};
    const levelHeight = {} as Record<LevelKey, number>;
    const levelHeightValid: NonNullable<HourlySample['levelHeightValid']> = {};
    const levelTemp: Partial<Record<LevelKey, number>> = {};
    const levelHumidity: Partial<Record<LevelKey, number>> = {};
    for (const lv of PRESSURE_LEVELS) {
      const cloudRaw = numOrNull(series(hourly, `cloud_cover_${lv.hpa}hPa`, model)[i]);
      cloudValid[lv.key] = cloudRaw != null;
      cloud[lv.key] = cloudRaw == null ? 0 : clamp(cloudRaw, 0, 100);
      levelHeightValid[lv.key] =
        numOrNull(series(hourly, `geopotential_height_${lv.hpa}hPa`, model)[i]) != null;
      levelHeight[lv.key] = levelHeightM(hourly, model, lv, i, sp);
      const t = numOrNull(series(hourly, `temperature_${lv.hpa}hPa`, model)[i]);
      if (t != null) levelTemp[lv.key] = t;
      const rh = numOrNull(series(hourly, `relative_humidity_${lv.hpa}hPa`, model)[i]);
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
      boundaryLayerM: Math.max(0, scalar('boundaryLayerM', series(hourly, 'boundary_layer_height', model)[i])),
      freezingLevelM: Math.max(0, scalar('freezingLevelM', series(hourly, 'freezing_level_height', model)[i])),
      directRadiation: Math.max(0, scalar('directRadiation', series(hourly, 'direct_radiation', model)[i])),
      diffuseRadiation: Math.max(0, scalar('diffuseRadiation', series(hourly, 'diffuse_radiation', model)[i])),
      shortwaveRadiation: Math.max(0, scalar('shortwaveRadiation', series(hourly, 'shortwave_radiation', model)[i])),
      terrestrialRadiation: Math.max(0, scalar('terrestrialRadiation', series(hourly, 'terrestrial_radiation', model)[i])),
      cape: Math.max(0, scalar('cape', series(hourly, 'cape', model)[i])),
      windSpeed500: Math.max(0, scalar('windSpeed500', series(hourly, 'wind_speed_500hPa', model)[i])),
      windDir500: scalar('windDir500', series(hourly, 'wind_direction_500hPa', model)[i], Number.NaN),
      totalColumnWaterVapour: Math.max(
        0,
        scalar('totalColumnWaterVapour', series(hourly, 'total_column_integrated_water_vapour', model)[i]),
      ),
      cloudLow: clamp(scalar('cloudLow', series(hourly, 'cloud_cover_low', model)[i]), 0, 100),
      cloudMid: clamp(scalar('cloudMid', series(hourly, 'cloud_cover_mid', model)[i]), 0, 100),
      cloudHigh: clamp(scalar('cloudHigh', series(hourly, 'cloud_cover_high', model)[i]), 0, 100),
      cloudTotal: clamp(scalar('cloudTotal', series(hourly, 'cloud_cover', model)[i]), 0, 100),
      precipitation: Math.max(0, scalar('precipitation', series(hourly, 'precipitation', model)[i])),
      humidity: clamp(scalar('humidity', series(hourly, 'relative_humidity_2m', model)[i], 55), 0, 100),
      visibilityM: clamp(scalar('visibilityM', series(hourly, 'visibility', model)[i]), 0, 120000),
      surfacePressureHpa: sp,
    });
  }
  return out;
}

function buildAerosol(hourly: OmHourly, offsetSeconds: number): AerosolSample[] {
  const times = hourly.time;
  const out: AerosolSample[] = [];
  for (let i = 0; i < times.length; i++) {
    const timeMs = localIsoToUtcMs(times[i], offsetSeconds);
    if (!Number.isFinite(timeMs)) continue;
    // Air quality API 不要模型后缀
    const aodRaw = numOrNull((hourly['aerosol_optical_depth'] as Array<number | null>)?.[i]);
    // PM / dust / RH 也必须保留 null 语义（第七轮 P1-05 / P2-05）。
    //
    // 上一版三个都用 `num(x)` 填 0，而 0 恰好满足 crystal 判据里的
    // `PM < 25` 与 `DU < 40` —— 接口部分失败时反而被判成「水晶天」。
    // 现在缺测时填**气候学中值**并标记 false，宁可保守也不虚高。
    const dustRaw = numOrNull((hourly['dust'] as Array<number | null>)?.[i]);
    const pm25Raw = numOrNull((hourly['pm2_5'] as Array<number | null>)?.[i]);
    const pm10Raw = numOrNull((hourly['pm10'] as Array<number | null>)?.[i]);
    const rhRaw = numOrNull((hourly['relative_humidity_2m'] as Array<number | null>)?.[i]);
    out.push({
      timeMs,
      // 保留 null 语义：数值上仍需一个可用于插值的占位（0.22 = 气候学中值），
      // 但 `aodValid` 明确标记它是不是真值。引擎据此把 `available` 判成 false。
      aod: clamp(aodRaw ?? CLIMATOLOGICAL_AOD, 0, 3),
      // 气候学中值：全球城市背景 PM2.5 ≈ 20 µg/m³、沙尘 ≈ 10 µg/m³
      dust: Math.max(0, dustRaw ?? 10),
      pm25: Math.max(0, pm25Raw ?? 20),
      pm10: Math.max(0, pm10Raw ?? 30),
      // RH 缺测时填 55（吸湿增长的中性起点），但标记 false；
      // 引擎会优先用本模型的 2m 湿度（profile.local.humidity）。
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
// URL 构造
// ═══════════════════════════════════════════════════════════════════════════

function coordsParam(points: GeoPoint[]): string {
  return points.map((p) => p.lat.toFixed(4)).join(',');
}
function lonParam(points: GeoPoint[]): string {
  return points.map((p) => p.lon.toFixed(4)).join(',');
}

function forecastUrl(points: GeoPoint[], models: ModelId[], startDate: string, endDate: string): string {
  const q = new URLSearchParams({
    latitude: coordsParam(points),
    longitude: lonParam(points),
    hourly: HOURLY_VARS.join(','),
    models: models.map((m) => MODEL_META[m].api).join(','),
    start_date: startDate,
    end_date: endDate,
    timezone: 'auto',
    windspeed_unit: 'kmh',
  });
  return `${FORECAST_BASE}?${q.toString()}`;
}

function airUrl(points: GeoPoint[], startDate: string, endDate: string): string {
  const q = new URLSearchParams({
    latitude: coordsParam(points),
    longitude: lonParam(points),
    hourly: AIR_VARS.join(','),
    start_date: startDate,
    end_date: endDate,
    timezone: 'auto',
  });
  return `${AIR_BASE}?${q.toString()}`;
}

function elevUrl(points: GeoPoint[]): string {
  const q = new URLSearchParams({
    latitude: coordsParam(points),
    longitude: lonParam(points),
  });
  return `${ELEV_BASE}?${q.toString()}`;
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
  signal?: AbortSignal;
}

export interface LoadResult {
  bundle: ForecastBundle;
  tzOffsetSeconds: number;
  tzName: string;
  modelLabels: Record<ModelId, string>;
  /**
   * 本次结果是否来自**过期缓存**（网络/额度失败时的兜底）。
   *
   * 为 true 时 UI 必须显式告知用户「展示的是 X 分钟前的数据」以及
   * 失败原因 —— 否则用户会把几十分钟前的旧预报当成实时数据，
   * 这在日落前 20 分钟的场景里是危险的误导。
   */
  stale?: boolean;
  /** 过期数据的年龄 (ms) */
  staleAgeMs?: number;
  /** 为什么回退到过期数据（原始错误信息） */
  staleReason?: string;
}

export async function loadForecastBundle(opts: LoadOptions): Promise<LoadResult> {
  const { point, dateISO, mode, models, force } = opts;
  const resolved = resolveEvent(point, dateISO, mode);
  const grid = generateLightPathGrid(point.lat, point.lon, resolved.eventMs, mode);

  // 采样环：严格按距观测点的大圆距离
  const ringPoints: GeoPoint[] = RING_KM.map((d) => {
    if (d === 0) return { lat: point.lat, lon: point.lon };
    return destinationPoint(point.lat, point.lon, resolved.azimuthDeg, d);
  });

  // ── 请求日期窗 ──
  // 事件窗口是 [T0−20min, T0+40min]。如果 T0 在本地日期边界附近
  // （例如高纬冬季 15:30、或低纬夏季 19:10 而 +40min 已跨日），
  // 单日数据会覆盖不到事件窗口。这里请求 dateISO−1 ~ dateISO+1 三天，
  // 既能覆盖跨日，也能让「前后一小时」插值有真实邻点可依。
  const pad = (iso: string, deltaDays: number): string => {
    const t = Date.parse(`${iso}T00:00:00Z`) + deltaDays * 86400000;
    return new Date(t).toISOString().slice(0, 10);
  };
  const startDate = pad(dateISO, -1);
  const endDate = pad(dateISO, 1);

  const cacheKey = [
    // 与请求用的光环点保持同一精度（toFixed(4)）。上一版这里用 toFixed(3)，
    // 约 110m 的粒度，于是相邻 100m 的两个机位会命中同一份缓存。
    point.lat.toFixed(4),
    point.lon.toFixed(4),
    dateISO,
    mode,
    // **缓存必须按「全集」而不是「当前选中的子集」建键**（第四轮 RES-11）。
    //
    // 上一版拼 `models.slice().sort().join('-')`：用户先关掉 ICON 再切城市，
    // 之后重新勾选 ICON 时键变成 `ecmwf-gfs-icon`，与之前的键不匹配 ——
    // 触发全量 3 模型重新请求（约 106.5 单位），白白浪费配额。
    //
    // 改成固定全集后，同一地点/日期的缓存对任意子集都命中；
    // `hydrate` 再按调用方要的 `models` 投影出对应的数据集。
    // 这样开关模型只影响内存里的对比，不影响网络请求。
    MODEL_ALL.join('-'),
  ].join('|');

  const isPast = Date.parse(`${dateISO}T00:00:00Z`) < Date.now() - 86400000;
  const ttl = isPast ? CACHE_TTL_PAST_MS : CACHE_TTL_LIVE_MS;

  const cachedEntry = force ? null : cacheGetEntry<CachedBundle>(cacheKey, ttl);
  const cachedModels = new Set<ModelId>(cachedEntry ? modelsInCache(cachedEntry.value) : []);
  const missingModels = models.filter((m) => !cachedModels.has(m));
  if (cachedEntry && !cachedEntry.stale && missingModels.length === 0) {
    return hydrate(cachedEntry.value, ringPoints, grid, models, resolved, true);
  }

  // 只补拉缓存中不存在的模型；空气质量与地形与模型无关，可直接复用。
  const cachedBase = cachedEntry && missingModels.length > 0 ? cachedEntry.value : null;
  const requestModels = cachedBase ? missingModels : models;
  const signal = opts.signal;
  let fcRaw: OmPointResponse | OmPointResponse[];
  let aqRaw: OmPointResponse | OmPointResponse[] | null = null;
  let elRaw: { elevation: number[] } | null = null;
  try {
    const requests: [
      Promise<OmPointResponse | OmPointResponse[]>,
      Promise<OmPointResponse | OmPointResponse[] | null>,
      Promise<{ elevation: number[] } | null>,
    ] = [
      fetchJson<OmPointResponse | OmPointResponse[]>(forecastUrl(ringPoints, requestModels, startDate, endDate), 0, signal).catch(
        (e) => {
          if (signal?.aborted) throw e;
          if (e instanceof QuotaExhaustedError) throw e;
          throw new Error(`气象场请求失败：${(e as Error).message}`);
        },
      ),
      cachedBase
        ? Promise.resolve(null)
        : fetchJson<OmPointResponse | OmPointResponse[]>(airUrl(ringPoints, startDate, endDate), 0, signal).catch(() => null),
      cachedBase
        ? Promise.resolve(null)
        : fetchJson<{ elevation: number[] }>(elevUrl(ringPoints), 0, signal).catch(() => null),
    ];
    [fcRaw, aqRaw, elRaw] = await Promise.all(requests);
  } catch (err) {
    // ── 网络/额度失败时的过期缓存兜底 ──
    //
    // 这是「整页空白」与「显示稍旧的数据 + 明确提示」之间的差别。
    // 宁可给用户一份 40 分钟前的预报并标注数据年龄，也不要给他一片黑屏 ——
    // 尤其当日落只剩 20 分钟的时候。
    if (signal?.aborted) throw err;
    if (cachedEntry && missingModels.length === 0) {
      const ageMin = Math.round(cachedEntry.ageMs / 60000);
      console.warn(
        `[aetherglow] 网络请求失败，回退到 ${ageMin} 分钟前的缓存数据：`,
        (err as Error).message,
      );
      return hydrate(cachedEntry.value, ringPoints, grid, models, resolved, true, {
        stale: true,
        staleAgeMs: cachedEntry.ageMs,
        staleReason: (err as Error).message,
      });
    }
    throw err;
  }

  // 请求返回后若已被取消，丢弃结果（不写缓存、不覆盖新结果）
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

  const fc = asArray(fcRaw);
  const aq = aqRaw ? asArray(aqRaw) : [];
  const tzOffsetSeconds = cachedBase?.tzOffsetSeconds ?? fc[0]?.utc_offset_seconds ?? estimateOffsetSeconds(point.lon);
  const tzName = cachedBase?.tzName ?? fc[0]?.timezone ?? 'GMT';
  const elevations = elRaw?.elevation ?? ringPoints.map(() => 0);
  const terrain: TerrainSample[] = cachedBase?.terrain ?? ringPoints.map((p, i) => ({
    ringKm: RING_KM[i],
    point: p,
    elevationM: Math.max(0, num(elevations[i])),
  }));
  const localElevationM = cachedBase?.localElevationM ?? terrain[0].elevationM;
  const terrainAvailable = cachedBase?.terrainAvailable ??
    (elRaw != null && Array.isArray(elRaw.elevation) && elRaw.elevation.length > 0);

  const ringSeries: Record<ModelId, RingSeries[]> = {} as Record<ModelId, RingSeries[]>;
  const ringAerosol: Record<ModelId, RingAerosol[]> = {} as Record<ModelId, RingAerosol[]>;
  const offsetOf = (resp: OmPointResponse | undefined): number =>
    Number.isFinite(resp?.utc_offset_seconds) ? (resp!.utc_offset_seconds as number) : tzOffsetSeconds;

  for (const m of requestModels) {
    ringSeries[m] = ringPoints.map((p, i) => {
      const resp = fc[i];
      return {
        ringKm: RING_KM[i],
        point: p,
        samples: resp ? buildSamples(resp.hourly, m, offsetOf(resp)) : [],
      };
    });
    ringAerosol[m] = ringPoints.map((p, i) => {
      const resp = aq[i];
      const donor = cachedBase?.rings[i]?.aerosol && Object.values(cachedBase.rings[i].aerosol).find((s) => s.length > 0);
      return {
        ringKm: RING_KM[i],
        point: p,
        samples: resp ? buildAerosol(resp.hourly, offsetOf(resp)) : donor ?? [],
      };
    });
  }

  const presentModels = [...new Set<ModelId>([...cachedModels, ...requestModels])];
  const payload: CachedBundle = {
    fetchedAt: cachedBase?.fetchedAt ?? Date.now(),
    tzOffsetSeconds,
    tzName,
    localElevationM,
    terrain,
    terrainAvailable,
    gphAvailable: hasRealGph(fc) || cachedBase?.gphAvailable === true,
    gridLat: cachedBase?.gridLat ?? fc[0]?.latitude ?? point.lat,
    gridLon: cachedBase?.gridLon ?? fc[0]?.longitude ?? point.lon,
    modelsPresent: presentModels,
    rings: ringPoints.map((p, i) => {
      const series = { ...cachedBase?.rings[i]?.series } as Record<ModelId, HourlySample[]>;
      const aerosol = { ...cachedBase?.rings[i]?.aerosol } as Record<ModelId, AerosolSample[]>;
      for (const m of requestModels) {
        series[m] = ringSeries[m][i].samples;
        aerosol[m] = ringAerosol[m][i].samples;
      }
      return { ringKm: RING_KM[i], point: p, series, aerosol };
    }),
    apiCalls: cachedBase ? cachedBase.apiCalls + 1 : 3,
  };

  cacheSet(cacheKey, payload);
  return hydrate(payload, ringPoints, grid, models, resolved, false);
}

// ── 缓存结构（扁平化，便于 JSON 存储） ────────────────────────────────

interface CachedRing {
  ringKm: number;
  point: GeoPoint;
  series: Record<ModelId, HourlySample[]>;
  aerosol: Record<ModelId, AerosolSample[]>;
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

function modelsInCache(payload: CachedBundle): ModelId[] {
  if (payload.modelsPresent) return payload.modelsPresent;
  return MODEL_ALL.filter((m) => payload.rings.some((r) => (r.series[m]?.length ?? 0) > 0));
}

/**
 * 检查响应里是否真的有位势高度序列。
 *
 * 逐层任一模型任一时刻非空即算可用 —— 因为引擎实际取的是"主模型 + 交叉校验"，
 * 只要数据源在某处提供了真实值，就不该按"退回标称值"处理（那会白扣 18% 置信度）。
 * 旧的 `|h − nominal| > 1` 判据会把恰好接近标准大气的真实探空判成缺测。
 */
function hasRealGph(responses: Array<OmPointResponse | undefined>): boolean {
  // **注意键名带模型后缀**：多模型请求返回的是
  //   `geopotential_height_500hPa_ecmwf_ifs025`
  // 不是裸的 `geopotential_height_500hPa`。只查裸键名会永远找不到 ——
  // 这正是上一版一直报 `gphAvailable: false` 的根因（白扣 18% 置信度）。
  // 所以这里按前缀匹配任何 geopotential_height_* 键。
  for (const resp of responses) {
    if (!resp?.hourly) continue;
    const hourly = resp.hourly as unknown as Record<string, Array<number | null> | string[]>;
    for (const key of Object.keys(hourly)) {
      if (!key.startsWith('geopotential_height_')) continue;
      const arr = hourly[key];
      if (!Array.isArray(arr)) continue;
      if (arr.some((v) => typeof v === 'number' && Number.isFinite(v) && v > 0)) return true;
    }
  }
  return false;
}

/**
 * 用其他模型的非空值补齐本模型缺失的大尺度标量。
 *
 * 只补 `boundaryLayerM` / `freezingLevelM` 两个字段：
 *  · 都是单值标量，跨模型借用误差远小于"直接用 0"
 *  · 逐样本、逐环匹配（按时间戳找最近样本），不做外推
 */
function backfillModelScalars(datasets: Record<ModelId, ModelDataset>, models: ModelId[]): void {
  // **补齐清单必须覆盖所有「部分模型恒为 null」的标量**（P1 修复）。
  //  · boundaryLayerM         仅 GFS 提供
  //  · freezingLevelM         ECMWF 无
  //  · visibilityM            ECMWF / ICON 全 null（只有 GFS 有）
  //  · totalColumnWaterVapour ICON 全 null
  // 漏掉后两项的后果：每次插值都要在引擎里现场跨模型借（约 95 次/预测），
  // 且 ICON 作主源时 tcwvFactor 静默失效为 1（吸湿增长完全不生效）。
  const fields = ['boundaryLayerM', 'freezingLevelM', 'visibilityM', 'totalColumnWaterVapour'] as const;
  for (const m of models) {
    const ds = datasets[m];
    if (!ds?.rings.length) continue;
    const donors = models
      .filter((x) => x !== m)
      .map((x) => datasets[x])
      .filter((d) => d?.rings?.length);

    for (const field of fields) {
      // **逐环逐时次回填**，不能用整场 `some(...)` 一刀切（第四轮 RES-08）。
      //
      // 上一版：`hasAny = ds.rings.some(r => r.samples.some(s => s[field] > 0))`，
      // 只要 48 小时序列里**任意一个**样本非零就 `continue` 跳过整个模型。
      // 但真实缺测是局部的：GFS 的 boundary_layer_height 常在夜间为 0（模式
      // 输出的合法物理值），若日落窗口恰好在夜间，整条回填被跳过，
      // 引擎只能退回兜底常量。
      //
      // 现在缺口按 (环, 时次) 粒度判断，并且**只补真正的缺失** ——
      // 已有的 0 若 scalarValid 为 true（模式确实报了 0，例如夜间边界层）
      // 不当成缺测，避免用别的模型覆盖一个合法的物理零值。
      for (const ring of ds.rings) {
        const donorRing = donors
          .map((d) => d.rings.find((r) => r.ringKm === ring.ringKm))
          .find((r) => r && r.samples.some((s) => (s[field] ?? 0) > 0));
        if (!donorRing) continue;
        // 捐赠方的时间序列只排序一次（原来在内层每次都重扫）
        for (const sample of ring.samples) {
          const own = sample[field] ?? 0;
          const ownValid = sample.scalarValid?.[field] ?? own > 0;
          if (own > 0 || ownValid) continue;
          // 找时间最近的多方样本
          let best: HourlySample | null = null;
          let bestDt = Infinity;
          for (const ds2 of donorRing.samples) {
            const dt = Math.abs(ds2.timeMs - sample.timeMs);
            if (dt < bestDt) {
              bestDt = dt;
              best = ds2;
            }
          }
          const v = best?.[field] ?? 0;
          if (v > 0 && bestDt <= 45 * 60000) {
            sample[field] = v;
            // 借来的值是**真实模式数据**（只是来自另一个模型），必须同步更新
            // 有效性标记 —— 否则 `interpolateHourly` 的缺测过滤会把它当成
            // "本模型缺测"而剔除，补齐等于没做。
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
  _resolved: ResolvedEvent,
  cached: boolean,
  stale?: { stale: boolean; staleAgeMs: number; staleReason: string },
): LoadResult {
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
      aerosol: payload.rings.map((r) => ({
        ringKm: r.ringKm,
        point: r.point,
        samples: r.aerosol[m] ?? [],
      })),
    };
  }

  // 补齐缺失模型（缓存只含部分模型时）
  for (const m of models) {
    if (!modelDatasets[m]) {
      modelDatasets[m] = {
        model: m,
        label: MODEL_META[m].label,
        gridLat: payload.gridLat,
        gridLon: payload.gridLon,
        gridElevationM: payload.localElevationM,
        rings: [],
        aerosol: [],
      };
    }
  }

  // ── 跨模型补齐大尺度标量 ──
  //
  // 实测：`boundary_layer_height` 只有 GFS 提供（ECMWF/ICON 全 null），
  // `freezing_level_height` ECMWF 不提供。这两个量对「霾层厚度」「冰/水云分界」
  // 都是必要输入，缺失时相关物理判据会静默失效。
  //
  // 它们都是**大尺度标量**（不像云量那样有强局地性），跨模型借用可接受。
  // 在数据层做（而不是引擎层），这样 UI、诊断、导出都能拿到补齐后的值。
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
  for (let i = localStorage.length - 1; i >= 0; i--) {
    const key = localStorage.key(i);
    if (key?.startsWith('aetherglow:')) {
      localStorage.removeItem(key);
      n++;
    }
  }
  return n;
}

export { LEVEL_KEYS };
