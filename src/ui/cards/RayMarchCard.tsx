import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { LEVEL_BY_KEY, LEVEL_KEYS, R_EFF_KM, timelineBounds } from '../../engine/constants';
import { sunPosition } from '../../engine/astro';
import { useStore } from '../../state/store';
import { hitTestSection, renderSection, type HitRegion } from '../../render/sectionRenderer';
import { InfoTip } from '../primitives';
import { CLOUD_ROLE_COLORS, CLOUD_ROLE_FILLS, type CloudRoleKey } from '../shared/cloudRoleColors';

/** 时间滑块步进 2 分钟，与引擎采样对齐 */
const STEP = 2;

const SERIF_FONT =
  "'Iowan Old Style', 'Palatino Linotype', 'Songti SC', 'STSong', 'Noto Serif CJK SC', Georgia, serif";

const LEVEL_ROLE_STYLE: Record<CloudRoleKey, { ink: string; bg: string; border: string }> = {
  golden: {
    ink: CLOUD_ROLE_COLORS.golden,
    bg: 'rgba(200, 70, 35, 0.11)',
    border: 'rgba(178, 58, 26, 0.55)',
  },
  high: {
    ink: CLOUD_ROLE_COLORS.high,
    bg: 'rgba(39, 68, 114, 0.11)',
    border: 'rgba(39, 68, 114, 0.50)',
  },
  mid: {
    ink: CLOUD_ROLE_COLORS.mid,
    bg: 'rgba(166, 106, 30, 0.11)',
    border: 'rgba(139, 86, 19, 0.52)',
  },
  low: {
    ink: CLOUD_ROLE_COLORS.low,
    bg: 'rgba(35, 107, 94, 0.10)',
    border: 'rgba(35, 107, 94, 0.48)',
  },
};

export function RayMarchCard() {
  const { prediction: p, bundle, query, resolved, scrubMin, setScrub, focusLevel, setFocusLevel, tzOffsetSeconds } =
    useStore();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [hover, setHover] = useState<{ x: number; y: number; label: string } | null>(null);
  const [playing, setPlaying] = useState(false);
  const hitsRef = useRef<HitRegion[]>([]);

  // ResizeObserver：跟随容器尺寸
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const r = entries[0].contentRect;
      setSize({ w: Math.round(r.width), h: Math.round(r.height) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // 同源快照：只要有 p，全部维度都从 p 取
  const activePoint = p?.point ?? query.point;
  const activeMode = p?.mode ?? query.mode;
  const { startMin: MIN, endMin: MAX } = timelineBounds(activeMode);
  const clampedScrubMin = Math.max(MIN, Math.min(MAX, scrubMin));
  const baseEventMs = p?.eventMs ?? resolved?.eventMs ?? null;
  const activeModel = p?.primaryModel ?? query.primaryModel;
  const activeCot = p?.debug.cotFactor;
  const activeObserverAgl = p?.observerAglM ?? query.observerHeightM;
  const activeTzOffset = p?.timezoneOffsetSeconds ?? tzOffsetSeconds;
  const polarMode = p != null && !p.eventExists;

  useEffect(() => {
    if (scrubMin < MIN) setScrub(MIN);
    else if (scrubMin > MAX) setScrub(MAX);
  }, [MIN, MAX, scrubMin, setScrub]);

  // 极昼/极夜或切换模式时自动停止播放
  useEffect(() => {
    if (polarMode) setPlaying(false);
  }, [polarMode, activeMode]);

  // 时间推演播放循环
  const scrubRef = useRef(clampedScrubMin);
  scrubRef.current = clampedScrubMin;

  useEffect(() => {
    if (!playing || polarMode) return;
    const id = window.setInterval(() => {
      const next = scrubRef.current + STEP;
      setScrub(next > MAX ? MIN : next);
    }, 340);
    return () => window.clearInterval(id);
  }, [playing, polarMode, MIN, MAX, setScrub]);

  const timeMs = useMemo(() => {
    if (baseEventMs == null) return Date.now();
    return baseEventMs + clampedScrubMin * 60000;
  }, [baseEventMs, clampedScrubMin]);

  const sun = useMemo(() => {
    if (!activePoint) return { altitude: 0, azimuth: 0 };
    return sunPosition(timeMs, activePoint.lat, activePoint.lon);
  }, [timeMs, activePoint]);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas || !bundle || size.w === 0 || size.h === 0) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(size.w * dpr);
    canvas.height = Math.round(size.h * dpr);
    canvas.style.width = `${size.w}px`;
    canvas.style.height = `${size.h}px`;

    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    hitsRef.current = renderSection(ctx, size.w, size.h, {
      bundle,
      model: activeModel,
      timeMs,
      sunAltitudeDeg: sun.altitude,
      observerHeightM: activeObserverAgl,
      focusLevel,
      cotFactor: activeCot,
      sightAzimuthDeg: sun.azimuth,
      aod: p?.spectral.available ? p.spectral.aod : undefined,
      ozoneDu: p?.spectral.ozoneMeasured ? p.spectral.ozoneDu : undefined,
    });
  }, [
    bundle,
    size.w,
    size.h,
    activeModel,
    timeMs,
    sun.altitude,
    sun.azimuth,
    activeObserverAgl,
    focusLevel,
    activeCot,
    p?.spectral.available,
    p?.spectral.aod,
    p?.spectral.ozoneMeasured,
    p?.spectral.ozoneDu,
  ]);

  useEffect(() => {
    draw();
  }, [draw]);

  // 交互：悬停显示站点信息
  const onMove = (e: React.PointerEvent) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const r = canvas.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    const best = hitTestSection(hitsRef.current, x, y, 22);
    setHover(best ? { x: best.x, y: best.y, label: best.label } : null);
  };

  const clock = useMemo(() => {
    const d = new Date(timeMs + activeTzOffset * 1000);
    return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
  }, [timeMs, activeTzOffset]);

  const offsetLabel = `${clampedScrubMin >= 0 ? '+' : ''}${clampedScrubMin} min`;
  const sunWord = activeMode === 'sunrise' ? '日出' : '日落';
  const sliderTicks =
    activeMode === 'sunrise' ? [-40, -30, -20, -10, 0, 10, 20] : [-20, -10, 0, 10, 20, 30, 40];

  const nearestVividness = useMemo(() => {
    if (!p || !p.series.length || !p.eventExists) return null;
    const nearest = p.series.reduce((b, s) =>
      Math.abs(s.offsetMin - clampedScrubMin) < Math.abs(b.offsetMin - clampedScrubMin) ? s : b,
    );
    return nearest ? nearest.vividness : null;
  }, [p, clampedScrubMin]);

  const vividnessAccent =
    nearestVividness == null
      ? '#1C1B19'
      : nearestVividness >= 0.45
        ? CLOUD_ROLE_COLORS.golden
        : nearestVividness >= 0.25
          ? CLOUD_ROLE_COLORS.mid
          : '#1C1B19';

  return (
    <section className="atlas-plate col-span-full xl:col-span-8 rounded-[2px] border border-[#1C1B19]/25 bg-[#FAF7F1] text-[#1C1B19] shadow-[0_1px_2px_rgba(28,27,25,0.04)]">
      {/* 古典图版页眉 */}
      <header className="flex items-start justify-between gap-3 border-b border-[#1C1B19]/15 px-4 pt-3.5 pb-2.5 sm:px-5 sm:pt-4">
        <div className="min-w-0">
          <div className="num text-[11px] font-semibold uppercase tracking-[0.16em] text-[#69645B]">
            PLATE II · ATMOSPHERIC RAY-MARCH CROSS-SECTION
          </div>
          <h2
            className="mt-0.5 text-[18px] font-semibold leading-snug tracking-[0.01em] text-[#1C1B19] sm:text-[19px]"
            style={{ fontFamily: SERIF_FONT }}
          >
            大气光路剖面图
          </h2>
          <p className="mt-1 text-[12px] leading-relaxed text-[#46433D] break-anywhere">
            {p
              ? polarMode
                ? `极昼 / 极夜状态 · 本日无${sunWord}事件，以下 0–450km 垂直剖面仅展示当前参考时刻大气结构。`
                : `沿太阳方位角 ${sun.azimuth.toFixed(0)}°（${p.tactical.directionLabel}）的 0–450km 垂直剖面。虚线为等压面与群青地影线，朱红赭金线为受光层光路，胭脂红叉表示被地形切断。`
              : '正在建立光路网格…'}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2 pt-0.5">
          <span className="num hidden rounded-[2px] border border-[#1C1B19]/25 bg-[#EDE7DC] px-2 py-0.5 text-[11px] font-medium text-[#1C1B19] sm:inline-block">
            {polarMode ? '极昼 / 极夜' : `${clock} · ${offsetLabel}`}
          </span>
          <InfoTip
            text={`光路几何 H_ray(d) = H_target + d·tanα + d²/(2·R_eff)，R_eff = ${R_EFF_KM}km（含标准大气折射）。地形高于光线即判定遮挡；右上角「受光」为目标层当前地球本影几何受光比例。`}
          />
        </div>
      </header>

      <div className="px-4 pt-3 pb-4 sm:px-5 sm:pb-5">
        {polarMode && (
          <div className="mb-3 rounded-[2px] border border-[#A66A1E]/45 bg-[#EDE7DC] px-3 py-2 text-[11.5px] text-[#1C1B19]">
            当前站点处于极昼或极夜，本日无{sunWord}事件，光路时间滑块已停用。
          </div>
        )}

        {/* 目标等压面层选择 + 档案图例条 */}
        <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="num mr-0.5 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#69645B]">
              目标层
            </span>
            {LEVEL_KEYS.map((k) => {
              const lv = LEVEL_BY_KEY[k];
              const on = k === focusLevel;
              const tone = LEVEL_ROLE_STYLE[lv.role];
              return (
                <button
                  key={k}
                  type="button"
                  onClick={() => setFocusLevel(k)}
                  aria-pressed={on}
                  className="num inline-flex min-h-[30px] items-center justify-center rounded-[2px] border px-2 py-0.5 text-[11px] font-medium transition-colors sm:min-h-[26px] [@media(pointer:coarse)]:min-h-[36px]"
                  style={{
                    borderColor: on ? tone.border : 'rgba(28, 27, 25, 0.20)',
                    background: on ? tone.bg : '#FAF7F1',
                    color: on ? tone.ink : '#46433D',
                    fontWeight: on ? 600 : 500,
                  }}
                  title={`${lv.label} · 标称 ${lv.nominalM}m`}
                >
                  {lv.hpa}
                  <span className="ml-0.5 opacity-75">hPa</span>
                </button>
              );
            })}
          </div>

          {/* 博物图鉴图例签（与 cloudRoleColors.ts 单一数据源对齐） */}
          <div className="flex flex-wrap items-center gap-1.5">
            {[
              { swatch: CLOUD_ROLE_FILLS.golden, border: CLOUD_ROLE_COLORS.golden, label: '黄金层' },
              { swatch: CLOUD_ROLE_FILLS.high, border: CLOUD_ROLE_COLORS.high, label: '高空卷云' },
              { swatch: CLOUD_ROLE_FILLS.mid, border: CLOUD_ROLE_COLORS.mid, label: '中云' },
              { swatch: CLOUD_ROLE_FILLS.low, border: CLOUD_ROLE_COLORS.low, label: '低云' },
              { swatch: '#56657A', border: '#46433D', label: '入影云' },
              { swatch: '#DDD5C5', border: '#1C1B19', label: '地形' },
            ].map((item) => (
              <span
                key={item.label}
                className="inline-flex items-center gap-1 rounded-[2px] border border-[#1C1B19]/15 bg-[#EDE7DC]/70 px-1.5 py-0.5 text-[11px] text-[#46433D]"
              >
                <span
                  className="h-2 w-2 rounded-[1px] border"
                  style={{ background: item.swatch, borderColor: item.border }}
                />
                {item.label}
              </span>
            ))}
          </div>
        </div>

        {/* 羊皮纸装裱 Canvas 画框 */}
        <div className="rounded-[2px] border border-[#1C1B19]/30 bg-[#FAF7F1] p-1">
          <div
            ref={wrapRef}
            className="relative h-[248px] w-full overflow-hidden border border-[#1C1B19]/[0.12] bg-[#FAF7F1] sm:h-[300px] lg:h-[330px]"
          >
            <canvas
              ref={canvasRef}
              className="absolute inset-0 h-full w-full"
              onPointerMove={onMove}
              onPointerLeave={() => setHover(null)}
              role="img"
              aria-label="大气垂直剖面与三维太阳光路追踪图"
            />
            {hover && (
              <div
                className="pointer-events-none absolute z-20 max-w-[250px] rounded-[2px] border border-[#1C1B19]/30 bg-[#FAF7F1] px-2.5 py-1.5 text-[11px] leading-snug text-[#1C1B19] shadow-md"
                style={{
                  left: Math.max(4, Math.min(hover.x + 11, size.w - 254)),
                  top: hover.y < 52 ? Math.min(hover.y + 12, Math.max(4, size.h - 44)) : Math.max(hover.y - 42, 4),
                }}
              >
                {hover.label}
              </div>
            )}
            {!bundle && (
              <div className="absolute inset-0 grid place-items-center bg-[#FAF7F1]/90 text-[12px] text-[#69645B]">
                正在同步气象场…
              </div>
            )}
          </div>
        </div>

        {/* 时间推演刻度滑块与控制栏 */}
        <div className="mt-3">
          {!polarMode && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#46433D]">
                <span className="num font-medium">
                  {sunWord}前 {Math.abs(MIN)} 分
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setPlaying(false);
                      setScrub(0);
                    }}
                    className="inline-flex min-h-[30px] items-center justify-center rounded-[2px] border border-[#1C1B19]/35 bg-[#FAF7F1] px-2.5 py-0.5 text-[11px] font-medium text-[#1C1B19] transition-colors hover:border-[#C84623] hover:bg-[#EDE7DC] hover:text-[#B23A1A] sm:min-h-[26px] [@media(pointer:coarse)]:min-h-[36px]"
                  >
                    对齐{sunWord}时刻
                  </button>
                  <button
                    type="button"
                    onClick={() => setPlaying((v) => !v)}
                    aria-pressed={playing}
                    className={`inline-flex min-h-[30px] items-center justify-center rounded-[2px] border px-2.5 py-0.5 text-[11px] font-medium transition-colors sm:min-h-[26px] [@media(pointer:coarse)]:min-h-[36px] ${
                      playing
                        ? 'border-[#B23A1A] bg-[#C84623] text-[#FAF7F1]'
                        : 'border-[#1C1B19]/35 bg-[#FAF7F1] text-[#1C1B19] hover:border-[#C84623] hover:bg-[#EDE7DC] hover:text-[#B23A1A]'
                    }`}
                  >
                    {playing ? '暂停' : '播放'}
                  </button>
                </div>
                <span className="num font-medium">后 {MAX} 分</span>
              </div>
              <input
                type="range"
                className="ag-range mt-1.5 w-full accent-[#C84623]"
                min={MIN}
                max={MAX}
                step={STEP}
                value={clampedScrubMin}
                onChange={(e) => {
                  setPlaying(false);
                  setScrub(Number(e.target.value));
                }}
                aria-label="光路时间滑块"
              />
              <div className="num mt-0.5 flex justify-between text-[11px] text-[#69645B]">
                {sliderTicks.map((t) => (
                  <span key={t} className={t === clampedScrubMin ? 'font-bold text-[#B23A1A]' : ''}>
                    {t > 0 ? `+${t}` : t}
                  </span>
                ))}
              </div>
            </>
          )}
          {p && (
            <div className="mt-3 grid grid-cols-2 gap-2 border-t border-[#1C1B19]/[0.12] pt-3 sm:grid-cols-4">
              <MiniStat label="太阳高度" value={`${sun.altitude >= 0 ? '+' : ''}${sun.altitude.toFixed(2)}°`} />
              <MiniStat label="太阳方位" value={`${sun.azimuth.toFixed(0)}°`} />
              <MiniStat label="观测高度" value={`${activeObserverAgl} m AGL`} />
              <MiniStat
                label="此刻鲜艳度"
                value={nearestVividness != null ? nearestVividness.toFixed(2) : '—'}
                accent={vividnessAccent}
              />
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

function MiniStat({ label, value, accent }: { label: string; value: string; accent?: string }) {
  return (
    <div className="rounded-[2px] border border-[#1C1B19]/[0.18] bg-[#EDE7DC]/60 px-2.5 py-1.5">
      <div className="text-[11px] uppercase tracking-[0.11em] text-[#69645B]">{label}</div>
      <div className="num mt-0.5 text-[13px] font-semibold" style={{ color: accent ?? '#1C1B19' }}>
        {value}
      </div>
    </div>
  );
}
