import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearCache, loadForecastBundle } from '../src/data/openMeteo';
import { parseVerticalCloudProfile } from '../src/engine/SunsetPhysicsEngine';
import type { ModelId } from '../src/engine/types';

class MemoryStorage {
  private values = new Map<string, string>();
  get length() { return this.values.size; }
  clear() { this.values.clear(); }
  getItem(key: string) { return this.values.get(key) ?? null; }
  key(index: number) { return [...this.values.keys()][index] ?? null; }
  removeItem(key: string) { this.values.delete(key); }
  setItem(key: string, value: string) { this.values.set(key, String(value)); }
}

const apiName: Record<ModelId, string> = {
  ecmwf: 'ecmwf_ifs025', gfs: 'gfs_seamless', icon: 'icon_seamless',
};

function forecastResponse(models: ModelId[]) {
  return Array.from({ length: 6 }, (_, ring) => {
    const hourly: Record<string, unknown> = { time: ['2026-11-03T17:00'] };
    for (const model of models) {
      if (model === 'gfs') hourly.visibility_gfs_seamless = [23000];
      hourly[`cloud_cover_600hPa_${apiName[model]}`] = [0];
      hourly[`geopotential_height_600hPa_${apiName[model]}`] = [4200 + ring];
    }
    return {
      latitude: 31.23, longitude: 121.47, elevation: 4,
      timezone: 'Asia/Shanghai', utc_offset_seconds: 28800, hourly,
    };
  });
}

function airResponse() {
  return Array.from({ length: 6 }, () => ({
    utc_offset_seconds: 28800,
    hourly: { time: ['2026-11-03T17:00'], aerosol_optical_depth: [0.2] },
  }));
}

describe('模型子集缓存', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', new MemoryStorage());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('ECMWF 子集之后启用 ECMWF+GFS，只补拉 GFS 并保留合法全零云量', async () => {
    const fetchMock = vi.fn((url: string) => {
      if (url.includes('/forecast?')) {
        const models = (Object.keys(apiName) as ModelId[]).filter((m) =>
          new URL(url).searchParams.get('models')?.split(',').includes(apiName[m]),
        );
        return Promise.resolve(new Response(JSON.stringify(forecastResponse(models)), { status: 200 }));
      }
      if (url.includes('air-quality-api')) {
        return Promise.resolve(new Response(JSON.stringify(airResponse()), { status: 200 }));
      }
      return Promise.resolve(new Response(JSON.stringify({ elevation: [4, 5, 6, 7, 8, 9] }), { status: 200 }));
    });
    vi.stubGlobal('fetch', fetchMock);

    const base = {
      point: { lat: 31.2304, lon: 121.4737 }, dateISO: '2026-11-03', mode: 'sunset' as const,
    };
    const first = await loadForecastBundle({ ...base, models: ['ecmwf'] });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(first.bundle.models.ecmwf.rings[0].samples[0].cloud['600']).toBe(0);
    expect(first.bundle.models.ecmwf.rings[0].samples[0].cloudValid?.['600']).toBe(true);

    const second = await loadForecastBundle({ ...base, models: ['ecmwf', 'gfs'] });
    expect(fetchMock).toHaveBeenCalledTimes(4);
    const lastUrl = fetchMock.mock.calls[3][0] as string;
    expect(new URL(lastUrl).searchParams.get('models')).toBe('gfs_seamless');
    expect(second.bundle.models.ecmwf.rings[0].samples).toHaveLength(1);
    expect(second.bundle.models.gfs.rings).toHaveLength(6);
    expect(second.bundle.models.gfs.rings[0].samples).toHaveLength(1);
    expect(second.bundle.models.gfs.rings[0].samples[0].cloudValid?.['600']).toBe(true);
    const profile = parseVerticalCloudProfile(second.bundle, 'ecmwf', Date.UTC(2026, 10, 3, 9));
    expect(profile.local.visibilityM).toBeCloseTo(23000);
    expect(profile.local.scalarSources.visibilityM).toBe('gfs');
    expect(second.bundle.models.ecmwf.rings[0].samples[0].scalarValid?.visibilityM).toBe(false);
    expect(second.bundle.models.gfs.aerosol[0].samples).toHaveLength(1);
  });
});


describe('统一缓存清理', () => {
  it('clearCache 清理主预报、集合和臭氧缓存，保留其他应用数据', () => {
    vi.stubGlobal('localStorage', new MemoryStorage());
    localStorage.setItem('aetherglow:v4:test', '1');
    localStorage.setItem('aetherglow:ens:v1:test', '1');
    localStorage.setItem('aetherglow:o3:v1:test', '1');
    localStorage.setItem('other-app:key', '1');
    expect(clearCache()).toBe(3);
    expect(localStorage.getItem('other-app:key')).toBe('1');
    expect(localStorage.length).toBe(1);
    vi.unstubAllGlobals();
  });
});
