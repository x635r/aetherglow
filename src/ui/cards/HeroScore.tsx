import { VIVIDNESS_CEILING } from '../../engine/constants';
import type { SunsetPredictionOutput } from '../../engine/types';
import { localClock, compassName16 } from '../../engine/SunsetPhysicsEngine';
import { AnimatedNumber, InfoTip } from '../primitives';

const GRADE_ORDER = ['none', 'faint', 'minor', 'moderate', 'moderatePlus', 'majorLow', 'major', 'extreme', 'premium', 'epic'] as const;

const ARCHIVAL_WASH: Record<(typeof GRADE_ORDER)[number], string> = {
  none: '#274472',
  faint: '#274472',
  minor: '#274472',
  moderate: '#8B5613',
  moderatePlus: '#8B5613',
  majorLow: '#B23A1A',
  major: '#B23A1A',
  extreme: '#B23A1A',
  premium: '#A92B3A',
  epic: '#A92B3A',
};

const SERIF_FONT =
  'var(--font-serif, "Iowan Old Style", "Palatino Linotype", "Songti SC", "STSong", "Noto Serif CJK SC", Georgia, serif)';

export function HeroScore({ p }: { p: SunsetPredictionOutput }) {
  const theme = p.theme;
  const gradeIndex = GRADE_ORDER.indexOf(theme.key);
  const eventExists = p.eventExists;
  const clock = eventExists ? localClock(p.timeline.peakMs, p.timezoneOffsetSeconds) : '—';
  const eventClock = localClock(p.eventMs, p.timezoneOffsetSeconds);
  const sunLabel = p.mode === 'sunset' ? '日落' : '日出';
  const altDisplay = eventExists
    ? `${p.sunAltitudeDeg >= 0 ? '+' : ''}${p.sunAltitudeDeg.toFixed(1)}`
    : '—';

  const advisoryLabel = !eventExists
    ? `本日无${sunLabel}`
    : p.dual.advisory === 'go'
      ? '值得出发'
      : p.dual.advisory === 'watch'
        ? '到场观察'
        : '暂缓出发';

  const advisoryStampClass = !eventExists
    ? 'border-[#69645B]/55 bg-[#EDE7DC]/75 text-[#46433D]'
    : p.dual.advisory === 'go'
      ? 'border-[#236B5E] bg-[#236B5E]/[0.08] text-[#236B5E]'
      : p.dual.advisory === 'watch'
        ? 'border-[#8B5613] bg-[#A66A1E]/[0.08] text-[#8B5613]'
        : 'border-[#69645B]/65 bg-[#EDE7DC]/70 text-[#69645B]';

  const isHighGrade = eventExists && gradeIndex >= 5;
  const vividnessColor = isHighGrade ? '#B23A1A' : '#1C1B19';
  const washColor = ARCHIVAL_WASH[theme.key] ?? '#274472';

  return (
    <section className="atlas-plate relative overflow-hidden rounded-[2px] border border-[#1C1B19]/25 bg-[#FAF7F1] text-[#1C1B19] shadow-[0_1px_2px_rgba(28,27,25,0.04)]">
      {/* Classical double-rule top header bar (.double-rule-top owns the 2px + 1px rules) */}
      <div className="double-rule-top pt-[4px]">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#1C1B19]/25 bg-[#EDE7DC]/55 px-4 py-2.5 sm:px-6">
          <div className="flex flex-wrap items-center gap-2 text-[11px] tracking-[0.12em]">
            <span className="num font-mono font-semibold uppercase tracking-[0.16em] text-[#1C1B19]">
              PLATE I
            </span>
            <span className="text-[#1C1B19]/35" aria-hidden="true">·</span>
            <span className="font-mono uppercase text-[#46433D]">
              {p.mode === 'sunset' ? 'SUNSET' : 'SUNRISE'} FIELD OBSERVATION
            </span>
            <span className="hidden text-[#1C1B19]/35 sm:inline" aria-hidden="true">·</span>
            <span className="num rounded-[2px] border border-[#1C1B19]/25 bg-[#FAF7F1] px-2 py-0.5 font-mono text-[11px] font-medium text-[#1C1B19]">
              {p.primaryModel.toUpperCase()} 主源
            </span>
          </div>
          <ConfidenceBadge
            value={p.confidence}
            disagreement={p.modelDisagreement}
            uncertainty={p.uncertainty}
            completeness={p.primaryCompleteness}
            coverage={p.modelCoverage}
          />
        </div>
      </div>

      <div className="p-4 sm:p-6 lg:p-7">
        {!eventExists && (
          <div
            role="alert"
            className="mb-5 flex items-start gap-2.5 rounded-[2px] border border-[#A92B3A]/45 bg-[#A92B3A]/[0.07] px-3.5 py-2.5 text-[12px] leading-snug text-[#1C1B19]"
          >
            <span className="text-[#A92B3A]">
              <WarnIcon />
            </span>
            <span>
              <strong className="font-semibold text-[#A92B3A]">极昼 / 极夜阻断：</strong>
              本日太阳未跨越地平线，无常规{sunLabel}事件。下列时刻、方位与可拍时长均已置空，气象场数值不可作为拍摄依据。
            </span>
          </div>
        )}

        {/* 3-Column Archival Broadsheet Centerpiece */}
        <div className="grid gap-6 md:grid-cols-2 xl:grid-cols-[minmax(0,1.15fr)_minmax(0,1.05fr)_minmax(260px,0.85fr)] xl:gap-7">
          {/* LEFT COLUMN — Framed Lithograph Horizon Plate */}
          <figure className="flex min-w-0 flex-col">
            <div className="relative border border-[#1C1B19]/30 bg-[#FAF7F1] p-1.5">
              {/* Engraved top coordinate ruler */}
              <div
                className="mb-1 flex items-center justify-between px-1.5 font-mono text-[11px] leading-none text-[#69645B]"
                aria-hidden="true"
              >
                <span className="tracking-[0.1em]">−30°</span>
                <div className="mx-2 flex flex-1 items-end justify-between">
                  {Array.from({ length: 13 }).map((_, idx) => (
                    <span
                      key={idx}
                      className={`w-px bg-[#1C1B19]/30 ${idx % 3 === 0 ? 'h-2' : 'h-1'}`}
                    />
                  ))}
                </div>
                <span className="tracking-[0.1em]">+30°</span>
              </div>

              {/* Inner frame with side ticks */}
              <div className="flex items-stretch gap-1">
                {/* Left elevation ticks */}
                <div className="flex w-2 flex-col justify-between py-1.5" aria-hidden="true">
                  {Array.from({ length: 7 }).map((_, idx) => (
                    <span
                      key={idx}
                      className={`h-px bg-[#1C1B19]/30 ${idx % 2 === 0 ? 'w-2' : 'w-1'}`}
                    />
                  ))}
                </div>

                {/* Plate artwork viewport (native 16:9 1440x810) */}
                <div className="relative flex-1 overflow-hidden border border-[#1C1B19]/25 bg-[#F6F2EA]">
                  <img
                    src="/illustrations/hero-twilight-plate.webp"
                    alt={`暮光地平线石版画 · ${p.locationLabel}`}
                    width={1440}
                    height={810}
                    fetchPriority="high"
                    decoding="async"
                    className="block aspect-[16/9] w-full object-cover"
                  />
                  {/* Archival mineral spectral wash (suppressed during polar day/night) */}
                  {eventExists && (
                    <div
                      className="pointer-events-none absolute inset-0 opacity-20 mix-blend-multiply"
                      style={{
                        background: `linear-gradient(180deg, transparent 22%, ${washColor} 100%)`,
                      }}
                      aria-hidden="true"
                    />
                  )}
                  {/* Live Sun Altitude archival plate badge */}
                  <div className="num pointer-events-none absolute right-2 top-2 border border-[#1C1B19]/35 bg-[#FAF7F1]/[0.92] px-2 py-0.5 font-mono text-[11px] font-semibold tracking-[0.06em] text-[#1C1B19] shadow-[0_1px_2px_rgba(28,27,25,0.08)]">
                    SUN {altDisplay}°
                  </div>
                  {/* Subtle azimuth corner marker */}
                  <div className="num pointer-events-none absolute bottom-2 left-2 border border-[#1C1B19]/25 bg-[#FAF7F1]/[0.88] px-1.5 py-0.5 font-mono text-[11px] text-[#46433D]">
                    {eventExists ? `AZ ${p.sunAzimuthDeg.toFixed(0)}° ${compassName16(p.sunAzimuthDeg)}` : 'NO HORIZON'}
                  </div>
                </div>

                {/* Right elevation ticks */}
                <div className="flex w-2 flex-col items-end justify-between py-1.5" aria-hidden="true">
                  {Array.from({ length: 7 }).map((_, idx) => (
                    <span
                      key={idx}
                      className={`h-px bg-[#1C1B19]/30 ${idx % 2 === 0 ? 'w-2' : 'w-1'}`}
                    />
                  ))}
                </div>
              </div>

              {/* Engraved bottom coordinate ruler */}
              <div
                className="mt-1 flex items-center justify-between px-1.5 font-mono text-[11px] leading-none text-[#69645B]"
                aria-hidden="true"
              >
                <span className="tracking-[0.08em]">HORIZON</span>
                <div className="mx-2 flex flex-1 items-start justify-between">
                  {Array.from({ length: 13 }).map((_, idx) => (
                    <span
                      key={idx}
                      className={`w-px bg-[#1C1B19]/30 ${idx % 3 === 0 ? 'h-2' : 'h-1'}`}
                    />
                  ))}
                </div>
                <span className="tracking-[0.08em]">TWILIGHT</span>
              </div>
            </div>

            <figcaption className="mt-2.5 flex items-baseline justify-between gap-2 border-b border-[#1C1B19]/15 pb-1.5 text-[12px] text-[#46433D]">
              <span className="truncate">
                <span className="font-mono text-[11px] font-semibold tracking-[0.12em] text-[#1C1B19]">
                  PLATE I
                </span>
                <span className="mx-1.5 text-[#1C1B19]/35">·</span>
                <span style={{ fontFamily: SERIF_FONT }}>
                  {p.locationLabel} — {eventExists ? theme.toneName : '极昼 / 极夜'}
                </span>
              </span>
            </figcaption>
          </figure>

          {/* CENTER COLUMN — Vividness Index & Verdict */}
          <div className="flex min-w-0 flex-col justify-between md:border-l md:border-[#1C1B19]/15 md:pl-6 xl:pl-7">
            <div>
              <div className="flex items-center gap-2 text-[11.5px] text-[#69645B]">
                <span className="h-px w-4 bg-[#1C1B19]/35" aria-hidden="true" />
                <span>{sunLabel}观测 · {p.timezone}</span>
              </div>
              <h1
                className="mt-1.5 truncate text-[26px] font-semibold leading-[1.14] tracking-[-0.01em] text-[#1C1B19] sm:text-[30px]"
                style={{ fontFamily: SERIF_FONT }}
              >
                {p.locationLabel}
              </h1>
              <p className="num mt-1 text-[12px] text-[#46433D]">
                {eventExists
                  ? `${sunLabel} ${eventClock} · 光谱倾向 ${theme.toneName}`
                  : `本日无${sunLabel}（极昼 / 极夜）· 无常规晨昏窗口`}
              </p>

              {/* Giant Classical Serif Vividness Index */}
              <div className="mt-5">
                <div className="flex items-center gap-1.5 text-[11.5px] font-medium tracking-[0.08em] text-[#46433D]">
                  <span>鲜艳度指数</span>
                  <InfoTip
                    align="left"
                    text="Vividness Index 由受光云幕、晨昏辉光、光谱与光路积分得到。当前仍属未实测校准的物理启发评分。"
                  />
                </div>
                <div className="mt-1.5 flex items-baseline gap-2.5">
                  <span
                    className="num text-[56px] font-semibold leading-[0.96] tracking-[-0.02em] sm:text-[66px]"
                    style={{ fontFamily: SERIF_FONT, color: vividnessColor }}
                  >
                    {eventExists ? <AnimatedNumber value={p.vividness} digits={2} /> : '—'}
                  </span>
                  <span className="num font-mono text-[13px] text-[#69645B]">
                    / {VIVIDNESS_CEILING.toFixed(2)}
                  </span>
                </div>
              </div>

              {/* Ink-Stamped Advisory Badge + Grade Pill + Veto Stamp */}
              <div className="mt-4 flex flex-wrap items-center gap-2">
                <span
                  className={`inline-flex items-center rounded-[2px] border-[1.5px] px-2.5 py-1 text-[13px] font-semibold tracking-[0.06em] ${advisoryStampClass}`}
                  style={{ fontFamily: SERIF_FONT }}
                >
                  {advisoryLabel}
                </span>
                {eventExists && (
                  <span className="inline-flex items-baseline gap-1.5 rounded-[2px] border border-[#1C1B19]/25 bg-[#EDE7DC]/65 px-2.5 py-1 text-[12px] font-medium text-[#1C1B19]">
                    <span>{p.gradeLabel}</span>
                    <span className="font-mono text-[11px] uppercase tracking-[0.06em] text-[#69645B]">
                      {p.gradeEn}
                    </span>
                  </span>
                )}
                {eventExists && p.veto.active && (
                  <span className="inline-flex items-center gap-1 rounded-[2px] border border-[#A92B3A]/60 bg-[#A92B3A]/[0.08] px-2.5 py-1 text-[12px] font-semibold text-[#A92B3A]">
                    <WarnIcon />
                    <span>{p.veto.title}</span>
                  </span>
                )}
              </div>

              {/* 10-Step Archival Hairline Scale */}
              <div className="mt-4">
                <div
                  className="flex gap-1"
                  aria-label={`分级：${eventExists ? p.gradeLabel : `无${sunLabel}`}`}
                >
                  {GRADE_ORDER.map((grade, index) => {
                    const active = eventExists && index <= gradeIndex;
                    const stepColor =
                      index >= 6
                        ? '#C84623'
                        : index >= 4
                          ? '#A66A1E'
                          : index >= 1
                            ? '#274472'
                            : '#46433D';
                    return (
                      <span
                        key={grade}
                        className="h-[3px] flex-1 rounded-[1px]"
                        style={{
                          background: active ? stepColor : 'rgba(28,27,25,0.12)',
                          opacity: active ? 0.65 + index * 0.038 : 1,
                        }}
                      />
                    );
                  })}
                </div>
                <div className="mt-1.5 flex justify-between text-[11px] text-[#69645B]">
                  <span>无烧</span>
                  <span>小烧</span>
                  <span>中烧</span>
                  <span>大烧</span>
                </div>
              </div>
            </div>

            {/* Clean Ink-Ruled Score & Burn Probability Ledger */}
            <div className="mt-5 grid grid-cols-2 divide-x divide-[#1C1B19]/15 border-t border-[#1C1B19]/20 pt-3.5">
              <div className="pr-3">
                <div className="text-[11px] font-medium uppercase tracking-[0.1em] text-[#69645B]">
                  综合评分
                </div>
                <div className="mt-1 flex items-baseline gap-1">
                  <span className="num font-mono text-[26px] font-semibold leading-none text-[#1C1B19]">
                    {eventExists ? <AnimatedNumber value={p.score} digits={0} /> : '—'}
                  </span>
                  <span className="font-mono text-[11px] text-[#69645B]">/100</span>
                </div>
              </div>

              <div className="pl-4">
                <div className="flex items-center gap-1 text-[11px] font-medium uppercase tracking-[0.1em] text-[#69645B]">
                  <span>会烧概率</span>
                  <InfoTip
                    align="center"
                    text="达到小烧及以上的未校准估计。与鲜艳度强度分开表达，不等于集合预报概率。"
                  />
                </div>
                <div className="mt-1 flex items-baseline gap-1">
                  <span className="num font-mono text-[26px] font-semibold leading-none text-[#1C1B19]">
                    {eventExists ? Math.round(p.dual.burnProbability * 100) : '—'}
                  </span>
                  {eventExists && <span className="font-mono text-[11px] text-[#69645B]">%</span>}
                </div>
                {eventExists && p.dual.ensemble && (
                  <div
                    className="num mt-1 font-mono text-[11px] text-[#69645B]"
                    title={`ECMWF ${p.dual.ensemble.members} 个集合成员的原始频率，仍需可靠性校准`}
                  >
                    集合 {Math.round(p.dual.ensemble.probability * 100)}% · n={p.dual.ensemble.members}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* RIGHT COLUMN — Tabular Ink Telemetry Ledger */}
          <aside className="flex min-w-0 flex-col justify-between rounded-[2px] border border-[#1C1B19]/20 bg-[#EDE7DC]/55 p-4 md:col-span-2 xl:col-span-1">
            <div>
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-[11px] font-medium uppercase tracking-[0.12em] text-[#69645B]">
                    最佳拍摄时刻
                  </div>
                  <div
                    className="num mt-1.5 text-[34px] font-semibold leading-none tracking-[-0.02em] text-[#1C1B19] sm:text-[38px]"
                    style={{ fontFamily: SERIF_FONT }}
                  >
                    {clock}
                  </div>
                </div>
                <span className="num shrink-0 rounded-[2px] border border-[#1C1B19]/20 bg-[#FAF7F1] px-2 py-0.5 font-mono text-[11px] font-medium text-[#46433D]">
                  {formatUtcOffset(p.timezoneOffsetSeconds)}
                </span>
              </div>

              <p className="mt-2 text-[12px] leading-relaxed text-[#46433D]">
                {eventExists
                  ? `${stageName(p.sunAltitudeDeg)} · 建议提前抵达并观察云况`
                  : `本日无${sunLabel} · 极昼/极夜期间无常规拍摄窗口`}
              </p>
            </div>

            <dl className="mt-4 divide-y divide-[#1C1B19]/[0.12] border-t border-[#1C1B19]/25">
              <LedgerRow
                label="可拍时长"
                value={eventExists && p.timeline.durationMin > 0 ? `${p.timeline.durationMin} 分钟` : '—'}
                sub={!eventExists ? `本日无${sunLabel}` : p.timeline.durationMin > 0 ? '有效窗口' : '无有效窗口'}
              />
              <LedgerRow
                label="二烧概率"
                value={eventExists ? `${Math.round(p.timeline.afterglowProbability * 100)}%` : '—'}
                sub={
                  !eventExists
                    ? `本日无${sunLabel}`
                    : p.timeline.afterglowWindow
                      ? afterglowRange(p.timeline.afterglowWindow.fromMin, p.timeline.afterglowWindow.toMin)
                      : '无有效窗口'
                }
              />
              <LedgerRow
                label={`${sunLabel}方位`}
                value={eventExists ? `${p.sunAzimuthDeg.toFixed(0)}°` : '—'}
                sub={eventExists ? compassName16(p.sunAzimuthDeg) : '无地平线交点'}
              />
              <LedgerRow
                label="峰值太阳高度"
                value={eventExists ? `${p.sunAltitudeDeg >= 0 ? '+' : ''}${p.sunAltitudeDeg.toFixed(1)}°` : '—'}
                sub={eventExists ? '相对地平线' : `本日无${sunLabel}`}
              />
            </dl>
          </aside>
        </div>
      </div>
    </section>
  );
}

function LedgerRow({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-2.5">
      <dt className="shrink-0 text-[12px] text-[#46433D]">{label}</dt>
      <dd className="min-w-0 text-right">
        <div className="num font-mono text-[14px] font-semibold leading-tight text-[#1C1B19]">
          {value}
        </div>
        {sub && <div className="mt-0.5 truncate text-[11px] text-[#69645B]">{sub}</div>}
      </dd>
    </div>
  );
}

function ConfidenceBadge({
  value,
  disagreement,
  uncertainty,
  completeness,
  coverage,
}: {
  value: number;
  disagreement: number;
  uncertainty: number;
  completeness: number;
  coverage: number;
}) {
  const pct = Math.round(value * 100);
  const strokeColor = pct >= 75 ? '#236B5E' : pct >= 50 ? '#A66A1E' : '#A92B3A';
  const textColor = pct >= 75 ? '#236B5E' : pct >= 50 ? '#8B5613' : '#A92B3A';
  const ringLength = 2 * Math.PI * 12;
  const coverageText = coverage === 0 ? '无交叉验证' : `交叉验证覆盖 ${Math.round(coverage * 100)}%`;
  return (
    <div
      className="flex items-center gap-2.5"
      title={`置信度由主源完整度 ${Math.round(completeness * 100)}%、${coverageText}和模型分歧 ${Math.round(disagreement * 100)}% 共同决定。综合不确定性 ${Math.round(uncertainty * 100)}%。`}
    >
      <div className="relative grid h-8 w-8 place-items-center">
        <svg viewBox="0 0 30 30" className="absolute inset-0 -rotate-90" aria-hidden="true">
          <circle cx="15" cy="15" r="12" fill="none" stroke="rgba(28,27,25,0.14)" strokeWidth="2" />
          <circle
            cx="15"
            cy="15"
            r="12"
            fill="none"
            stroke={strokeColor}
            strokeWidth="2"
            strokeLinecap="round"
            strokeDasharray={ringLength}
            strokeDashoffset={ringLength * (1 - value)}
          />
        </svg>
        <span className="num relative font-mono text-[11px] font-semibold" style={{ color: textColor }}>
          {pct}
        </span>
      </div>
      <div className="leading-tight">
        <div className="text-[11px] font-semibold text-[#1C1B19]">预测置信度</div>
        <div className="mt-0.5 text-[11px] text-[#69645B]">{coverageText}</div>
      </div>
    </div>
  );
}

function WarnIcon() {
  return (
    <svg viewBox="0 0 14 14" className="mt-0.5 h-3.5 w-3.5 shrink-0" fill="currentColor" aria-hidden="true">
      <path d="M7 1.2 13.2 12H.8L7 1.2Zm0 3.1a.62.62 0 0 0-.62.66l.16 3.2a.46.46 0 0 0 .92 0l.16-3.2A.62.62 0 0 0 7 4.3Zm0 4.6a.72.72 0 1 0 0 1.44.72.72 0 0 0 0-1.44Z" />
    </svg>
  );
}

function formatUtcOffset(offsetSeconds: number): string {
  const sign = offsetSeconds >= 0 ? '+' : '-';
  const absMin = Math.round(Math.abs(offsetSeconds) / 60);
  const hh = String(Math.floor(absMin / 60)).padStart(2, '0');
  const mm = String(absMin % 60).padStart(2, '0');
  return `UTC${sign}${hh}:${mm}`;
}

function afterglowRange(fromMin: number, toMin: number): string {
  const from = fromMin > 0 ? `+${fromMin}` : `${fromMin}`;
  const to = toMin > 0 ? `+${toMin}` : `${toMin}`;
  return `${from}~${to} min`;
}

function stageName(altitude: number): string {
  if (altitude > 6) return '日光阶段';
  if (altitude > 2) return '金色时刻';
  if (altitude > -1) return '地平线一烧';
  if (altitude > -3) return '绯红高峰';
  if (altitude > -6) return '紫霞二烧';
  if (altitude > -10) return '天边余晖';
  return '蓝调时刻';
}
