import { useEffect, useId, useRef, useState } from 'react';
import { QUICK_CITIES, searchPlaces, type Place } from '../data/geocode';
import { MODEL_META, offsetAt } from '../data/openMeteo';
import { useStore, todayISOForOffset } from '../state/store';
import type { ModelId, SunMode } from '../engine/types';
import { Dot, Segmented } from './primitives';

export function TopBar() {
  const { query, setQuery, setPoint, toggleModel, load, status, fromCache, lastLoadedAt, tzName, tzOffsetSeconds, bundle, quotaResetAtMs } = useStore();
  const todayISO = (days = 0) => todayISOForOffset(offsetAt(Date.now(), tzName, tzOffsetSeconds), days);
  const [searchOpen, setSearchOpen] = useState(false);
  const [q, setQ] = useState('');
  const [results, setResults] = useState<Place[]>([]);
  const [searching, setSearching] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const boxRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverId = useId();

  const inQuotaCooldown = quotaResetAtMs != null && quotaResetAtMs > now;

  useEffect(() => {
    if (quotaResetAtMs == null || quotaResetAtMs <= Date.now()) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [quotaResetAtMs]);

  useEffect(() => {
    if (!searchOpen) return;
    const box = boxRef.current;
    const onDocMouseDown = (e: MouseEvent) => {
      if (!box) return;
      const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
      if (path.includes(box) || box.contains(e.target as Node)) return;
      setSearchOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSearchOpen(false);
        triggerRef.current?.focus();
      }
    };
    const onFocusOut = (e: FocusEvent) => {
      if (!box) return;
      const next = e.relatedTarget as Node | null;
      if (next && !box.contains(next)) {
        setSearchOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocMouseDown);
    document.addEventListener('keydown', onKeyDown);
    box?.addEventListener('focusout', onFocusOut);
    return () => {
      document.removeEventListener('mousedown', onDocMouseDown);
      document.removeEventListener('keydown', onKeyDown);
      box?.removeEventListener('focusout', onFocusOut);
    };
  }, [searchOpen]);

  useEffect(() => {
    if (!q.trim()) {
      setResults([]);
      setSearching(false);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      if (controller.signal.aborted) return;
      setSearching(true);
      try {
        const found = await searchPlaces(q, 'zh', controller.signal);
        if (!controller.signal.aborted) setResults(found);
      } catch {
        if (!controller.signal.aborted) setResults([]);
      } finally {
        if (!controller.signal.aborted) setSearching(false);
      }
    }, 420);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [q]);

  const pick = (place: Place) => {
    setPoint({ lat: place.latitude, lon: place.longitude }, place.name);
    setSearchOpen(false);
    setQ('');
    setResults([]);
    triggerRef.current?.focus();
  };

  const statusColor =
    status === 'loading'
      ? '#8B5613'
      : status === 'error'
        ? '#A92B3A'
        : status === 'ready'
          ? '#236B5E'
          : '#69645B';

  const statusText =
    status === 'loading'
      ? '正在同步气象场'
      : status === 'error'
        ? '数据请求失败'
        : status === 'ready'
          ? fromCache
            ? '缓存数据'
            : '实时数据'
          : '等待初始化';

  const remainMin = inQuotaCooldown && quotaResetAtMs != null ? Math.ceil((quotaResetAtMs - now) / 60000) : 0;

  return (
    <header className="observatory-topbar double-rule-bottom relative z-40 md:sticky md:top-0">
      <div className="mx-auto max-w-[1440px] px-4 sm:px-6 lg:px-8">
        {/* Classical Gazette Masthead */}
        <div className="flex min-h-[54px] items-center justify-between gap-3 py-2">
          <div className="flex min-w-0 items-center gap-3">
            <img
              src="/illustrations/observatory-emblem.webp"
              alt=""
              width={44}
              height={44}
              className="h-11 w-11 shrink-0 object-contain mix-blend-multiply"
            />
            <div className="min-w-0">
              <div className="brand-wordmark truncate">
                AetherGlow <span>穹霞</span>
              </div>
              <div className="brand-subtitle hidden sm:block">METEOROLOGICAL TWILIGHT ATLAS</div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-3.5">
            <div
              role="status"
              aria-live="polite"
              className="hidden items-center gap-2 text-[12px] text-[#46433D] md:flex"
            >
              <Dot color={statusColor} pulse={status === 'loading'} />
              <span className="font-medium">{statusText}</span>
              {lastLoadedAt && (
                <span className="num text-[#69645B]">
                  / {new Date(lastLoadedAt).toLocaleTimeString('zh-CN', { hour12: false })}
                </span>
              )}
            </div>
            <Segmented<SunMode>
              size="sm"
              ariaLabel="选择朝霞或晚霞"
              value={query.mode}
              onChange={(mode) => setQuery({ mode })}
              options={[
                { value: 'sunrise', label: '朝霞' },
                { value: 'sunset', label: '晚霞' },
              ]}
            />
          </div>
        </div>

        {/* Compact Hairline Control Strip */}
        <div className="control-deck flex flex-wrap items-center gap-2 border-t border-[#1C1B19]/15 py-2.5">
          <div className="relative w-full sm:w-auto" ref={boxRef}>
            <button
              ref={triggerRef}
              type="button"
              onClick={() => setSearchOpen((open) => !open)}
              className="location-button w-full sm:w-[210px] lg:w-[264px]"
              aria-expanded={searchOpen}
              aria-haspopup="dialog"
              aria-controls={popoverId}
            >
              <PinIcon />
              <span className="min-w-0 flex-1 truncate text-left font-medium">{query.label}</span>
              <span className="num hidden shrink-0 text-[11px] text-[#69645B] lg:inline">
                {query.point.lat.toFixed(2)}, {query.point.lon.toFixed(2)}
              </span>
              <ChevronDownIcon />
            </button>

            {searchOpen && (
              <div
                id={popoverId}
                role="dialog"
                aria-label="选择观测地点"
                className="search-popover absolute left-0 top-full z-50 mt-2 max-h-[min(75dvh,540px)] w-[min(388px,calc(100vw-32px))] overflow-y-auto p-3"
              >
                <input
                  autoFocus
                  value={q}
                  onChange={(event) => setQ(event.target.value)}
                  placeholder="搜索城市或地名"
                  aria-label="搜索城市或地名"
                  className="field-input w-full"
                />
                <div className="mt-2 max-h-52 overflow-y-auto">
                  <div role="status" aria-live="polite">
                    {searching && <div className="px-2 py-2 text-[12px] text-[#69645B]">检索中…</div>}
                    {!searching && q.trim() && results.length === 0 && (
                      <div className="px-2 py-2 text-[12px] text-[#69645B]">无匹配结果</div>
                    )}
                  </div>
                  {results.map((place) => (
                    <button key={place.id} type="button" onClick={() => pick(place)} className="search-result">
                      <span className="min-w-0">
                        <span className="block truncate text-[13px] font-medium text-[#1C1B19]">{place.name}</span>
                        <span className="block truncate text-[11.5px] text-[#69645B]">
                          {[place.admin1, place.country].filter(Boolean).join(' · ')}
                        </span>
                      </span>
                      <span className="num shrink-0 text-[11px] text-[#69645B]">
                        {place.latitude.toFixed(2)}, {place.longitude.toFixed(2)}
                      </span>
                    </button>
                  ))}
                </div>
                <div className="mt-2 border-t border-[#1C1B19]/[0.12] pt-2.5">
                  <div className="atlas-kicker mb-1.5">快捷城市</div>
                  <div className="flex flex-wrap gap-1.5">
                    {QUICK_CITIES.map((city) => (
                      <button
                        key={city.en}
                        type="button"
                        onClick={() => {
                          setPoint({ lat: city.lat, lon: city.lon }, city.name);
                          setSearchOpen(false);
                          triggerRef.current?.focus();
                        }}
                        className="chip"
                      >
                        {city.name}
                      </button>
                    ))}
                  </div>
                </div>
                <CoordPicker
                  onApply={(lat, lon) => {
                    setPoint({ lat, lon }, `${lat.toFixed(3)}, ${lon.toFixed(3)}`);
                    setSearchOpen(false);
                    triggerRef.current?.focus();
                  }}
                />
              </div>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <input
              type="date"
              value={query.dateISO}
              min={todayISO(-7)}
              max={todayISO(14)}
              onChange={(event) => event.target.value && setQuery({ dateISO: event.target.value })}
              className="date-input"
              aria-label="预测日期"
            />
            <button
              type="button"
              onClick={() => setQuery({ dateISO: todayISO() })}
              className="quiet-button"
              title="回到观测地的今天"
            >
              今天
            </button>
          </div>

          <div className="source-switch ml-auto flex flex-wrap items-center gap-1" aria-label="气象模型">
            <span className="mr-1 hidden font-mono text-[11px] uppercase tracking-[0.12em] text-[#69645B] lg:inline">
              模型
            </span>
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
                  <Dot color={active ? MODEL_META[model].color : '#7C766C'} />
                  {MODEL_META[model].short}
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => load({ force: true })}
              className="refresh-button"
              title={inQuotaCooldown ? `额度冷却中，约 ${remainMin} 分钟后恢复` : '强制刷新（跳过缓存）'}
              disabled={status === 'loading' || inQuotaCooldown}
            >
              <RefreshIcon spinning={status === 'loading'} />
              <span className="sr-only">刷新数据</span>
            </button>
          </div>
        </div>

        {/* Mobile Status Line */}
        <div
          role="status"
          aria-live="polite"
          className="flex flex-wrap items-center gap-x-2 pb-3 text-[11.5px] text-[#46433D] md:hidden"
        >
          <Dot color={statusColor} pulse={status === 'loading'} />
          <span>{statusText}</span>
          {bundle && (
            <span className="num text-[#69645B]">
              · {bundle.terrain.length} 环 / {query.models.length} 源
            </span>
          )}
          <span className="hidden text-[#69645B] sm:inline">· {tzName}</span>
        </div>
      </div>
    </header>
  );
}

function CoordPicker({ onApply }: { onApply: (lat: number, lon: number) => void }) {
  const [lat, setLat] = useState('39.9042');
  const [lon, setLon] = useState('116.4074');
  const latTrim = lat.trim();
  const lonTrim = lon.trim();
  const latNum = Number(latTrim);
  const lonNum = Number(lonTrim);
  const ok =
    latTrim !== '' &&
    lonTrim !== '' &&
    Number.isFinite(latNum) &&
    Number.isFinite(lonNum) &&
    Math.abs(latNum) <= 90 &&
    Math.abs(lonNum) <= 180;

  return (
    <div className="mt-2.5 border-t border-[#1C1B19]/[0.12] pt-2.5">
      <div className="atlas-kicker mb-1.5">任意经纬度</div>
      <div className="flex items-center gap-1.5">
        <input
          value={lat}
          onChange={(event) => setLat(event.target.value)}
          inputMode="decimal"
          placeholder="纬度"
          aria-label="纬度"
          className="field-input num w-full flex-1"
        />
        <input
          value={lon}
          onChange={(event) => setLon(event.target.value)}
          inputMode="decimal"
          placeholder="经度"
          aria-label="经度"
          className="field-input num w-full flex-1"
        />
        <button
          type="button"
          disabled={!ok}
          onClick={() => ok && onApply(latNum, lonNum)}
          className="quiet-button shrink-0 disabled:cursor-not-allowed disabled:opacity-40"
        >
          定位
        </button>
      </div>
    </div>
  );
}

function PinIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      className="h-4 w-4 shrink-0 text-[#B23A1A]"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      aria-hidden="true"
    >
      <path d="M8 14.5s5-4.6 5-8.2A5 5 0 0 0 3 6.3c0 3.6 5 8.2 5 8.2Z" />
      <circle cx="8" cy="6.2" r="1.8" />
    </svg>
  );
}

function ChevronDownIcon() {
  return (
    <svg
      viewBox="0 0 14 14"
      className="h-3.5 w-3.5 shrink-0 text-[#69645B]"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3.5 5.25L7 8.75l3.5-3.5" />
    </svg>
  );
}

function RefreshIcon({ spinning }: { spinning: boolean }) {
  return (
    <svg
      viewBox="0 0 16 16"
      className={`h-4 w-4 ${spinning ? 'animate-spin' : ''}`}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9" />
      <path d="M13.5 1.8v3.1h-3.1" />
    </svg>
  );
}
