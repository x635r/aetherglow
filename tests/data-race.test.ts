import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchJson, loadForecastBundle } from '../src/data/openMeteo';
import { fetchEnsembleProbability, type EnsembleOptions } from '../src/data/ensemble';
import { fetchOzoneColumn } from '../src/data/ozone';
import type { ModelId } from '../src/engine/types';

const NOW_UTC = new Date();
const EVENT = Date.UTC(NOW_UTC.getUTCFullYear(), NOW_UTC.getUTCMonth(), NOW_UTC.getUTCDate(), 9, 5);
const TODAY_ISO = new Date(EVENT).toISOString().slice(0, 10);

class MemoryStorage {
  private values = new Map<string, string>();
  get length() { return this.values.size; }
  clear() { this.values.clear(); }
  getItem(key: string) { return this.values.get(key) ?? null; }
  key(index: number) { return [...this.values.keys()][index] ?? null; }
  removeItem(key: string) { this.values.delete(key); }
  setItem(key: string, value: string) { this.values.set(key, String(value)); }
}

const API_MODEL: Record<ModelId, string> = {
  ecmwf: 'ecmwf_ifs025',
  gfs: 'gfs_seamless',
  icon: 'icon_seamless',
};

function forecastResponse(models: ModelId[], dateISO: string) {
  return Array.from({ length: 6 }, (_, ring) => {
    const hourly: Record<string, unknown> = { time: [`${dateISO}T17:00`] };
    for (const model of models) {
      hourly[`cloud_cover_600hPa_${API_MODEL[model]}`] = [45];
      hourly[`geopotential_height_600hPa_${API_MODEL[model]}`] = [4200 + ring];
    }
    return {
      latitude: 31.23,
      longitude: 121.47,
      elevation: 4,
      timezone: 'Asia/Shanghai',
      utc_offset_seconds: 28800,
      hourly,
    };
  });
}

function airResponse(dateISO: string) {
  return Array.from({ length: 6 }, () => ({
    utc_offset_seconds: 28800,
    hourly: { time: [`${dateISO}T17:00`], aerosol_optical_depth: [0.2] },
  }));
}

function abortError(): Error {
  const e = new Error('aborted');
  e.name = 'AbortError';
  return e;
}

const ensembleOptions = (lat = 31.23): EnsembleOptions => ({
  point: { lat, lon: 121.47 }, eventMs: EVENT, mode: 'sunset',
  tzOffsetSeconds: 28800, azimuthDeg: 250, altitudeAt: () => -1.5,
});

function responseFor(hourly: Record<string, unknown>, utcOffsetSeconds: number): Record<string, unknown> {
  return { hourly, utc_offset_seconds: utcOffsetSeconds };
}

function memberFields(time: string[], cloudMid?: number[]): Record<string, unknown> {
  const hourly: Record<string, unknown> = { time };
  for (let member = 1; member <= 5; member++) {
    const suffix = `_member${String(member).padStart(2, '0')}`;
    for (const base of ['cloud_cover_low', 'cloud_cover_mid', 'cloud_cover_high']) {
      hourly[`${base}${suffix}`] = time.map((_, i) => base === 'cloud_cover_mid' && cloudMid ? cloudMid[i] : 0);
    }
    for (const base of ['direct_radiation', 'diffuse_radiation', 'precipitation']) {
      hourly[`${base}${suffix}`] = time.map(() => 0);
    }
  }
  return hourly;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('数据请求取消与共享生命周期', () => {
  it('带 signal 的取消不会中止或删除同 URL 的共享请求', async () => {
    const pending: Array<{ signal?: AbortSignal | null; resolve: (r: Response) => void; reject: (e: Error) => void }> = [];
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((resolve, reject) => {
      const signal = init?.signal;
      if (signal?.aborted) {
        reject(abortError());
        return;
      }
      signal?.addEventListener('abort', () => reject(abortError()), { once: true });
      pending.push({ signal, resolve, reject });
    }));
    vi.stubGlobal('fetch', fetchMock);

    const url = 'https://offline.test/same-resource';
    const shared = fetchJson<{ ok: boolean }>(url);
    const ac = new AbortController();
    const cancelled = fetchJson<{ ok: boolean }>(url, 0, ac.signal);
    ac.abort();
    await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const sharedCall = pending.find((p) => !p.signal?.aborted)!;
    sharedCall.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    await expect(shared).resolves.toEqual({ ok: true });
  });

  it('集合取消与共享请求隔离，且全零峰值仍计入概率分母', async () => {
    const pending: Array<{ signal?: AbortSignal | null; resolve: (r: Response) => void; reject: (e: Error) => void }> = [];
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((resolve, reject) => {
      const signal = init?.signal;
      signal?.addEventListener('abort', () => reject(abortError()), { once: true });
      pending.push({ signal, resolve, reject });
    }));
    vi.stubGlobal('fetch', fetchMock);

    const opts = ensembleOptions();
    const shared = fetchEnsembleProbability(opts);
    const ac = new AbortController();
    const cancelled = fetchEnsembleProbability(opts, ac.signal);
    ac.abort();
    await expect(cancelled).resolves.toBeNull();

    const raw = [0, 1, 2].map(() => responseFor(memberFields([`${TODAY_ISO}T17:00`, `${TODAY_ISO}T18:00`]), 28800));
    pending.find((p) => !p.signal?.aborted)!.resolve(new Response(JSON.stringify(raw), { status: 200 }));
    const result = await shared;
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result).not.toBeNull();
    expect(result!.probability).toBe(0);
    expect(result!.members).toBe(5);
    expect(result!.p50).toBe(0);
    expect(Number.isNaN(result!.peakOffsetP50)).toBe(true);
  });

  it('朝霞集合按 -40 至 +20 分钟采样，拒绝无效步长', async () => {
    const raw = [0, 1, 2].map(() => responseFor(memberFields(
      [16, 17, 18].map(h => `${TODAY_ISO}T${h}:00`)), 28800));
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(raw))));
    const offsets = new Set<number>();
    const opts = { ...ensembleOptions(), mode: 'sunrise' as const,
      altitudeAt: (t: number) => { offsets.add((t - EVENT) / 60000); return -1; } };
    expect(await fetchEnsembleProbability({ ...opts, stepMin: 0 })).toBeNull();
    expect(await fetchEnsembleProbability(opts)).not.toBeNull();
    expect([...offsets]).toEqual([-40, -30, -20, -10, 0, 10, 20]);
  });

  it('每个集合环使用自己的时区时间轴，跨时区不会制造假峰值', async () => {
    const fetchMock = vi.fn(() => {
      const raw = [
        responseFor(memberFields([`${TODAY_ISO}T17:00`, `${TODAY_ISO}T18:00`]), 28800),
        // 第二环 +9：16/17 点实际是 07/08 UTC，已在评分窗之前结束。
        responseFor(memberFields([`${TODAY_ISO}T16:00`, `${TODAY_ISO}T17:00`], [100, 0]), 32400),
        responseFor(memberFields([`${TODAY_ISO}T17:00`, `${TODAY_ISO}T18:00`]), 28800),
      ];
      return Promise.resolve(new Response(JSON.stringify(raw), { status: 200 }));
    });
    vi.stubGlobal('fetch', fetchMock);

    // 第二环与整个窗口无交集，不能拿末值冒充事件时刻的晴空。
    expect(await fetchEnsembleProbability(ensembleOptions(31.24))).toBeNull();
  });
});

describe('P1-1 部分模型缓存兜底与 P2-1 臭氧缓存防未来泄露', () => {
  it('P1-1: 部分模型可用时，后续重载与 cacheOnly 均回退至已缓存模型而不硬报错', async () => {
    vi.stubGlobal('localStorage', new MemoryStorage());
    const dateISO = TODAY_ISO;
    const fetchMock = vi.fn((url: string) => {
      if (url.includes('/forecast?')) {
        const requested = new URL(url).searchParams.get('models')?.split(',') ?? [];
        // 模拟 ICON 持续不可用（单模型或合并请求含 icon 均返回 400）
        if (requested.includes(API_MODEL.icon)) {
          return Promise.resolve(new Response('icon unavailable', { status: 400, statusText: 'Bad Request' }));
        }
        const matched = (Object.keys(API_MODEL) as ModelId[]).filter((m) => requested.includes(API_MODEL[m]));
        return Promise.resolve(new Response(JSON.stringify(forecastResponse(matched, dateISO)), { status: 200 }));
      }
      if (url.includes('air-quality-api')) {
        return Promise.resolve(new Response(JSON.stringify(airResponse(dateISO)), { status: 200 }));
      }
      return Promise.resolve(new Response(JSON.stringify({ elevation: [4, 5, 6, 7, 8, 9] }), { status: 200 }));
    });
    vi.stubGlobal('fetch', fetchMock);

    const opts = {
      point: { lat: 31.2304, lon: 121.4737 },
      dateISO,
      mode: 'sunset' as const,
      models: ['ecmwf', 'gfs', 'icon'] as ModelId[],
    };

    // 首次加载：降级逐模型拉取，ecmwf + gfs 成功入缓存，icon 缺失
    const first = await loadForecastBundle(opts);
    expect(first.bundle.models.ecmwf.rings[0].samples).toHaveLength(1);
    expect(first.bundle.models.gfs.rings[0].samples).toHaveLength(1);
    expect(first.bundle.models.icon.rings[0].samples).toHaveLength(0);

    // 二次加载：只补拉缺失的 icon 并失败，必须回退到新鲜部分缓存而非抛错
    const second = await loadForecastBundle(opts);
    expect(second.bundle.cached).toBe(true);
    expect(second.stale).toBe(false);
    expect(second.staleReason).toBeTruthy();
    expect(second.bundle.models.ecmwf.rings[0].samples).toHaveLength(1);
    expect(second.bundle.models.gfs.rings[0].samples).toHaveLength(1);

    // 配额冷却 cacheOnly：必须命中部分缓存而不抛出“无可用本地缓存”
    const cachedOnly = await loadForecastBundle({ ...opts, cacheOnly: true });
    expect(cachedOnly.bundle.cached).toBe(true);
    expect(cachedOnly.stale).toBe(false);
    expect(cachedOnly.bundle.models.ecmwf.rings[0].samples).toHaveLength(1);
    expect(cachedOnly.bundle.models.gfs.rings[0].samples).toHaveLength(1);
  });

  it('同日并发与反向查询分别取各自截止时刻的最近臭氧观测', async () => {
    vi.stubGlobal('localStorage', new MemoryStorage());
    const point = { lat: 31, lon: 121 };
    const am = Date.UTC(2026, 9, 15);
    const pm = am + 36000000;
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      properties: { parameter: { TO3: { '2026101500': 280, '2026101510': 340 } } },
    }))));
    const values = await Promise.all([pm, am].map(t => fetchOzoneColumn(point, t)));
    expect(values.map(v => v?.totalColumnDu)).toEqual([340, 280]);
    expect((await fetchOzoneColumn(point, pm))?.totalColumnDu).toBe(340);
  });

  it('P2-1: 同 UTC 日历史日落缓存不得被更早的日出查询命中（严禁未来信息泄露）', async () => {
    vi.stubGlobal('localStorage', new MemoryStorage());
    const point = { lat: 31.23, lon: 121.47 };
    const sunsetMs = Date.UTC(2026, 9, 15, 10, 0, 0);  // 2026-10-15T10:00Z
    const sunriseMs = Date.UTC(2026, 9, 15, 0, 0, 0);  // 2026-10-15T00:00Z

    const fetchMock = vi.fn(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            properties: {
              parameter: {
                TO3: {
                  '2026101500': 280,
                  '2026101510': 340,
                },
              },
            },
          }),
          { status: 200 },
        ),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    // 先查日落，写入 10:00Z (340 DU) 到对应小时缓存键
    const sunsetRes = await fetchOzoneColumn(point, sunsetMs);
    expect(sunsetRes).not.toBeNull();
    expect(sunsetRes!.totalColumnDu).toBe(340);
    expect(sunsetRes!.observedAtMs).toBe(sunsetMs);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 再查同 UTC 日日出（00:00Z）：不得复用 10:00Z 的未来观测，必须重新拉取并拿到 <= 00:00Z 的 280 DU
    const sunriseRes = await fetchOzoneColumn(point, sunriseMs);
    expect(sunriseRes).not.toBeNull();
    expect(sunriseRes!.observedAtMs).toBeLessThanOrEqual(sunriseMs);
    expect(sunriseRes!.totalColumnDu).toBe(280);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
