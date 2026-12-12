import { useEffect, useMemo, useRef } from 'react';
import {
  Chart as ChartJS,
  LineController,
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  Filler,
  Tooltip,
  type ChartOptions,
  type ChartData,
} from 'chart.js';
import { MODEL_META } from '../../data/openMeteo';
import { timelineBounds } from '../../engine/constants';
import type { ModelId, SunsetPredictionOutput } from '../../engine/types';
import { InfoTip } from '../primitives';
import { CLOUD_ROLE_COLORS, CLOUD_ROLE_LABELS, type CloudRoleKey } from '../shared/cloudRoleColors';

ChartJS.register(LineController, CategoryScale, LinearScale, PointElement, LineElement, Filler, Tooltip);

const SERIF_FONT =
  "'Iowan Old Style', 'Palatino Linotype', 'Songti SC', 'STSong', 'Noto Serif CJK SC', Georgia, serif";

/** 矿物颜料对照色：确保在 #FAF7F1 浅羊皮纸上满足 WCAG AA/AAA 对比度 */
const ARCHIVAL_MODEL_COLOR: Record<ModelId, string> = {
  ecmwf: '#236B5E', // 矿物石绿
  gfs: '#8B5613', // 矿物赭金（深墨校准）
  icon: '#274472', // 暮光群青
};

/** 轻量 Chart.js v4 包装：单实例生命周期、安全增量更新、温润羊皮纸配色 */
function LineChart({
  data,
  suggestedMax,
  seriesOffsets,
  height,
}: {
  data: ChartData<'line'>;
  suggestedMax: number;
  seriesOffsets: number[];
  height: number;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const chart = useRef<ChartJS<'line'> | null>(null);
  const offsetsRef = useRef<number[]>(seriesOffsets);
  offsetsRef.current = seriesOffsets;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const options: ChartOptions<'line'> = {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      interaction: { mode: 'index', intersect: false },
      layout: { padding: { top: 6, right: 6, bottom: 0, left: 0 } },
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: '#FAF7F1',
          borderColor: 'rgba(28, 27, 25, 0.28)',
          borderWidth: 1,
          titleColor: '#1C1B19',
          bodyColor: '#46433D',
          titleFont: { size: 11.5, family: 'JetBrains Mono, monospace', weight: 'bold' },
          bodyFont: { size: 11.5, family: 'JetBrains Mono, monospace' },
          padding: 9,
          cornerRadius: 2,
          boxWidth: 8,
          boxHeight: 8,
          callbacks: {
            title: (items) => (items[0] ? `T0 ${items[0].label} min` : ''),
            label: (item) => ` ${item.dataset.label}: ${Number(item.raw).toFixed(2)}`,
          },
        },
      },
      scales: {
        x: {
          grid: { color: 'rgba(28, 27, 25, 0.10)', drawTicks: false },
          border: { color: 'rgba(28, 27, 25, 0.24)', width: 1 },
          ticks: {
            autoSkip: false,
            color: '#46433D',
            font: { size: 11.5, family: 'JetBrains Mono, monospace' },
            maxRotation: 0,
            padding: 5,
            callback: (_v) => {
              const idx = typeof _v === 'number' ? _v : Number(_v);
              const off = offsetsRef.current[idx];
              return off !== undefined && off % 10 === 0 ? `${off > 0 ? '+' : ''}${off}` : '';
            },
          },
        },
        y: {
          beginAtZero: true,
          suggestedMax,
          grid: { color: 'rgba(28, 27, 25, 0.10)', drawTicks: false },
          border: { color: 'rgba(28, 27, 25, 0.24)', width: 1 },
          ticks: {
            color: '#46433D',
            font: { size: 11.5, family: 'JetBrains Mono, monospace' },
            maxTicksLimit: 5,
            padding: 6,
          },
        },
      },
    };

    const c = new ChartJS<'line'>(el, { type: 'line', data, options });
    chart.current = c;
    return () => {
      c.destroy();
      if (chart.current === c) chart.current = null;
    };
    // 只在挂载时创建；后续通过下方 effect 增量更新数据与刻度
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const c = chart.current;
    if (!c) return;
    c.data = data;
    if (c.options.scales?.y) {
      c.options.scales.y.suggestedMax = suggestedMax;
    }
    c.update('none');
  }, [data, suggestedMax]);

  useEffect(() => {
    chart.current?.resize();
  }, [height]);

  return (
    <div className="relative w-full" style={{ height }}>
      <canvas ref={ref} role="img" aria-label="霞光鲜艳度时间曲线" />
    </div>
  );
}

export function TimelineCard({ p }: { p: SunsetPredictionOutput }) {
  const series = p.series ?? [];
  const labels = useMemo(() => series.map((s) => `${s.offsetMin > 0 ? '+' : ''}${s.offsetMin}`), [series]);
  const seriesOffsets = useMemo(() => series.map((s) => s.offsetMin), [series]);

  const data: ChartData<'line'> = useMemo(
    () => ({
      labels,
      datasets: [
        {
          label: `主源 (${MODEL_META[p.primaryModel].short})`,
          data: series.map((s) => Number(s.vividness.toFixed(3))),
          borderColor: '#C84623',
          borderWidth: 2.2,
          pointRadius: 0,
          pointHoverRadius: 4,
          pointHoverBackgroundColor: '#C84623',
          pointHoverBorderColor: '#FAF7F1',
          pointHoverBorderWidth: 1.5,
          tension: 0.34,
          fill: true,
          backgroundColor: (ctx) => {
            const { chart } = ctx;
            const area = chart.chartArea;
            if (!area) return 'rgba(200, 70, 35, 0.14)';
            const g = chart.ctx.createLinearGradient(0, area.top, 0, area.bottom);
            g.addColorStop(0, 'rgba(200, 70, 35, 0.24)');
            g.addColorStop(0.55, 'rgba(166, 106, 30, 0.11)');
            g.addColorStop(1, 'rgba(250, 247, 241, 0.0)');
            return g;
          },
        },
        ...p.modelPeaks
          .filter((m) => m.model !== p.primaryModel)
          .map((m) => ({
            label: MODEL_META[m.model].short,
            data: m.series.map((v) => Number(v.toFixed(3))),
            borderColor: ARCHIVAL_MODEL_COLOR[m.model] ?? '#274472',
            borderWidth: 1.45,
            borderDash: [4, 3],
            pointRadius: 0,
            pointHoverRadius: 3,
            pointHoverBackgroundColor: ARCHIVAL_MODEL_COLOR[m.model] ?? '#274472',
            pointHoverBorderColor: '#FAF7F1',
            pointHoverBorderWidth: 1.2,
            tension: 0.34,
            fill: false,
          })),
      ],
    }),
    [p, labels, series],
  );

  const suggestedMax = Math.max(1.0, p.timeline.peakVividness * 1.3);
  const peakIdx = series.length
    ? series.reduce((b, s, i) => (s.vividness > series[b].vividness ? i : b), 0)
    : -1;
  const peakOff = peakIdx >= 0 ? series[peakIdx].offsetMin : 0;
  const onsetOff = p.timeline.onsetMs ? Math.round((p.timeline.onsetMs - p.eventMs) / 60000) : null;
  const endOff = p.timeline.endMs ? Math.round((p.timeline.endMs - p.eventMs) / 60000) : null;

  const { startMin, endMin } = p.mode ? timelineBounds(p.mode) : { startMin: -20, endMin: 40 };
  const pct = (min: number) => ((min - startMin) / (endMin - startMin)) * 100;
  const clampPct = (min: number) => Math.max(0, Math.min(100, pct(min)));
  const axisTicks = p.mode === 'sunrise' ? [-40, -20, 0, 20] : [-20, 0, 20, 40];
  const refTicks = p.mode === 'sunrise' ? [-35, -20, 0] : [0, 20, 35];
  const sunWord = p.mode === 'sunrise' ? '日出' : '日落';

  const afterglowWin = p.timeline.afterglowWindow;
  const afterglowLeft = afterglowWin ? clampPct(afterglowWin.fromMin) : null;
  const afterglowRight = afterglowWin ? clampPct(afterglowWin.toMin) : null;

  const maxContrib = Math.max(...p.layers.map((x) => x.contribution), 1e-6);

  return (
    <section
      className="atlas-plate col-span-full xl:col-span-7 flex flex-col rounded-[2px] border border-[rgba(28,27,25,0.24)] bg-[#FAF7F1] text-[#1C1B19] shadow-[0_1px_2px_rgba(28,27,25,0.04)]"
      aria-label="PLATE IV · 分钟级霞光演变"
    >
      {/* ── 图版眉题 ── */}
      <header className="border-b border-[rgba(28,27,25,0.18)] px-4 pt-4 pb-3 sm:px-5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="num flex flex-wrap items-center gap-x-2 text-[11.5px] font-semibold uppercase tracking-[0.14em] text-[#69645B]">
              <span className="text-[#B23A1A]">PLATE IV</span>
              <span aria-hidden="true">·</span>
              <span>TWILIGHT CHRONOLOGY</span>
            </div>
            <h2
              className="mt-1 text-[19px] font-semibold leading-snug tracking-[0.01em] text-[#1C1B19]"
              style={{ fontFamily: SERIF_FONT }}
            >
              分钟级霞光演变
            </h2>
            <p className="mt-0.5 text-[12px] leading-snug text-[#46433D] break-anywhere">
              T0 = {sunWord}时刻 · 每 2 分钟一帧 · 虚线为对照模型
            </p>
          </div>
          <div className="shrink-0 pt-0.5">
            <InfoTip text="曲线为 31 帧 × 10 层的光路积分结果。只统计主峰所在的连续窗口，起烧/结束阈值取 max(0.12, 峰值的 35%)；晨前霞与二烧指数为高云受光等条件的相对评分，未经概率校准。窗口按太阳高度角 −1.4° ~ −7.4° 自动选取，无有效峰值时不显示时间窗。" />
          </div>
        </div>
      </header>

      <div className="flex-1 px-4 pt-3.5 pb-4 sm:px-5 sm:pb-5">
        {!p.eventExists ? (
          <div className="my-2 rounded-[2px] border border-[rgba(139,86,19,0.35)] border-l-[3px] border-l-[#8B5613] bg-[#EDE7DC] p-4 text-[12.5px] leading-relaxed text-[#1C1B19]">
            <div className="font-semibold" style={{ fontFamily: SERIF_FONT }}>
              极昼 / 极夜状态 · 无常规{sunWord}时间轴
            </div>
            <p className="mt-1 text-[12px] text-[#46433D]">
              当前日期太阳未跨越地平线，不存在以 T0（{sunWord}时刻）为基准的起烧、一烧峰值与二烧演变窗口。
            </p>
          </div>
        ) : (
          <>
            {/* ── 墨线关键相位账簿条 ── */}
            <div className="mb-3.5 grid grid-cols-3 divide-x divide-[rgba(28,27,25,0.14)] border-y border-[rgba(28,27,25,0.22)] bg-[#EDE7DC]/45">
              <PhaseStat
                label="起烧"
                sub="ONSET"
                value={onsetOff !== null ? `${onsetOff >= 0 ? '+' : ''}${onsetOff}′` : '—'}
              />
              <PhaseStat
                label={p.mode === 'sunrise' ? '朝霞峰值' : '一烧峰值'}
                sub="PEAK"
                value={peakIdx >= 0 ? `${peakOff >= 0 ? '+' : ''}${peakOff}′` : '—'}
                accent="#B23A1A"
                active={peakIdx >= 0}
              />
              <PhaseStat
                label={p.mode === 'sunrise' ? '晨前霞指数' : '二烧指数'}
                sub={
                  afterglowWin
                    ? `${afterglowWin.fromMin >= 0 ? '+' : ''}${afterglowWin.fromMin}′~${afterglowWin.toMin >= 0 ? '+' : ''}${afterglowWin.toMin}′`
                    : 'AFTERGLOW'
                }
                value={`${Math.round(p.timeline.afterglowProbability * 100)}/100`}
                accent="#274472"
                active={p.timeline.afterglowProbability >= 0.45}
              />
            </div>

            {/* ── 纸面墨线鲜艳度曲线 ── */}
            {series.length > 0 ? (
              <div className="rounded-[2px] border border-[rgba(28,27,25,0.14)] bg-[#FAF7F1] px-2 pt-2 pb-1.5">
                <LineChart data={data} suggestedMax={suggestedMax} seriesOffsets={seriesOffsets} height={154} />
              </div>
            ) : (
              <div className="grid h-[154px] place-items-center rounded-[2px] border border-[rgba(28,27,25,0.14)] bg-[#EDE7DC]/40 text-[12px] text-[#69645B]">
                暂无时间序列采样数据
              </div>
            )}

            {/* ── 自绘典雅图例 ── */}
            <div className="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-b border-[rgba(28,27,25,0.12)] pb-2.5">
              <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1">
                <span className="flex items-center gap-1.5 text-[11.5px] font-medium text-[#1C1B19]">
                  <span className="h-[2.5px] w-4 bg-[#C84623]" aria-hidden="true" />
                  主源 · {MODEL_META[p.primaryModel].short}
                </span>
                {p.modelPeaks
                  .filter((m) => m.model !== p.primaryModel)
                  .map((m) => (
                    <span key={m.model} className="flex items-center gap-1.5 text-[11.5px] text-[#46433D]">
                      <span
                        className="h-0 w-4 border-t-[1.5px] border-dashed"
                        style={{ borderColor: ARCHIVAL_MODEL_COLOR[m.model] ?? '#274472' }}
                        aria-hidden="true"
                      />
                      {MODEL_META[m.model].short}
                    </span>
                  ))}
              </div>
              {afterglowWin && (
                <span className="num inline-flex items-center gap-1 text-[11.5px] font-medium text-[#274472]">
                  <span className="inline-block h-2 w-2 rounded-[1px] bg-[#274472]/75" aria-hidden="true" />
                  {p.mode === 'sunrise' ? '晨前霞窗' : '二烧窗'} {afterglowWin.fromMin >= 0 ? '+' : ''}
                  {afterglowWin.fromMin}′~{afterglowWin.toMin >= 0 ? '+' : ''}
                  {afterglowWin.toMin}′
                </span>
              )}
            </div>

            {/* ── 对称时间窗口标尺 ── */}
            <div className="mt-3.5">
              <div className="mb-1.5 flex items-center justify-between text-[11.5px]">
                <span className="num font-semibold uppercase tracking-[0.11em] text-[#46433D]">
                  有效烧霞窗口
                </span>
                <span className="num text-[#69645B]">
                  {p.timeline.durationMin > 0 ? `持续约 ${Math.round(p.timeline.durationMin)} 分钟` : '无显著持续窗口'}
                </span>
              </div>

              <div className="relative h-2.5 w-full overflow-visible rounded-[1px] border border-[rgba(28,27,25,0.18)] bg-[#E5DED0]">
                {/* 二烧（紫霞）暮光群青区段 */}
                {afterglowLeft !== null && afterglowRight !== null && afterglowRight > afterglowLeft && (
                  <div
                    className="absolute inset-y-0"
                    style={{
                      left: `${afterglowLeft}%`,
                      width: `${afterglowRight - afterglowLeft}%`,
                      background: 'rgba(39, 68, 114, 0.24)',
                    }}
                  />
                )}
                {/* 主烧霞窗口：赭金 → 矿物朱红 */}
                {onsetOff !== null && endOff !== null && endOff > onsetOff && (
                  <div
                    className="absolute inset-y-0"
                    style={{
                      left: `${clampPct(onsetOff)}%`,
                      width: `${Math.max(0, clampPct(endOff) - clampPct(onsetOff))}%`,
                      background: 'linear-gradient(90deg, rgba(166,106,30,0.68), #C84623)',
                    }}
                  />
                )}
                {/* 墨线参考刻度 */}
                {refTicks.map((t) => (
                  <span
                    key={t}
                    className={`absolute top-1/2 -translate-y-1/2 ${
                      t === 0 ? 'h-4 w-[1.5px] bg-[#1C1B19]/75' : 'h-3 w-px bg-[#1C1B19]/40'
                    }`}
                    style={{ left: `${clampPct(t)}%` }}
                  />
                ))}
                {/* 峰值刻点 */}
                {peakIdx >= 0 && (
                  <span
                    className="absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-[1.5px] border-[#FAF7F1] bg-[#C84623] shadow-[0_0_0_1px_rgba(28,27,25,0.45)]"
                    style={{ left: `${clampPct(peakOff)}%` }}
                    title={`峰值 T0 ${peakOff >= 0 ? '+' : ''}${peakOff}′`}
                  />
                )}
              </div>

              <div className="num relative mt-1.5 h-4 text-[11.5px] text-[#46433D]">
                {axisTicks.map((tick, idx) => {
                  const isFirst = idx === 0;
                  const isLast = idx === axisTicks.length - 1;
                  const posClass = isFirst
                    ? 'left-0'
                    : isLast
                      ? 'right-0'
                      : '-translate-x-1/2';
                  const toneClass =
                    tick === 0 && Math.abs(peakOff) <= 6
                      ? 'font-bold text-[#B23A1A]'
                      : tick === 0
                        ? 'font-semibold text-[#1C1B19]'
                        : '';
                  return (
                    <span
                      key={tick}
                      className={`absolute top-0 ${posClass} ${toneClass}`}
                      style={!isFirst && !isLast ? { left: `${clampPct(tick)}%` } : undefined}
                    >
                      {tick === 0 ? 'T0' : tick < 0 ? `−${Math.abs(tick)}′` : `+${tick}′`}
                    </span>
                  );
                })}
              </div>
            </div>

            {/* ── 峰值等压面层贡献墨线表 ── */}
            <div className="mt-4 border-t border-[rgba(28,27,25,0.16)] pt-3">
              <div className="mb-2 flex items-baseline justify-between gap-2">
                <span className="num text-[11.5px] font-semibold uppercase tracking-[0.11em] text-[#46433D]">
                  峰值层贡献 · TOP 4
                </span>
                <span className="text-[11.5px] text-[#69645B]">质量 × 受光 × 透过 × 可见</span>
              </div>
              <div className="divide-y divide-[rgba(28,27,25,0.10)] border-y border-[rgba(28,27,25,0.14)]">
                {[...p.layers]
                  .sort((a, b) => b.contribution - a.contribution)
                  .slice(0, 4)
                  .map((l) => {
                    const roleKey = l.role as CloudRoleKey;
                    const color = CLOUD_ROLE_COLORS[roleKey] ?? '#274472';
                    const roleName = CLOUD_ROLE_LABELS[roleKey] ?? '云层';
                    return (
                      <div key={l.key} className="flex items-center gap-2.5 py-1.5">
                        <span className="num w-14 shrink-0 text-[11.5px] font-medium text-[#1C1B19]">
                          {l.key} hPa
                        </span>
                        <span className="w-10 shrink-0 text-[11.5px] font-medium" style={{ color }}>
                          {roleName}
                        </span>
                        <div className="h-1.5 flex-1 overflow-hidden rounded-[1px] bg-[#E5DED0]">
                          <div
                            className="h-full transition-[width] duration-500"
                            style={{
                              width: `${(l.contribution / maxContrib) * 100}%`,
                              background: color,
                            }}
                          />
                        </div>
                        <span className="num w-10 shrink-0 text-right text-[11.5px] font-semibold text-[#1C1B19]">
                          {l.contribution.toFixed(2)}
                        </span>
                      </div>
                    );
                  })}
              </div>
            </div>
          </>
        )}
      </div>
    </section>
  );
}

function PhaseStat({
  label,
  sub,
  value,
  accent,
  active,
}: {
  label: string;
  sub: string;
  value: string;
  accent?: string;
  active?: boolean;
}) {
  return (
    <div className="px-2.5 py-2 sm:px-3">
      <div className="flex items-baseline justify-between gap-1">
        <span className="text-[11.5px] font-medium text-[#46433D]">{label}</span>
        <span className="num hidden text-[11px] tracking-[0.06em] text-[#69645B] sm:inline">{sub}</span>
      </div>
      <div
        className="num mt-0.5 text-[16px] font-bold leading-tight"
        style={{ color: active && accent ? accent : '#1C1B19' }}
      >
        {value}
      </div>
    </div>
  );
}
