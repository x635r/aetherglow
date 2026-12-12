import { useId, useState } from 'react';
import type { ModelId, SunsetPredictionOutput } from '../../engine/types';
import { InfoTip } from '../primitives';
import { DiagnosticsCard } from './DiagnosticsCard';
import { MultiModelCard } from './MultiModelCard';
import { AerosolGauge } from './CloudProfileCard';

type TabKey = 'spectrum' | 'factors' | 'models';

const TABS: Array<{ key: TabKey; label: string }> = [
  { key: 'spectrum', label: '光谱与气溶胶' },
  { key: 'factors', label: '逐层光学账簿' },
  { key: 'models', label: '多源模型对照' },
];

/**
 * 「PLATE VI · SPECTRAL FLUX & EVIDENCE」大气光谱与多源物理诊断图版。
 */
export function DiagnosticsStudio({
  p,
  models,
  onPromote,
}: {
  p: SunsetPredictionOutput;
  models: ModelId[];
  onPromote: (m: ModelId) => void;
}) {
  const [tab, setTab] = useState<TabKey>('spectrum');
  const tabsUid = useId();

  return (
    <section className="atlas-plate col-span-full xl:col-span-8 rounded-[2px] border border-[#1C1B19]/25 bg-[#FAF7F1] p-4 shadow-[0_1px_2px_rgba(28,27,25,0.04)] sm:p-5">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-[#1C1B19]/15 pb-3">
        <div className="min-w-0">
          <div className="num text-[11px] font-medium uppercase tracking-[0.16em] text-[#69645B]">
            PLATE VI · SPECTRAL FLUX &amp; EVIDENCE
          </div>
          <h2
            className="mt-1 text-[18px] font-semibold leading-snug tracking-[0.02em] text-[#1C1B19]"
            style={{
              fontFamily:
                "'Iowan Old Style', 'Palatino Linotype', 'Songti SC', 'STSong', 'Noto Serif CJK SC', Georgia, serif",
            }}
          >
            大气光谱与多源物理证据
          </h2>
          <p className="mt-1 text-[12px] leading-relaxed text-[#46433D] break-anywhere">
            颜色由 Rayleigh λ⁻⁴ + 气溶胶 Angström + 臭氧 Chappuis 分通道积分导出
          </p>
        </div>
        <div className="shrink-0 pt-0.5">
          <InfoTip
            align="right"
            text="三段视图：光谱与气溶胶给出 380–780nm 地面到达曲线与气溶胶载荷；逐层光学账簿给出逐层「质量 × 受光 × 透过 × 可见」贡献与光路环衰减；多源模型对照给出 ECMWF / GFS / ICON 的峰值区间与分歧度。"
          />
        </div>
      </header>

      {/* WAI-ARIA 墨线下划线标签栏 */}
      <div
        role="tablist"
        aria-label="诊断视图"
        className="mt-2.5 -mx-1 flex w-[calc(100%+0.5rem)] items-center gap-4 overflow-x-auto border-b border-[#1C1B19]/20 px-1 py-1 sm:gap-7"
      >
        {TABS.map((t, i) => {
          const active = tab === t.key;
          return (
            <button
              key={t.key}
              id={`${tabsUid}-tab-${t.key}`}
              type="button"
              role="tab"
              aria-selected={active}
              aria-controls={`${tabsUid}-panel-${t.key}`}
              tabIndex={active ? 0 : -1}
              onClick={() => setTab(t.key)}
              onKeyDown={(e) => {
                let next: number | null = null;
                if (e.key === 'ArrowRight') next = (i + 1) % TABS.length;
                else if (e.key === 'ArrowLeft') next = (i - 1 + TABS.length) % TABS.length;
                else if (e.key === 'Home') next = 0;
                else if (e.key === 'End') next = TABS.length - 1;
                if (next === null) return;
                e.preventDefault();
                setTab(TABS[next].key);
                document.getElementById(`${tabsUid}-tab-${TABS[next].key}`)?.focus();
              }}
              className={`-mb-[5px] inline-flex min-h-[36px] shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-1 pb-2 pt-1.5 text-[12.5px] transition-colors ${
                active
                  ? 'border-[#1C1B19] font-semibold text-[#1C1B19]'
                  : 'border-transparent font-medium text-[#69645B] hover:border-[#1C1B19]/35 hover:text-[#1C1B19]'
              }`}
            >
              {active && <span className="h-1.5 w-1.5 rounded-full bg-[#C84623]" aria-hidden="true" />}
              {t.label}
            </button>
          );
        })}
      </div>

      <div
        className="mt-4"
        role="tabpanel"
        id={`${tabsUid}-panel-${tab}`}
        aria-labelledby={`${tabsUid}-tab-${tab}`}
      >
        {tab === 'spectrum' && <SpectrumPane p={p} />}
        {tab === 'factors' && <FactorsPane p={p} />}
        {tab === 'models' && <MultiModelCard p={p} models={models} onPromote={onPromote} embedded />}
      </div>
    </section>
  );
}

/** 光谱与气溶胶视图：全宽响应式，无宽度夹死 */
function SpectrumPane({ p }: { p: SunsetPredictionOutput }) {
  return (
    <div className="grid grid-cols-1 gap-5 md:grid-cols-[minmax(220px,0.72fr)_minmax(0,1.28fr)] md:items-start">
      <AerosolGauge p={p} embedded />
      <SpectralCurve p={p} />
    </div>
  );
}

/** 逐层光学账簿视图 */
function FactorsPane({ p }: { p: SunsetPredictionOutput }) {
  return <DiagnosticsCard p={p} embedded />;
}

/** 峰值帧代表云块的 Path 1 × Path 2 实际到达光谱，由主引擎直接输出。 */
function SpectralCurve({ p }: { p: SunsetPredictionOutput }) {
  const uid = useId();
  const strokeId = `spec-stroke-${uid}`;
  const fillId = `spec-fill-${uid}`;

  const W = 360;
  const H = 148;
  const padL = 36;
  const padR = 12;
  const padT = 14;
  const padB = 30;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const spectrum = p.debug.spectrum;
  const points = (spectrum?.wavelengthsNm ?? []).map((nm, i) => ({
    nm,
    v: spectrum.observed[i] ?? 0,
  }));

  const xOf = (nm: number) => padL + ((nm - 380) / 400) * plotW;
  const yOf = (v: number) => padT + (1 - Math.max(0, Math.min(v, 1))) * plotH;

  const path = points.length
    ? points
        .map((q, i) => `${i === 0 ? 'M' : 'L'} ${xOf(q.nm).toFixed(1)} ${yOf(q.v).toFixed(1)}`)
        .join(' ')
    : '';
  const firstNm = points[0]?.nm ?? 380;
  const lastNm = points[points.length - 1]?.nm ?? 780;

  let peakPoint: { nm: number; v: number } | null = null;
  for (const pt of points) {
    if (!peakPoint || pt.v > peakPoint.v) peakPoint = pt;
  }

  const gridWavelengths = [400, 450, 500, 550, 600, 650, 700, 750];
  const labelWavelengths = [400, 500, 600, 700];
  const yTicks = [0, 0.5, 1];

  return (
    <div className="min-w-0 rounded-[2px] border border-[#1C1B19]/20 bg-[#FAF7F1] p-3.5 sm:p-4">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-[12px] font-semibold text-[#1C1B19]">
          代表云块到达光谱 · Path 1 × Path 2
        </span>
        <div className="num flex items-center gap-2.5 text-[11px] text-[#46433D]">
          {peakPoint && peakPoint.v > 0.01 && (
            <span className="font-medium text-[#C84623]">峰值 {Math.round(peakPoint.nm)} nm</span>
          )}
          <span className="text-[#69645B]">400 – 700 nm</span>
        </div>
      </div>

      {points.length > 0 ? (
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="block h-auto w-full"
          role="img"
          aria-label="可见光到达光谱曲线"
        >
          <defs>
            <linearGradient id={strokeId} x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="#274472" />
              <stop offset="28%" stopColor="#236B5E" />
              <stop offset="56%" stopColor="#A66A1E" />
              <stop offset="78%" stopColor="#C84623" />
              <stop offset="100%" stopColor="#A92B3A" />
            </linearGradient>
            <linearGradient id={fillId} x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="#274472" stopOpacity="0.16" />
              <stop offset="30%" stopColor="#236B5E" stopOpacity="0.16" />
              <stop offset="58%" stopColor="#A66A1E" stopOpacity="0.20" />
              <stop offset="80%" stopColor="#C84623" stopOpacity="0.26" />
              <stop offset="100%" stopColor="#A92B3A" stopOpacity="0.22" />
            </linearGradient>
          </defs>

          {/* 浅羊皮纸底面与细墨线画框 */}
          <rect
            x={padL}
            y={padT}
            width={plotW}
            height={plotH}
            fill="#FAF7F1"
            stroke="rgba(28,27,25,0.22)"
            strokeWidth="1"
          />

          {/* 水平相对通量参考线 */}
          {yTicks.map((t) => {
            const y = yOf(t);
            return (
              <g key={t}>
                {t > 0 && t < 1 && (
                  <line
                    x1={padL}
                    y1={y}
                    x2={padL + plotW}
                    y2={y}
                    stroke="rgba(28,27,25,0.12)"
                    strokeWidth="0.8"
                    strokeDasharray="2 3"
                  />
                )}
                <text
                  x={padL - 6}
                  y={y + 4.5}
                  textAnchor="end"
                  fontSize="12.5"
                  fill="#46433D"
                  fontFamily="JetBrains Mono, ui-monospace, monospace"
                >
                  {t.toFixed(1)}
                </text>
              </g>
            );
          })}

          {/* 波长细墨网格线（400–750 nm） */}
          {gridWavelengths.map((nm) => {
            const x = xOf(nm);
            const major = labelWavelengths.includes(nm);
            return (
              <line
                key={nm}
                x1={x}
                y1={padT}
                x2={x}
                y2={padT + plotH}
                stroke={major ? 'rgba(28,27,25,0.16)' : 'rgba(28,27,25,0.08)'}
                strokeWidth={major ? '0.9' : '0.7'}
                strokeDasharray={major ? undefined : '2 3'}
              />
            );
          })}

          {/* 光谱积分面积与主曲线 */}
          <path
            d={`${path} L ${xOf(lastNm).toFixed(1)} ${(padT + plotH).toFixed(1)} L ${xOf(firstNm).toFixed(1)} ${(padT + plotH).toFixed(1)} Z`}
            fill={`url(#${fillId})`}
          />
          <path
            d={path}
            fill="none"
            stroke={`url(#${strokeId})`}
            strokeWidth="2.1"
            strokeLinejoin="round"
            strokeLinecap="round"
          />

          {/* 峰值标记点 */}
          {peakPoint && peakPoint.v > 0.01 && (
            <g>
              <line
                x1={xOf(peakPoint.nm)}
                y1={yOf(peakPoint.v)}
                x2={xOf(peakPoint.nm)}
                y2={padT + plotH}
                stroke="#C84623"
                strokeWidth="0.9"
                strokeDasharray="2 2"
                opacity="0.65"
              />
              <circle
                cx={xOf(peakPoint.nm)}
                cy={yOf(peakPoint.v)}
                r="3.2"
                fill="#C84623"
                stroke="#FAF7F1"
                strokeWidth="1.2"
              />
            </g>
          )}

          {/* 矿物光谱参考色带置于底边框外侧，不遮挡近零短波 */}
          <rect
            x={padL}
            y={padT + plotH + 0.5}
            width={plotW}
            height="3"
            fill={`url(#${strokeId})`}
            opacity="0.55"
          />

          {/* 横轴波长标注（400 / 500 / 600 / 700 nm） */}
          {labelWavelengths.map((nm) => (
            <g key={nm}>
              <line
                x1={xOf(nm)}
                y1={padT + plotH + 3.5}
                x2={xOf(nm)}
                y2={padT + plotH + 7.5}
                stroke="#1C1B19"
                strokeWidth="1"
              />
              <text
                x={xOf(nm)}
                y={padT + plotH + 22}
                textAnchor="middle"
                fontSize="13"
                fill="#1C1B19"
                fontFamily="JetBrains Mono, ui-monospace, monospace"
              >
                {nm}
              </text>
            </g>
          ))}
          <text
            x={padL + plotW}
            y={padT + plotH + 22}
            textAnchor="end"
            fontSize="12.5"
            fill="#46433D"
            fontFamily="JetBrains Mono, ui-monospace, monospace"
          >
            nm
          </text>
        </svg>
      ) : (
        <div className="grid h-[140px] place-items-center rounded-[2px] border border-dashed border-[#1C1B19]/25 bg-[#F6F2EA] text-[12px] text-[#69645B]">
          暂无光谱采样点
        </div>
      )}

      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-[#1C1B19]/[0.12] pt-2 text-[11px] text-[#46433D]">
        <span>紫蓝短波经 Rayleigh 散射衰减 · 橙红长波穿透至目标云底</span>
        <span className="num text-[#69645B]">380–780 nm</span>
      </div>
    </div>
  );
}
