import { useEffect, useRef, useState } from 'react';
import { QUICK_CITIES, searchPlaces, type Place } from '../data/geocode';
import { MODEL_META } from '../data/openMeteo';
import { useStore, todayISO } from '../state/store';
import type { ModelId, SunMode } from '../engine/types';
import { Dot, Segmented } from './primitives';

export function TopBar() {
  const { query, setQuery, setPoint, toggleModel, load, status, fromCache, lastLoadedAt, tzName, bundle } = useStore();
  const [searchOpen, setSearchOpen] = useState(false);
  const [q, setQ] = useState('');
  const [results, setResults] = useState<Place[]>([]);
  const [searching, setSearching] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDoc = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setSearchOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, []);

  useEffect(() => {
    if (!q.trim()) {
      setResults([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      setSearching(true);
      try {
        const found = await searchPlaces(q);
        if (!cancelled) setResults(found);
      } catch {
        if (!cancelled) setResults([]);
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 420);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [q]);

  const pick = (place: Place) => {
    setPoint({ lat: place.latitude, lon: place.longitude }, place.name);
    setSearchOpen(false);
    setQ('');
    setResults([]);
  };

  const statusColor = status === 'loading' ? '#f2b880' : status === 'error' ? '#ff7b87' : status === 'ready' ? '#80cfc3' : '#66748a';
  const statusText = status === 'loading'
    ? '正在同步气象场'
    : status === 'error'
      ? '数据请求失败'
      : status === 'ready'
        ? fromCache ? '缓存数据' : '实时数据'
        : '等待初始化';

  return (
    <header className="observatory-topbar sticky top-0 z-40">
      <div className="mx-auto max-w-[1440px] px-4 sm:px-6 lg:px-8">
        <div className="flex min-h-[68px] items-center justify-between gap-3 py-3">
          <div className="flex min-w-0 items-center gap-3">
            <BrandMark />
            <div className="min-w-0">
              <div className="brand-wordmark truncate">AetherGlow <span>穹霞</span></div>
              <div className="brand-subtitle hidden sm:block">TWILIGHT OBSERVATORY</div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-3">
            <div className="hidden items-center gap-2 text-[12px] text-slate-400 md:flex">
              <Dot color={statusColor} pulse={status === 'loading'} />
              <span>{statusText}</span>
              {lastLoadedAt && <span className="num text-slate-600">/ {new Date(lastLoadedAt).toLocaleTimeString('zh-CN', { hour12: false })}</span>}
            </div>
            <Segmented<SunMode>
              size="sm"
              ariaLabel="选择朝霞或晚霞"
              value={query.mode}
              onChange={(mode) => setQuery({ mode })}
              options={[{ value: 'sunrise', label: '朝霞' }, { value: 'sunset', label: '晚霞' }]}
            />
          </div>
        </div>

        <div className="control-deck flex flex-wrap items-center gap-2 border-t border-white/[0.055] py-2.5">
          <div className="relative w-full sm:w-auto" ref={boxRef}>
            <button
              type="button"
              onClick={() => setSearchOpen((open) => !open)}
              className="location-button w-full sm:w-[258px]"
              aria-expanded={searchOpen}
            >
              <PinIcon />
              <span className="min-w-0 flex-1 truncate text-left">{query.label}</span>
              <span className="num hidden shrink-0 text-[11px] text-slate-500 lg:inline">
                {query.point.lat.toFixed(2)}, {query.point.lon.toFixed(2)}
              </span>
              <span className="text-slate-600">⌄</span>
            </button>

            {searchOpen && (
              <div className="search-popover absolute left-0 top-full z-50 mt-2 w-[min(380px,calc(100vw-32px))] p-3">
                <input
                  autoFocus
                  value={q}
                  onChange={(event) => setQ(event.target.value)}
                  placeholder="搜索城市或地名"
                  className="field-input w-full"
                />
                <div className="mt-2 max-h-52 overflow-y-auto">
                  {searching && <div className="px-2 py-2 text-[12px] text-slate-500">检索中…</div>}
                  {!searching && q.trim() && results.length === 0 && <div className="px-2 py-2 text-[12px] text-slate-500">无匹配结果</div>}
                  {results.map((place) => (
                    <button key={place.id} type="button" onClick={() => pick(place)} className="search-result">
                      <span className="min-w-0">
                        <span className="block truncate text-[13px] text-slate-100">{place.name}</span>
                        <span className="block truncate text-[11px] text-slate-500">{[place.admin1, place.country].filter(Boolean).join(' · ')}</span>
                      </span>
                      <span className="num shrink-0 text-[11px] text-slate-500">{place.latitude.toFixed(2)}, {place.longitude.toFixed(2)}</span>
                    </button>
                  ))}
                </div>
                <div className="mt-2 border-t border-white/[0.07] pt-2.5">
                  <div className="mb-1.5 text-[11px] font-medium text-slate-500">快捷城市</div>
                  <div className="flex flex-wrap gap-1.5">
                    {QUICK_CITIES.map((city) => (
                      <button
                        key={city.en}
                        type="button"
                        onClick={() => {
                          setPoint({ lat: city.lat, lon: city.lon }, city.name);
                          setSearchOpen(false);
                        }}
                        className="chip hover:border-amber-300/40 hover:text-amber-200"
                      >
                        {city.name}
                      </button>
                    ))}
                  </div>
                </div>
                <CoordPicker onApply={(lat, lon) => {
                  setPoint({ lat, lon }, `${lat.toFixed(3)}, ${lon.toFixed(3)}`);
                  setSearchOpen(false);
                }} />
              </div>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <input
              type="date"
              value={query.dateISO}
              min={todayISO(-7)}
              max={todayISO(15)}
              onChange={(event) => event.target.value && setQuery({ dateISO: event.target.value })}
              className="date-input"
              aria-label="预测日期"
            />
            <button type="button" onClick={() => setQuery({ dateISO: todayISO() })} className="quiet-button" title="回到今天">今天</button>
          </div>

          <div className="source-switch ml-auto flex flex-wrap items-center gap-1" aria-label="气象模型">
            <span className="mr-1 hidden text-[11px] text-slate-500 lg:inline">模型</span>
            {(['ecmwf', 'gfs', 'icon'] as ModelId[]).map((model) => {
              const active = query.models.includes(model);
              return (
                <button
                  key={model}
                  type="button"
                  onClick={() => toggleModel(model)}
                  className="source-button"
                  data-active={active}
                  title={`${MODEL_META[model].label}${query.primaryModel === model ? '（主源）' : ''}`}
                  aria-pressed={active}
                >
                  <Dot color={active ? MODEL_META[model].color : '#475569'} />
                  {MODEL_META[model].short}
                </button>
              );
            })}
            <button type="button" onClick={() => load({ force: true })} className="refresh-button" title="强制刷新（跳过缓存）" disabled={status === 'loading'}>
              <RefreshIcon spinning={status === 'loading'} />
              <span className="sr-only">刷新数据</span>
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-x-2 pb-2 text-[11px] text-slate-600 md:hidden">
          <Dot color={statusColor} pulse={status === 'loading'} />
          <span>{statusText}</span>
          {bundle && <span>· {bundle.terrain.length} 环 / {query.models.length} 源</span>}
          <span className="hidden sm:inline">· {tzName}</span>
        </div>
      </div>
    </header>
  );
}

function CoordPicker({ onApply }: { onApply: (lat: number, lon: number) => void }) {
  const [lat, setLat] = useState('39.9042');
  const [lon, setLon] = useState('116.4074');
  const ok = Math.abs(Number(lat)) <= 90 && Math.abs(Number(lon)) <= 180 && lat !== '' && lon !== '';
  return (
    <div className="mt-2.5 border-t border-white/[0.07] pt-2.5">
      <div className="mb-1.5 text-[11px] font-medium text-slate-500">任意经纬度</div>
      <div className="flex items-center gap-1.5">
        <input value={lat} onChange={(event) => setLat(event.target.value)} inputMode="decimal" placeholder="纬度" className="field-input num" />
        <input value={lon} onChange={(event) => setLon(event.target.value)} inputMode="decimal" placeholder="经度" className="field-input num" />
        <button type="button" disabled={!ok} onClick={() => onApply(Number(lat), Number(lon))} className="quiet-button shrink-0 disabled:opacity-40">定位</button>
      </div>
    </div>
  );
}

function BrandMark() {
  return (
    <div className="brand-mark" aria-hidden="true">
      <svg viewBox="0 0 40 40" className="h-10 w-10">
        <circle cx="20" cy="19" r="7" fill="currentColor" opacity="0.9" />
        <path d="M6 26h28M9 31h22" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" opacity="0.65" />
        <path d="M20 5v4M8 10l3 3M32 10l-3 3" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" opacity="0.55" />
      </svg>
    </div>
  );
}

function PinIcon() {
  return (
    <svg viewBox="0 0 16 16" className="h-4 w-4 shrink-0 text-amber-200/70" fill="none" stroke="currentColor" strokeWidth="1.3">
      <path d="M8 14.5s5-4.6 5-8.2A5 5 0 0 0 3 6.3c0 3.6 5 8.2 5 8.2Z" />
      <circle cx="8" cy="6.2" r="1.8" />
    </svg>
  );
}

function RefreshIcon({ spinning }: { spinning: boolean }) {
  return (
    <svg viewBox="0 0 16 16" className={`h-4 w-4 ${spinning ? 'animate-spin' : ''}`} fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
      <path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9" />
      <path d="M13.5 1.8v3.1h-3.1" />
    </svg>
  );
}
