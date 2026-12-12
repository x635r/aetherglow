import { GRADE_THEME, VIVIDNESS_CEILING } from '../../engine/constants';
import type { SunsetPredictionOutput } from '../../engine/types';
import { localClock, compassName16 } from '../../engine/SunsetPhysicsEngine';
import { AnimatedNumber, Bar, InfoTip } from '../primitives';

const GRADE_ORDER = ['none', 'faint', 'minor', 'moderate', 'moderatePlus', 'majorLow', 'major', 'extreme', 'premium', 'epic'] as const;

export function HeroScore({ p }: { p: SunsetPredictionOutput }) {
  const theme = p.theme;
  const gradeIndex = GRADE_ORDER.indexOf(theme.key);
  const clock = localClock(p.timeline.peakMs, p.timezoneOffsetSeconds);
  const eventClock = localClock(p.eventMs, p.timezoneOffsetSeconds);
  const sunLabel = p.mode === 'sunset' ? '日落' : '日出';
  const advisoryLabel = p.dual.advisory === 'go' ? '值得出发' : p.dual.advisory === 'watch' ? '到场观察' : '暂缓出发';

  return (
    <section className="glass hero-observatory relative">
      <HorizonBackdrop theme={theme.key} accent={theme.accent} />
      <div className="relative z-10 p-5 sm:p-7 lg:p-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="hero-kicker">{p.mode === 'sunset' ? 'SUNSET' : 'SUNRISE'} / FIELD OBSERVATION</span>
            <span className="hero-source">{p.primaryModel.toUpperCase()} 主源</span>
          </div>
          <ConfidenceBadge
            value={p.confidence}
            disagreement={p.modelDisagreement}
            uncertainty={p.uncertainty}
            completeness={p.primaryCompleteness}
            coverage={p.modelCoverage}
          />
        </div>

        <div className="hero-main-grid mt-6 grid gap-7 lg:grid-cols-[minmax(0,1.25fr)_minmax(300px,0.75fr)] lg:gap-10">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-[12px] text-white/45">
              <span className="h-px w-5 bg-white/25" />
              {sunLabel}观测 · {p.timezone}
            </div>
            <h1 className="hero-location mt-2 truncate">{p.locationLabel}</h1>
            <p className="num mt-2 text-[12px] text-white/50">
              {p.eventExists ? `${sunLabel} ${eventClock} · 光谱倾向 ${theme.toneName}` : `本日无${sunLabel}（极昼 / 极夜），以下数值不可作为拍摄依据`}
            </p>

            <div className="mt-8 flex flex-wrap items-end gap-x-5 gap-y-3">
              <div>
                <div className="hero-overline">拍摄判断</div>
                <div className="mt-2 flex flex-wrap items-center gap-3">
                  <span className="hero-grade" style={{ color: theme.text }}>{advisoryLabel}</span>
                  <span className="hero-grade-tag" style={{ borderColor: `${theme.accent}55`, color: theme.text }}>
                    {p.gradeLabel}<span>{p.gradeEn}</span>
                  </span>
                </div>
              </div>
              {p.veto.active && (
                <div className="hero-veto"><WarnIcon />{p.veto.title}</div>
              )}
            </div>

            <div className="mt-7 flex flex-wrap items-end gap-x-10 gap-y-5">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-[12px] text-white/50">
                  鲜艳度指数
                  <InfoTip align="left" text="Vividness Index 由受光云幕、晨昏辉光、光谱与光路积分得到。当前仍属未实测校准的物理启发评分。" />
                </div>
                <div className="mt-2 flex items-baseline gap-2">
                  <span className="num hero-vividness" style={{ color: theme.text }}>
                    <AnimatedNumber value={p.vividness} digits={2} />
                  </span>
                  <span className="num pb-2 text-[12px] text-white/35">/ {VIVIDNESS_CEILING.toFixed(2)}</span>
                </div>
                <div className="mt-3 w-[220px] max-w-full sm:w-[280px]">
                  <Bar value={Math.min(p.vividness / VIVIDNESS_CEILING, 1)} max={1} color={theme.accent} height={4} />
                  <div className="mt-2 flex justify-between text-[11px] text-white/35">
                    <span>无烧</span><span>小烧</span><span>中烧</span><span>大烧</span>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap gap-7">
                <div>
                  <div className="hero-overline">综合评分</div>
                  <div className="mt-2 flex items-baseline gap-1">
                    <span className="num text-3xl font-medium text-white/90"><AnimatedNumber value={p.score} digits={0} /></span>
                    <span className="text-[11px] text-white/35">/100</span>
                  </div>
                </div>
                <div>
                  <div className="flex items-center gap-1 hero-overline">
                    会烧概率
                    <InfoTip align="center" text="达到小烧及以上的未校准估计。与鲜艳度强度分开表达，不等于集合预报概率。" />
                  </div>
                  <div className="mt-2 flex items-baseline gap-1">
                    <span className="num text-3xl font-medium text-white/90">{Math.round(p.dual.burnProbability * 100)}</span>
                    <span className="text-[11px] text-white/35">%</span>
                  </div>
                  {p.dual.ensemble && (
                    <div className="num mt-1 text-[11px] text-white/35" title={`ECMWF ${p.dual.ensemble.members} 个集合成员的原始频率，仍需可靠性校准`}>
                      集合 {Math.round(p.dual.ensemble.probability * 100)}% · n={p.dual.ensemble.members}
                    </div>
                  )}
                </div>
              </div>
            </div>

            <div className="mt-6 flex gap-1" aria-label={`分级：${p.gradeLabel}`}>
              {GRADE_ORDER.map((grade, index) => (
                <span
                  key={grade}
                  className="h-0.5 flex-1 rounded-full"
                  style={{ background: index <= gradeIndex ? theme.accent : 'rgba(255,255,255,0.10)', opacity: index <= gradeIndex ? 0.45 + index * 0.05 : 1 }}
                />
              ))}
            </div>
          </div>

          <aside className="hero-time-panel">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="hero-overline">最佳拍摄时刻</div>
                <div className="num hero-time mt-2">{clock}</div>
              </div>
              <span className="hero-timezone">{p.timezoneOffsetSeconds >= 0 ? '+' : ''}{p.timezoneOffsetSeconds / 3600} UTC</span>
            </div>
            <p className="mt-2 text-[12px] text-white/45">{stageName(p.sunAltitudeDeg)} · 建议提前抵达并观察云况</p>
            <div className="mt-5 grid grid-cols-2 gap-x-4 gap-y-5 border-t border-white/[0.09] pt-5">
              <HeroStat label="可拍时长" value={p.timeline.durationMin > 0 ? `${p.timeline.durationMin} 分钟` : '—'} sub={p.timeline.durationMin > 0 ? '有效窗口' : '无有效窗口'} />
              <HeroStat label="二烧概率" value={`${Math.round(p.timeline.afterglowProbability * 100)}%`} sub={p.timeline.afterglowWindow ? afterglowRange(p.timeline.afterglowWindow.fromMin, p.timeline.afterglowWindow.toMin) : '无有效窗口'} />
              <HeroStat label={`${sunLabel}方位`} value={`${p.sunAzimuthDeg.toFixed(0)}°`} sub={compassName16(p.sunAzimuthDeg)} />
              <HeroStat label="峰值太阳高度" value={`${p.sunAltitudeDeg >= 0 ? '+' : ''}${p.sunAltitudeDeg.toFixed(1)}°`} sub="相对地平线" />
            </div>
          </aside>
        </div>
      </div>
    </section>
  );
}

function HeroStat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="min-w-0">
      <div className="text-[11px] text-white/38">{label}</div>
      <div className="num mt-1.5 text-[15px] font-medium text-white/85">{value}</div>
      {sub && <div className="mt-1 truncate text-[11px] text-white/32">{sub}</div>}
    </div>
  );
}

function ConfidenceBadge({ value, disagreement, uncertainty, completeness, coverage }: {
  value: number;
  disagreement: number;
  uncertainty: number;
  completeness: number;
  coverage: number;
}) {
  const pct = Math.round(value * 100);
  const color = pct >= 75 ? '#80cfc3' : pct >= 50 ? '#f2b880' : '#ff8a93';
  const ringLength = 2 * Math.PI * 12;
  const coverageText = coverage === 0 ? '无交叉验证' : `交叉验证覆盖 ${Math.round(coverage * 100)}%`;
  return (
    <div
      className="hero-confidence"
      title={`置信度由主源完整度 ${Math.round(completeness * 100)}%、${coverageText}和模型分歧 ${Math.round(disagreement * 100)}% 共同决定。综合不确定性 ${Math.round(uncertainty * 100)}%。`}
    >
      <div className="relative grid h-8 w-8 place-items-center">
        <svg viewBox="0 0 30 30" className="absolute inset-0 -rotate-90">
          <circle cx="15" cy="15" r="12" fill="none" stroke="rgba(255,255,255,0.10)" strokeWidth="1.5" />
          <circle cx="15" cy="15" r="12" fill="none" stroke={color} strokeWidth="1.5" strokeLinecap="round" strokeDasharray={ringLength} strokeDashoffset={ringLength * (1 - value)} />
        </svg>
        <span className="num relative text-[11px] font-semibold" style={{ color }}>{pct}</span>
      </div>
      <div>
        <div className="text-[11px] text-white/45">预测置信度</div>
        <div className="mt-0.5 text-[11px] text-white/30">{coverageText}</div>
      </div>
    </div>
  );
}

function HorizonBackdrop({ theme, accent }: { theme: string; accent: string }) {
  const palette = GRADE_THEME[theme as keyof typeof GRADE_THEME] ?? GRADE_THEME.none;
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden rounded-[20px]" aria-hidden="true">
      <div className="absolute inset-0" style={{ background: `linear-gradient(112deg, ${palette.from} 0%, rgba(16,20,27,0.96) 47%, ${palette.to} 145%)` }} />
      <div className="hero-sun-glow" style={{ background: `radial-gradient(circle, ${accent}38, transparent 68%)` }} />
      <div className="hero-horizon-lines" />
      <div className="absolute inset-0 bg-gradient-to-t from-black/20 via-transparent to-white/[0.015]" />
    </div>
  );
}

function WarnIcon() {
  return (
    <svg viewBox="0 0 14 14" className="h-3.5 w-3.5 shrink-0" fill="currentColor">
      <path d="M7 1.2 13.2 12H.8L7 1.2Zm0 3.1a.62.62 0 0 0-.62.66l.16 3.2a.46.46 0 0 0 .92 0l.16-3.2A.62.62 0 0 0 7 4.3Zm0 4.6a.72.72 0 1 0 0 1.44.72.72 0 0 0 0-1.44Z" />
    </svg>
  );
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
