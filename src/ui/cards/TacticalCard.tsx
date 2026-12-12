import { useMemo } from 'react';
import type { SunsetPredictionOutput } from '../../engine/types';
import { localClock } from '../../engine/SunsetPhysicsEngine';
import { useStore } from '../../state/store';
import { InfoTip } from '../primitives';

const SERIF_FONT =
  "'Iowan Old Style', 'Palatino Linotype', 'Songti SC', 'STSong', 'Noto Serif CJK SC', Georgia, serif";

const HEIGHT_PRESETS = [
  { v: 0, label: '地面' },
  { v: 300, label: '楼顶' },
  { v: 900, label: '低云上' },
  { v: 1500, label: '云海' },
  { v: 2000, label: '高山' },
];

export function TacticalCard({ p }: { p: SunsetPredictionOutput }) {
  const { query, setObserverHeight, resetObserverHeight } = useStore();
  const h = query.observerHeightM;

  // 高原站点（如拉萨 groundMsl=3650m）925/850hPa 均位于地下时返回 null，
  // 明确区分「无地上低云等压面」与真实低云高度，消除死代码与误报。
  const groundMsl = p.groundElevationM;
  const lowBase = useMemo<number | null>(() => {
    const l925 = p.layers.find((l) => l.key === '925')?.altitudeM;
    if (l925 != null && l925 > groundMsl + 50) return l925;
    const l850 = p.layers.find((l) => l.key === '850')?.altitudeM;
    if (l850 != null && l850 > groundMsl + 50) return l850;
    return null;
  }, [p.layers, groundMsl]);

  const lowTop = useMemo<number | null>(() => {
    if (lowBase === null) return null;
    const l850 = p.layers.find((l) => l.key === '850')?.altitudeM;
    const top = l850 != null && l850 > groundMsl + 50 ? l850 : lowBase;
    return Math.max(lowBase, top);
  }, [p.layers, lowBase, groundMsl]);

  const observerMsl = p.observerHeightM;
  const cloudSeaThresholdM = lowTop !== null ? lowTop + 120 : null;
  const hasLowCloud = useMemo(
    () =>
      lowBase !== null &&
      p.layers.some(
        (l) =>
          (l.key === '1000' || l.key === '925' || l.key === '850') &&
          l.altitudeM > groundMsl + 50 &&
          l.cover > 5,
      ),
    [p.layers, lowBase, groundMsl],
  );
  const aboveLow = cloudSeaThresholdM === null || observerMsl > cloudSeaThresholdM;
  const aboveCloudBase = !hasLowCloud || lowBase === null || observerMsl > lowBase;

  const badgeLabel = !hasLowCloud ? '无低云遮挡' : aboveLow ? '低云之上' : '低云之下';
  const badgePositive = !hasLowCloud || aboveLow;

  const sunWord = p.mode === 'sunrise' ? '日出' : '日落';
  const clock = p.eventExists ? localClock(p.timeline.peakMs, p.timezoneOffsetSeconds) : '—';
  const exposureText = p.eventExists ? gradeExposure(p) : '—';
  const wbSpec = p.eventExists ? whiteBalanceSpec(p) : '—';
  const isoSpec = p.eventExists ? (p.spectral.aod > 0.5 ? 'ISO 100 · 去雾' : 'ISO 100 · 长曝') : '—';
  const godRayPct = Math.round(p.tactical.godRayProbability * 100);

  return (
    <section
      className="atlas-plate col-span-full xl:col-span-5 flex flex-col rounded-[2px] border border-[rgba(28,27,25,0.24)] bg-[#FAF7F1] text-[#1C1B19] shadow-[0_1px_2px_rgba(28,27,25,0.04)]"
      aria-label="PLATE V · 拍摄策略与机位手账"
    >
      {/* ── 图版眉题 ── */}
      <header className="border-b border-[rgba(28,27,25,0.18)] px-4 pt-4 pb-3 sm:px-5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="num flex flex-wrap items-center gap-x-2 text-[11.5px] font-semibold uppercase tracking-[0.14em] text-[#69645B]">
              <span className="text-[#B23A1A]">PLATE V</span>
              <span aria-hidden="true">·</span>
              <span>FIELD EXPEDITION LEDGER</span>
            </div>
            <h2
              className="mt-1 text-[19px] font-semibold leading-snug tracking-[0.01em] text-[#1C1B19]"
              style={{ fontFamily: SERIF_FONT }}
            >
              外拍手账与机位策略
            </h2>
            <p className="mt-0.5 text-[12px] leading-snug text-[#46433D] break-anywhere">
              改变机位高度会实时重算低云遮挡与云海反转
            </p>
          </div>
          <div className="shrink-0 pt-0.5">
            <InfoTip text="AGL = Above Ground Level（离地高度）。无人机法规上限通常 120m，本工具支持 0–2000m 用于模拟高山/航拍机位。" />
          </div>
        </div>
      </header>

      <div className="flex-1 space-y-3.5 px-4 pt-3.5 pb-4 sm:px-5 sm:pb-5">
        {/* ── 铜版画罗盘 + 焦段与方位手账头 ── */}
        <div className="flex items-center gap-3.5 border-b border-[rgba(28,27,25,0.16)] pb-3.5">
          <CompassRose deg={p.eventExists ? p.tactical.directionDeg : null} />
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline justify-between gap-2">
              <span className="num text-[11.5px] font-semibold uppercase tracking-[0.11em] text-[#69645B]">
                建议焦段 · FOCAL
              </span>
              <span className="num text-[12px] font-semibold text-[#B23A1A]">
                {p.eventExists ? `${p.tactical.directionLabel} · ${Math.round(p.tactical.directionDeg)}°` : '—'}
              </span>
            </div>
            <div
              className="mt-0.5 text-[17px] font-semibold leading-snug text-[#1C1B19]"
              style={{ fontFamily: SERIF_FONT }}
            >
              {p.eventExists ? p.tactical.focalLength : '极昼 / 极夜 · 无常规晨昏机位建议'}
            </div>
            <p className="mt-1 text-[12px] leading-relaxed text-[#46433D] break-anywhere">
              {p.eventExists
                ? p.tactical.focalReason
                : `当前日期太阳未跨越地平线，无常规${sunWord}方位与焦段参考。`}
            </p>
          </div>
        </div>

        {/* ── 墨线表格化外拍参数账簿 ── */}
        <div className="border-y border-[rgba(28,27,25,0.22)]">
          <div className="grid grid-cols-2 divide-x divide-[rgba(28,27,25,0.14)] border-b border-[rgba(28,27,25,0.14)]">
            <LedgerCell label="最佳时刻" value={clock} accent={p.eventExists ? '#B23A1A' : '#69645B'} />
            <LedgerCell label="曝光 / EV 包围" value={exposureText} accent={p.eventExists ? '#1C1B19' : '#69645B'} />
          </div>
          <div className="grid grid-cols-2 divide-x divide-[rgba(28,27,25,0.14)]">
            <LedgerCell label="色温 / 白平衡" value={wbSpec} accent={p.eventExists ? '#274472' : '#69645B'} />
            <LedgerCell label="感光度 / 滤镜" value={isoSpec} accent={p.eventExists ? '#1C1B19' : '#69645B'} />
          </div>
        </div>

        {/* ── 无人机 / 高山机位高度模拟器 ── */}
        <div className="rounded-[2px] border border-[rgba(28,27,25,0.20)] bg-[#EDE7DC]/70 p-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <ElevationIcon />
              <span className="num text-[11.5px] font-semibold uppercase tracking-[0.11em] text-[#46433D]">
                机位高度模拟 · ELEVATION
              </span>
            </div>
            <button
              type="button"
              onClick={resetObserverHeight}
              disabled={h === 0}
              className="min-h-[30px] rounded-[2px] border border-[rgba(28,27,25,0.24)] bg-[#FAF7F1] px-2.5 py-1 text-[11.5px] font-medium text-[#1C1B19] transition-colors hover:border-[#B23A1A] hover:text-[#B23A1A] disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:border-[rgba(28,27,25,0.24)] disabled:hover:text-[#1C1B19]"
            >
              归零
            </button>
          </div>

          <div className="mt-2 flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <span className="num text-[24px] font-bold leading-none text-[#B23A1A]">{h}</span>
            <span className="num text-[12px] font-medium text-[#46433D]">m AGL</span>
            {p.groundElevationM > 1 && (
              <span className="num text-[11.5px] text-[#69645B]">→ {Math.round(p.observerHeightM)}m MSL</span>
            )}
            <span
              className="ml-auto rounded-[2px] border px-1.5 py-0.5 text-[11.5px] font-semibold"
              style={{
                borderColor: badgePositive ? 'rgba(35, 107, 94, 0.38)' : 'rgba(139, 86, 19, 0.42)',
                background: badgePositive ? 'rgba(35, 107, 94, 0.10)' : 'rgba(139, 86, 19, 0.10)',
                color: badgePositive ? '#236B5E' : '#8B5613',
              }}
            >
              {badgeLabel}
            </span>
          </div>

          <input
            type="range"
            className="ag-range mt-2 w-full accent-[#C84623]"
            min={0}
            max={2000}
            step={10}
            value={h}
            onChange={(e) => setObserverHeight(Number(e.target.value))}
            aria-label="机位高度"
          />
          <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="快捷机位高度预设">
            {HEIGHT_PRESETS.map((pr) => {
              const active = Math.abs(h - pr.v) <= 30;
              return (
                <button
                  key={pr.v}
                  type="button"
                  onClick={() => setObserverHeight(pr.v)}
                  aria-pressed={active}
                  className={`num min-h-[32px] rounded-[2px] border px-2 py-1 text-[11.5px] transition-colors ${
                    active
                      ? 'border-[#B23A1A] bg-[#FAF7F1] font-bold text-[#B23A1A]'
                      : 'border-[rgba(28,27,25,0.20)] bg-[#FAF7F1]/75 text-[#46433D] hover:border-[rgba(28,27,25,0.42)] hover:text-[#1C1B19]'
                  }`}
                >
                  {pr.label} {pr.v}m
                </button>
              );
            })}
          </div>

          {/* 机位状态判定 */}
          <div className="mt-2.5 space-y-1.5 border-t border-[rgba(28,27,25,0.12)] pt-2 text-[12px] leading-snug">
            {hasLowCloud && lowBase !== null ? (
              <StatusLine
                ok={aboveCloudBase}
                text={
                  aboveCloudBase
                    ? `已升至低云底 ${Math.round(lowBase)}m 之上，视野越过低云`
                    : `仍在低云底 ${Math.round(lowBase)}m 之下，可能被低云遮挡`
                }
              />
            ) : (
              <StatusLine ok text="当前无显著低云遮挡，机位高度主要影响地平线视角，不改变云幕受光" />
            )}
            {p.cloudSeaReversal && (
              <StatusLine
                ok
                text={`云海反转生效：低云已成为脚下反射幕布（+${p.cloudSeaBonus.toFixed(2)} 鲜艳度）`}
                accent="#236B5E"
              />
            )}
            {hasLowCloud &&
              cloudSeaThresholdM !== null &&
              !p.cloudSeaReversal &&
              h >= 300 &&
              (observerMsl <= cloudSeaThresholdM ? (
                <StatusLine
                  ok={false}
                  text={`尚未越过低云顶安全高度（约 ${Math.round(cloudSeaThresholdM)}m MSL = 850hPa 云顶 + 120m 余量），继续抬高可越过低云`}
                  accent="#8B5613"
                />
              ) : (
                <StatusLine
                  ok={false}
                  text="已越过低云顶，但低云覆盖率不足 40%，未形成连续云海反射幕"
                  accent="#69645B"
                />
              ))}
          </div>
        </div>

        {/* ── 丁达尔光 / 霞光道 ── */}
        <div className="border-t border-[rgba(28,27,25,0.16)] pt-3">
          <div className="flex items-baseline justify-between gap-2">
            <span className="num text-[11.5px] font-semibold uppercase tracking-[0.11em] text-[#46433D]">
              丁达尔光 / 霞光道
            </span>
            <span
              className="num text-[13.5px] font-bold"
              style={{
                color: !p.eventExists
                  ? '#69645B'
                  : p.tactical.godRayProbability > 0.5
                    ? '#8B5613'
                    : '#46433D',
              }}
            >
              {p.eventExists ? `${godRayPct}%` : '—'}
            </span>
          </div>
          <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-[1px] bg-[#E5DED0]">
            <div
              className="h-full transition-[width] duration-500"
              style={{
                width: p.eventExists ? `${Math.max(0, Math.min(100, godRayPct))}%` : '0%',
                background: p.tactical.godRayProbability > 0.5 ? '#A66A1E' : '#69645B',
              }}
            />
          </div>
          <p className="mt-1.5 text-[12px] leading-relaxed text-[#46433D] break-anywhere">
            {p.eventExists ? p.tactical.godRayNote : '极昼 / 极夜状态，无常规低仰角霞光道评估。'}
          </p>
        </div>

        {/* ── 外拍手账核对清单与观测脚注 ── */}
        {!p.eventExists ? (
          <div className="rounded-[2px] border border-[rgba(139,86,19,0.35)] border-l-[3px] border-l-[#8B5613] bg-[#EDE7DC] p-3.5 text-[12px] leading-relaxed text-[#1C1B19]">
            <div className="font-semibold" style={{ fontFamily: SERIF_FONT }}>
              极昼 / 极夜状态 · 无常规{sunWord}外拍清单
            </div>
            <p className="mt-1 text-[#46433D]">
              太阳未跨越地平线，所有晨昏曝光、色温与构图建议已置空；上方机位高度模拟仅作低云层海拔参考。
            </p>
          </div>
        ) : (
          <div className="rounded-[2px] border border-[rgba(28,27,25,0.16)] bg-[#FAF7F1] p-3">
            <div className="num mb-1.5 text-[11.5px] font-semibold uppercase tracking-[0.11em] text-[#46433D]">
              外拍核对笔记 · FIELD NOTES
            </div>
            <ul className="space-y-1.5 text-[12px] leading-snug text-[#1C1B19]">
              <li className="flex items-start gap-2">
                <span className="num mt-[1px] shrink-0 font-bold text-[#B23A1A]" aria-hidden="true">
                  01
                </span>
                <span className="break-anywhere text-[#46433D]">{p.tactical.exposureHint}</span>
              </li>
              <li className="flex items-start gap-2">
                <span className="num mt-[1px] shrink-0 font-bold text-[#B23A1A]" aria-hidden="true">
                  02
                </span>
                <span className="break-anywhere text-[#46433D]">{p.tactical.compositionHint}</span>
              </li>
              <li className="flex items-start gap-2">
                <span className="num mt-[1px] shrink-0 font-bold text-[#274472]" aria-hidden="true">
                  03
                </span>
                <span className="break-anywhere text-[#46433D]">
                  {p.tactical.isoHint} {lowDeckText(lowBase, lowTop, groundMsl)}。
                </span>
              </li>
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}

function gradeExposure(p: SunsetPredictionOutput): string {
  if (p.grade === 'none' || p.grade === 'faint') return '−0.7 EV';
  if (p.grade === 'major' || p.grade === 'extreme' || p.grade === 'premium' || p.grade === 'epic') {
    return '−1.3 EV · 包围';
  }
  return '−1.0 EV';
}

function whiteBalanceSpec(p: SunsetPredictionOutput): string {
  if (p.spectral.tone === 'crystal' || p.spectral.tone === 'clean') {
    return '5800K · 锁暖调';
  }
  if (p.spectral.tone === 'hazy' || p.spectral.tone === 'dusty') {
    return '5000K · 抑灰雾';
  }
  return '5400K · 日光档';
}

function LedgerCell({
  label,
  value,
  accent,
}: {
  label: string;
  value: string;
  accent?: string;
}) {
  return (
    <div className="px-2.5 py-2">
      <div className="text-[11.5px] text-[#69645B]">{label}</div>
      <div
        className="num mt-0.5 truncate text-[12.5px] font-semibold"
        style={{ color: accent ?? '#1C1B19' }}
        title={value}
      >
        {value}
      </div>
    </div>
  );
}

function StatusLine({ ok, text, accent }: { ok: boolean; text: string; accent?: string }) {
  const color = accent ?? (ok ? '#236B5E' : '#8B5613');
  return (
    <div className="flex items-start gap-2">
      <span
        className="mt-[2px] grid h-4 w-4 shrink-0 place-items-center rounded-[2px] border text-[11px] font-bold leading-none"
        style={{
          borderColor: `${color}55`,
          background: `${color}16`,
          color,
        }}
        aria-hidden="true"
      >
        {ok ? '✓' : '!'}
      </span>
      <span className="text-[#1C1B19] break-anywhere">{text}</span>
    </div>
  );
}

/** 古典铜版画罗盘 SVG：墨线刻度、衬线方位字标（渲染字号 ≥ 11.5px）、矿物朱红太阳方位指针与扇区 */
function CompassRose({ deg }: { deg: number | null }) {
  const cx = 48;
  const cy = 48;
  const ticks = Array.from({ length: 36 }, (_, idx) => idx * 10);

  return (
    <div className="relative grid h-[98px] w-24 shrink-0 place-items-center">
      <svg
        viewBox="0 0 96 98"
        width={96}
        height={98}
        className="block"
        role="img"
        aria-label={deg !== null ? `太阳方位角 ${Math.round(deg)} 度` : '无太阳方位角'}
      >
        <g className={deg === null ? 'opacity-50' : undefined}>
          {/* 外圈铜版双线 */}
          <circle cx={cx} cy={cy} r={34} fill="#FAF7F1" stroke="rgba(28, 27, 25, 0.28)" strokeWidth={0.8} />
          <circle cx={cx} cy={cy} r={31} fill="none" stroke="#1C1B19" strokeWidth={1.1} />
          <circle
            cx={cx}
            cy={cy}
            r={20}
            fill="none"
            stroke="rgba(28, 27, 25, 0.18)"
            strokeWidth={0.8}
            strokeDasharray="2 2"
          />

          {/* 十字准星 */}
          <line x1={cx} y1={17} x2={cx} y2={79} stroke="rgba(28, 27, 25, 0.12)" strokeWidth={0.75} />
          <line x1={17} y1={cy} x2={79} y2={cy} stroke="rgba(28, 27, 25, 0.12)" strokeWidth={0.75} />

          {/* 36 枚墨线分度刻度 */}
          {ticks.map((a) => {
            const rad = ((a - 90) * Math.PI) / 180;
            const isCardinal = a % 90 === 0;
            const isMajor = a % 30 === 0;
            const inner = isCardinal ? 25 : isMajor ? 27.5 : 29;
            return (
              <line
                key={a}
                x1={cx + Math.cos(rad) * inner}
                y1={cy + Math.sin(rad) * inner}
                x2={cx + Math.cos(rad) * 31}
                y2={cy + Math.sin(rad) * 31}
                stroke="#1C1B19"
                strokeOpacity={isCardinal ? 0.85 : isMajor ? 0.55 : 0.28}
                strokeWidth={isCardinal ? 1.3 : isMajor ? 0.95 : 0.7}
              />
            );
          })}

          {/* 太阳方位扇区与朱红指针 */}
          {deg !== null && (
            <g transform={`rotate(${deg} ${cx} ${cy})`}>
              {/* 受光扇区（±22°） */}
              <path
                d="M48 48 L36.8 20.2 A30 30 0 0 1 59.2 20.2 Z"
                fill="rgba(200, 70, 35, 0.15)"
                stroke="rgba(200, 70, 35, 0.35)"
                strokeWidth={0.7}
              />
              {/* 指针尾端 */}
              <line x1={cx} y1={cy} x2={cx} y2={62} stroke="#46433D" strokeWidth={1.1} strokeLinecap="round" />
              {/* 主指针 */}
              <line x1={cx} y1={cy} x2={cx} y2={19} stroke="#C84623" strokeWidth={2} strokeLinecap="round" />
              <polygon points="48,15 44.8,22.5 48,20.5 51.2,22.5" fill="#C84623" />
              <circle cx={cx} cy={19} r={2.2} fill="#FAF7F1" stroke="#C84623" strokeWidth={1.2} />
            </g>
          )}

          {/* 中心轴钉 */}
          <circle cx={cx} cy={cy} r={2.3} fill="#FAF7F1" stroke="#1C1B19" strokeWidth={1.2} />

          {/* 衬线四正方位字标（scale=1.0，fontSize=11.5 ≥ 11px） */}
          <text
            x={cx}
            y={11}
            textAnchor="middle"
            fontSize={11.5}
            fontWeight={700}
            fill="#B23A1A"
            style={{ fontFamily: SERIF_FONT }}
          >
            N
          </text>
          <text
            x={89}
            y={52}
            textAnchor="middle"
            fontSize={11.5}
            fontWeight={600}
            fill="#46433D"
            style={{ fontFamily: SERIF_FONT }}
          >
            E
          </text>
          <text
            x={cx}
            y={94}
            textAnchor="middle"
            fontSize={11.5}
            fontWeight={600}
            fill="#46433D"
            style={{ fontFamily: SERIF_FONT }}
          >
            S
          </text>
          <text
            x={7}
            y={52}
            textAnchor="middle"
            fontSize={11.5}
            fontWeight={600}
            fill="#46433D"
            style={{ fontFamily: SERIF_FONT }}
          >
            W
          </text>
        </g>

        {deg === null && (
          <text
            x={cx}
            y={52}
            textAnchor="middle"
            fontSize={13}
            fontWeight={600}
            fill="#46433D"
            style={{ fontFamily: 'JetBrains Mono, monospace' }}
          >
            —
          </text>
        )}
      </svg>
    </div>
  );
}

function ElevationIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      className="h-3.5 w-3.5 text-[#C84623]"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.35"
      aria-hidden="true"
    >
      <path d="M2 13h12M3.5 11.5 7 5.5l2.5 3.5 1.8-2.2 1.7 4.7" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="11.8" cy="3.8" r="1.2" />
    </svg>
  );
}

function lowDeckText(lowBaseM: number | null, lowTopM: number | null, groundMslM: number): string {
  if (lowBaseM === null || lowTopM === null) {
    return `本站地面 ${Math.round(groundMslM)}m 已在低云等压面之上，低云层位于山下`;
  }
  const aglOf = (msl: number) => Math.max(Math.round(msl - groundMslM), 0);
  const lowAgl = aglOf(lowBaseM);
  const topAgl = aglOf(lowTopM);
  const base = `低云底约 ${Math.round(lowBaseM)}m（海拔）/ 距地 ${lowAgl}m`;
  const top = topAgl > lowAgl ? `，云顶约 ${Math.round(lowTopM)}m / 距地 ${topAgl}m` : '';
  return `${base}${top}`;
}
