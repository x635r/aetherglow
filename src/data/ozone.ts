/**
 * NASA POWER 臭氧总柱量接入
 * ===========================================================================
 * 臭氧 Chappuis 带（400–650nm，双峰 575/603nm）是黄昏天空偏紫偏蓝的重要原因。
 *
 * 数据源：NASA POWER `TO3`（Total Column Ozone，单位 Dobsons）
 *  · CORS: `access-control-allow-origin: *`
 *  · 免 API key，免注册
 *  · 滞后 2–3 天（偶发 4–5 天），查询窗口取 10 天并钳制上界至当前 UTC 时刻
 *  · 显式传 `time-standard=UTC`，并严格过滤未来观测避免信息泄露
 */

const POWER_BASE = 'https://power.larc.nasa.gov/api/temporal/hourly/point';
const OZONE_TIMEOUT_MS = 10_000;

/** NASA POWER 缺测哨兵值 */
const POWER_MISSING = -999;

const OZONE_CACHE_PREFIX = 'aetherglow:o3:v1:';
const OZONE_CACHE_TTL_MS = 12 * 3600 * 1000; // 臭氧变化慢，12h 足够

const ozoneInflight = new Map<string, Promise<OzoneEstimate | null>>();

export interface OzoneEstimate {
  /** 总柱量 (Dobson Unit) */
  totalColumnDu: number;
  /** 观测时刻（UTC ms），用于告知用户数据新鲜度 */
  observedAtMs: number;
  /** 相对目标事件时刻的滞后小时数 */
  lagHours: number;
  source: 'nasa-power';
}

/** 标准大气臭氧柱量 (DU) —— 数据不可用时的保守回退 */
export const OZONE_CLIMATOLOGY_DU = 300;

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
      throw new Error(`Ozone timeout (>${timeoutMs}ms)`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

/**
 * 拉取该点最近可用的臭氧总柱量。
 *
 * @returns 臭氧柱量与数据新鲜度；任何失败返回 null，调用方回退到气候值。
 */
export async function fetchOzoneColumn(
  point: { lat: number; lon: number },
  nearMs: number,
  signal?: AbortSignal,
  force?: boolean,
): Promise<OzoneEstimate | null> {
  if (!Number.isFinite(nearMs)) return null;

  // NASA POWER 为历史再分析产品，不接受未来 end 参数；将查询上界钳制到当前 UTC 时刻
  const queryEndMs = Math.min(nearMs, Date.now());
  const hourKey = Math.floor(queryEndMs / 3600000);
  const cacheKey = `${OZONE_CACHE_PREFIX}${point.lat.toFixed(2)}|${point.lon.toFixed(2)}|${hourKey}`;

  if (!force) {
    try {
      const raw = localStorage.getItem(cacheKey);
      if (raw) {
        const parsed = JSON.parse(raw) as { t: number; v: OzoneEstimate | null };
        if (parsed && parsed.v != null && typeof parsed.t === 'number' && Date.now() - parsed.t < OZONE_CACHE_TTL_MS) {
          if (
            typeof parsed.v.observedAtMs === 'number' &&
            Number.isFinite(parsed.v.observedAtMs) &&
            parsed.v.observedAtMs <= queryEndMs
          ) {
            return {
              ...parsed.v,
              lagHours: Math.max(0, Math.round((nearMs - parsed.v.observedAtMs) / 3600000)),
            };
          }
          // 同 UTC 日更晚的观测（如日落缓存被日出查询命中）不可直接复用，走网络过滤严禁未来信息泄露
        } else {
          // 命中过期或无效缓存时立即清理，避免 localStorage 只增不减
          localStorage.removeItem(cacheKey);
        }
      }
    } catch {
      /* 无缓存也能跑 */
    }
  }

  // 带 AbortSignal 或强制刷新时不共享 in-flight
  const shared = !signal && !force;
  const requestKey = `${cacheKey}|${nearMs}`;
  const existing = shared ? ozoneInflight.get(requestKey) : undefined;
  if (existing) return existing;

  const task = (async (): Promise<OzoneEstimate | null> => {
    const v = await fetchOzoneUncached(point, nearMs, queryEndMs, signal);
    if (v != null) {
      try {
        localStorage.setItem(cacheKey, JSON.stringify({ t: Date.now(), v }));
      } catch {
        /* 配额溢出：放弃缓存 */
      }
    }
    return v;
  })();
  if (shared) ozoneInflight.set(requestKey, task);
  try {
    return await task;
  } finally {
    if (shared && ozoneInflight.get(requestKey) === task) ozoneInflight.delete(requestKey);
  }
}

async function fetchOzoneUncached(
  point: { lat: number; lon: number },
  nearMs: number,
  queryEndMs: number,
  signal?: AbortSignal,
): Promise<OzoneEstimate | null> {
  // 窗口扩至 10 天以覆盖 MERRA-2 偶发的 4–5 天延迟
  const fmt = (ms: number) => {
    const d = new Date(ms);
    return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`;
  };
  const start = fmt(queryEndMs - 10 * 86400000);
  const end = fmt(queryEndMs);

  const q = new URLSearchParams({
    parameters: 'TO3',
    community: 'RE',
    longitude: point.lon.toFixed(4),
    latitude: point.lat.toFixed(4),
    start,
    end,
    'time-standard': 'UTC',
    format: 'JSON',
  });

  let json: unknown;
  try {
    const res = await fetchWithTimeout(
      `${POWER_BASE}?${q}`,
      { headers: { Accept: 'application/json' } },
      OZONE_TIMEOUT_MS,
      signal,
    );
    if (!res.ok) return null;
    json = await res.json();
  } catch {
    return null;
  }

  const param = (json as { properties?: { parameter?: Record<string, Record<string, number>> } })
    ?.properties?.parameter?.TO3;
  if (!param) return null;

  // 取不晚于 nearMs 的最近一个有效 UTC 观测（严禁未来信息泄露）
  let bestObsMs = -Infinity;
  let bestDu = Number.NaN;
  for (const k of Object.keys(param)) {
    if (!/^\d{10}$/.test(k)) continue;
    const v = param[k];
    if (typeof v !== 'number' || v === POWER_MISSING || !Number.isFinite(v) || v <= 0) continue;
    const y = Number(k.slice(0, 4));
    const mo = Number(k.slice(4, 6));
    const d = Number(k.slice(6, 8));
    const h = Number(k.slice(8, 10));
    const obsMs = Date.UTC(y, mo - 1, d, h, 0, 0);
    if (!Number.isFinite(obsMs) || obsMs > queryEndMs) continue;
    if (obsMs > bestObsMs) {
      bestObsMs = obsMs;
      bestDu = v;
    }
  }
  if (!Number.isFinite(bestObsMs) || !Number.isFinite(bestDu)) return null;

  // 合理性检查：150~700 DU
  if (bestDu < 150 || bestDu > 700) return null;

  const lagHours = Math.max(0, Math.round((nearMs - bestObsMs) / 3600000));
  return { totalColumnDu: bestDu, observedAtMs: bestObsMs, lagHours, source: 'nasa-power' };
}
