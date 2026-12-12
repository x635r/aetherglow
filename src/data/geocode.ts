/**
 * 地理编码：Open-Meteo Geocoding API（免 Key）
 */

export interface Place {
  id: number;
  name: string;
  latitude: number;
  longitude: number;
  country?: string;
  admin1?: string;
  timezone?: string;
  population?: number;
  label?: string;
}

const GEO_BASE = 'https://geocoding-api.open-meteo.com/v1/search';
const GEO_TIMEOUT_MS = 8_000;
const GEO_CACHE_MAX = 100;
const cache = new Map<string, Place[]>();

function cacheGetLru(key: string): Place[] | undefined {
  const hit = cache.get(key);
  if (hit !== undefined) {
    cache.delete(key);
    cache.set(key, hit);
  }
  return hit;
}

function cacheSetLru(key: string, value: Place[]): void {
  if (value.length === 0) return; // 不缓存空结果
  if (cache.has(key)) cache.delete(key);
  else if (cache.size >= GEO_CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, value);
}

async function fetchGeocodeOnce(name: string, lang: string, signal?: AbortSignal): Promise<Place[]> {
  const params = new URLSearchParams({
    name,
    count: '8',
    language: lang,
    format: 'json',
  });
  const url = `${GEO_BASE}?${params.toString()}`;

  const ac = new AbortController();
  let timedOut = false;
  const onAbort = () => ac.abort();
  if (signal) {
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
    signal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    ac.abort();
  }, GEO_TIMEOUT_MS);

  let res: Response;
  try {
    res = await fetch(url, { headers: { Accept: 'application/json' }, signal: ac.signal });
  } catch (err) {
    if (timedOut && !signal?.aborted) {
      throw new Error('地理编码请求超时');
    }
    throw err;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }

  if (!res.ok) throw new Error(`地理编码失败 (${res.status})`);
  const json = (await res.json()) as { results?: Place[] };
  return (json.results ?? [])
    .filter(
      (p) =>
        p != null &&
        typeof p.name === 'string' &&
        typeof p.latitude === 'number' &&
        Number.isFinite(p.latitude) &&
        Math.abs(p.latitude) <= 90 &&
        typeof p.longitude === 'number' &&
        Number.isFinite(p.longitude) &&
        Math.abs(p.longitude) <= 180,
    )
    .map((p) => ({
      ...p,
      label: [p.name, p.admin1, p.country].filter(Boolean).join(' · '),
    }));
}

export async function searchPlaces(query: string, lang = 'zh', signal?: AbortSignal): Promise<Place[]> {
  const q = query.trim();
  if (!q) return [];

  // 纯 ASCII 查询自动使用 language=en 提高英文城市命中率
  const effectiveLang = /^[\x00-\x7F]+$/.test(q) ? 'en' : lang;
  const key = `${q}|${effectiveLang}`;
  const hit = cacheGetLru(key);
  if (hit) return hit;

  let out = await fetchGeocodeOnce(q, effectiveLang, signal);

  // 中文空结果时去除尾部常见行政后缀（省/市/区/县）回退二次搜索
  if (out.length === 0 && effectiveLang.startsWith('zh')) {
    const stripped = q.replace(/[省市区县]+$/, '').trim();
    if (stripped && stripped !== q) {
      out = await fetchGeocodeOnce(stripped, effectiveLang, signal);
    }
  }

  if (out.length > 0) {
    cacheSetLru(key, out);
  }
  return out;
}

/** 内置城市快捷入口 */
export const QUICK_CITIES: Array<{ name: string; en: string; lat: number; lon: number; note: string }> = [
  { name: '上海', en: 'Shanghai', lat: 31.2304, lon: 121.4737, note: '东海之滨' },
  { name: '北京', en: 'Beijing', lat: 39.9042, lon: 116.4074, note: '华北平原' },
  { name: '广州', en: 'Guangzhou', lat: 23.1291, lon: 113.2644, note: '珠三角' },
  { name: '成都', en: 'Chengdu', lat: 30.5728, lon: 104.0668, note: '四川盆地' },
  { name: '拉萨', en: 'Lhasa', lat: 29.652, lon: 91.1721, note: '高原 3650m' },
  { name: '乌鲁木齐', en: 'Urumqi', lat: 43.8256, lon: 87.6168, note: '准噶尔' },
  { name: '三亚', en: 'Sanya', lat: 18.2528, lon: 109.5119, note: '热带海岛' },
  { name: '哈尔滨', en: 'Harbin', lat: 45.8038, lon: 126.5349, note: '高纬' },
  { name: '昆明', en: 'Kunming', lat: 24.8801, lon: 102.8329, note: '云贵高原' },
  { name: '深圳', en: 'Shenzhen', lat: 22.5431, lon: 114.0579, note: '南海沿岸' },
];
