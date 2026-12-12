import { LEVEL_BY_KEY, LEVEL_KEYS } from '../../engine/constants';
import type { SunsetPredictionOutput } from '../../engine/types';
import { InfoTip, Panel } from '../primitives';
import {
  CLOUD_ROLE_COLORS,
  CLOUD_ROLE_FILLS,
  CLOUD_ROLE_LABELS,
  type CloudRoleKey,
} from '../shared/cloudRoleColors';

const LEGEND_ROLES: readonly CloudRoleKey[] = ['golden', 'high', 'mid', 'low'];

const SERIF_FONT =
  'var(--font-serif, "Iowan Old Style", "Palatino Linotype", "Songti SC", "STSong", "Noto Serif CJK SC", Georgia, serif)';

/**
 * PLATE III · BOTANICAL CLOUD STRATA
 * Luke Howard 博物云图版 —— 3 属铜版画标本 + 200→1000 hPa 墨线云量与透过率双层条。
 */
export function CloudProfileCard({ p }: { p: SunsetPredictionOutput }) {
  const layers = [...LEVEL_KEYS]
    .reverse()
    .map((k) => p.layers.find((l) => l.key === k))
    .filter((l): l is NonNullable<typeof l> => l != null);
  const groundMsl = p.groundElevationM;

  const stratumCover = (roles: readonly string[]) => {
    const valid = layers.filter((l) => roles.includes(l.role) && l.altitudeM >= groundMsl - 30);
    if (valid.length === 0) return 0;
    return Math.round(Math.max(...valid.map((l) => l.cover)));
  };

  const specimens = [
    {
      key: 'cirrus',
      img: '/illustrations/cloud-cirrus.webp',
      alt: '高空卷云铜版画标本插图',
      latin: 'Cirrus',
      cn: '高空卷云',
      cover: stratumCover(['high']),
      accent: CLOUD_ROLE_COLORS.high,
    },
    {
      key: 'altocumulus',
      img: '/illustrations/cloud-altocumulus.webp',
      alt: '黄金高积云铜版画标本插图',
      latin: 'Altocumulus',
      cn: '黄金高积云',
      cover: stratumCover(['golden', 'mid']),
      accent: CLOUD_ROLE_COLORS.golden,
    },
    {
      key: 'stratocumulus',
      img: '/illustrations/cloud-stratus.webp',
      alt: '低空层积云铜版画标本插图',
      latin: 'Stratocumulus',
      cn: '低空层积云',
      cover: stratumCover(['low']),
      accent: CLOUD_ROLE_COLORS.low,
    },
  ] as const;

  return (
    <Panel
      className="col-span-full xl:col-span-4 h-full flex flex-col"
      title="垂直云量廓线"
      subtitle="PLATE III · BOTANICAL CLOUD STRATA · 200 → 1000 hPa"
      right={
        <InfoTip
          align="right"
          text="自上而下对应 200hPa（约 12km 卷云）到 1000hPa（近地面）。灰墨条长度 = 该层云量%；矿物色条 = 云量 × 远场光路透过%（穿过沿途云层与地形后剩余的照明透过率，与物理拆解表「环透过」同口径）。黄金层（600/500hPa）是火烧云主战场。"
        />
      }
      bodyClass="!pt-0 flex-1 flex flex-col"
    >
      {/* 3-Column Botanical Specimen Strip (native 4:3 640x480) */}
      <div className="mb-3 grid grid-cols-3 gap-2 border-b border-[#1C1B19]/15 pb-3">
        {specimens.map((spec) => (
          <figure
            key={spec.key}
            className="flex min-w-0 flex-col rounded-[2px] border border-[#1C1B19]/[0.22] bg-[#FAF7F1] p-1"
          >
            <div className="relative overflow-hidden border border-[#1C1B19]/15 bg-[#F6F2EA]">
              <img
                src={spec.img}
                alt={spec.alt}
                width={640}
                height={480}
                loading="lazy"
                decoding="async"
                className="block aspect-[4/3] w-full object-cover"
              />
              <span
                className="num pointer-events-none absolute right-1 top-1 border border-[#1C1B19]/25 bg-[#FAF7F1]/[0.92] px-1.5 py-0.5 font-mono text-[11px] font-semibold leading-none tabular-nums"
                style={{ color: spec.accent }}
              >
                {spec.cover}%
              </span>
            </div>
            <figcaption className="mt-1.5 flex flex-col gap-0.5 px-0.5">
              <span
                className="text-[11px] italic leading-tight text-[#1C1B19]"
                style={{ fontFamily: SERIF_FONT }}
              >
                {spec.latin}
              </span>
              <span className="truncate text-[11px] leading-tight text-[#69645B]">{spec.cn}</span>
            </figcaption>
          </figure>
        ))}
      </div>

      {/* 200 → 1000 hPa Archival Ink & Mineral Pigment Strata Bars */}
      <div className="flex flex-1 flex-col justify-between gap-[3px]">
        {layers.map((l) => {
          const isUnderground = l.altitudeM < groundMsl - 30;
          const coverPct = Math.round(l.cover);
          const transPct = Math.round(l.transmittance * 100);
          const roleKey = (l.role in CLOUD_ROLE_COLORS ? l.role : 'high') as CloudRoleKey;
          const textColor = CLOUD_ROLE_COLORS[roleKey];
          const fillColor = CLOUD_ROLE_FILLS[roleKey];
          const isFocus = roleKey === 'golden';
          const effectivePct = Math.round(l.cover * l.transmittance);

          return (
            <div
              key={l.key}
              className={`grid grid-cols-[40px_1fr_48px] items-center gap-1.5 rounded-[2px] px-1.5 py-[3.5px] ${
                isFocus ? 'border-l-2 border-[#C84623] bg-[#C84623]/[0.06]' : 'border-l-2 border-transparent'
              } ${isUnderground ? 'opacity-45' : ''}`}
              title={`${LEVEL_BY_KEY[l.key].hpa}hPa · ${Math.round(l.altitudeM)}m${
                isUnderground ? ' · 位于地下' : ` · 云量 ${coverPct}% · 透过 ${transPct}%`
              }`}
            >
              <div className="num flex items-baseline justify-end gap-0.5 font-mono text-[11px] leading-none">
                <span className={isFocus ? 'font-semibold text-[#B23A1A]' : 'text-[#46433D]'}>
                  {LEVEL_BY_KEY[l.key].hpa}
                </span>
              </div>

              <div className="relative h-[8px] w-full overflow-hidden rounded-[1px] border border-[#1C1B19]/[0.14] bg-[#EFEAE0]">
                {!isUnderground && (
                  <>
                    <div
                      className="absolute inset-y-0 left-0 rounded-[1px] bg-[#1C1B19]/[0.30]"
                      style={{ width: `${Math.max(coverPct, coverPct > 0 ? 3 : 0)}%` }}
                    />
                    {effectivePct > 0 && (
                      <div
                        className="absolute inset-y-0 left-0 rounded-[1px]"
                        style={{ width: `${effectivePct}%`, background: fillColor, opacity: 0.94 }}
                      />
                    )}
                  </>
                )}
              </div>

              <div className="num text-right font-mono text-[11px] leading-none tabular-nums">
                {isUnderground ? (
                  <span className="text-[#69645B]">地下</span>
                ) : (
                  <>
                    <span className="font-medium text-[#1C1B19]">{coverPct}</span>
                    <span className="mx-[1px] text-[#69645B]">/</span>
                    <span className="font-semibold" style={{ color: textColor }}>
                      {transPct}
                    </span>
                  </>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-[#1C1B19]/[0.12] pt-2 text-[11px] leading-none text-[#69645B]">
        <span className="num font-mono">云量% / 透过%</span>
        <div className="flex flex-wrap items-center gap-2.5">
          {LEGEND_ROLES.map((role) => (
            <span key={role} className="flex items-center gap-1">
              <span
                className="h-1.5 w-1.5 rounded-[1px]"
                style={{ background: CLOUD_ROLE_FILLS[role] }}
              />
              <span>{CLOUD_ROLE_LABELS[role]}</span>
            </span>
          ))}
        </div>
      </div>
    </Panel>
  );
}

/**
 * AOD / 通透度仪表 —— 墨线铜版刻度半环仪表盘（SVG）。
 */
export function AerosolGauge({ p, embedded = false }: { p: SunsetPredictionOutput; embedded?: boolean }) {
  const s = p.spectral;
  const aodMax = 1.0;
  const aodPct = s.available ? Math.min(s.aod / aodMax, 1) : 0;
  const aodText = s.available ? s.aod.toFixed(2) : '—';
  const visMax = 40;
  const visPct = Math.min(s.visibilityKm / visMax, 1);

  const toneColor =
    s.tone === 'crystal'
      ? '#236B5E'
      : s.tone === 'clean'
        ? '#274472'
        : s.tone === 'dusty'
          ? '#A66A1E'
          : s.tone === 'hazy'
            ? '#C84623'
            : '#69645B';

  const content = (
    <div className="flex flex-col items-center">
      <GaugeSvg value={aodPct} color={toneColor} label="AOD" display={aodText} sub="550nm" />

      <div className="mt-1.5 w-full space-y-2">
        <MiniMeter label="能见度" value={`${s.visibilityKm.toFixed(0)} km`} pct={visPct} color="#274472" />
        <MiniMeter label="饱和度增益" value={`×${s.saturationGain.toFixed(2)}`} pct={(s.saturationGain - 0.3) / 1.05} color="#A66A1E" />
        <MiniMeter label="浑浊惩罚" value={`${Math.round((1 - s.hazePenalty) * 100)}%`} pct={1 - s.hazePenalty} color="#C84623" />
      </div>

      <div className="mt-2.5 grid w-full grid-cols-2 gap-1.5">
        <PairStat label="PM2.5" value={s.pm25Measured ? s.pm25.toFixed(0) : '—'} unit="µg/m³" />
        <PairStat label="湿度" value={`${s.humidity.toFixed(0)}`} unit="%" />
        <PairStat
          className="col-span-2"
          label="臭氧"
          value={`${s.ozoneDu.toFixed(0)}`}
          unit={s.ozoneMeasured ? 'DU' : 'DU (气候值)'}
        />
      </div>

      <p className="mt-2.5 w-full text-[11.5px] leading-relaxed text-[#46433D] break-anywhere">{s.detail}</p>

      {s.crystal && (
        <div className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-[2px] border border-[#236B5E]/35 bg-[#236B5E]/[0.08] px-2 py-1">
          <CrystalIcon />
          <span className="text-[11px] font-semibold text-[#236B5E]">
            水晶天 · 饱和度 ×{s.saturationGain.toFixed(2)}
          </span>
        </div>
      )}
      {!s.available && (
        <div className="mt-2 flex w-full items-center justify-center rounded-[2px] border border-[#8B5613]/40 bg-[#A66A1E]/[0.09] px-2 py-1">
          <span className="text-[11px] font-semibold text-[#8B5613]">
            气溶胶缺测 · 按气候学中值保守估计
          </span>
        </div>
      )}
    </div>
  );

  if (embedded) {
    return (
      <div className="min-w-0">
        <div className="mb-2 flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 className="bento-title text-[#1C1B19]">CAMS 光谱消光</h3>
            <p className="mt-0.5 text-[12px] leading-snug text-[#69645B] break-anywhere">
              {s.toneLabel} · AOD {aodText}
            </p>
          </div>
          <InfoTip text="AOD（550nm 气溶胶光学厚度）主导色彩饱和度：低 AOD + 高能见度 = 瑞利主导的纯净绯红；高 AOD + 高湿 = 米氏散射洗白。饱和度增益与浑浊惩罚直接乘入鲜艳度。" />
        </div>
        {content}
      </div>
    );
  }

  return (
    <Panel
      className="col-span-full sm:col-span-6 lg:col-span-3 xl:col-span-2"
      title="CAMS 光谱消光"
      subtitle={`${s.toneLabel} · AOD ${aodText}`}
      right={<InfoTip text="AOD（550nm 气溶胶光学厚度）主导色彩饱和度：低 AOD + 高能见度 = 瑞利主导的纯净绯红；高 AOD + 高湿 = 米氏散射洗白。饱和度增益与浑浊惩罚直接乘入鲜艳度。" />}
      bodyClass="!pt-0"
    >
      {content}
    </Panel>
  );
}

function GaugeSvg({
  value,
  color,
  label,
  display,
  sub,
}: {
  value: number;
  color: string;
  label: string;
  display: string;
  sub: string;
}) {
  const R = 46;
  const cx = 66;
  const cy = 60;
  const start = 150;
  const sweep = 240;
  const rad = (d: number) => (d * Math.PI) / 180;
  const pt = (deg: number, radius = R) => ({
    x: cx + Math.cos(rad(deg)) * radius,
    y: cy + Math.sin(rad(deg)) * radius,
  });
  const arcPath = (fromDeg: number, toDeg: number) => {
    const a = pt(fromDeg);
    const b = pt(toDeg);
    const large = toDeg - fromDeg > 180 ? 1 : 0;
    return `M ${a.x.toFixed(2)} ${a.y.toFixed(2)} A ${R} ${R} 0 ${large} 1 ${b.x.toFixed(2)} ${b.y.toFixed(2)}`;
  };

  const endDeg = start + sweep * Math.max(0.001, Math.min(1, value));
  const ticks = Array.from({ length: 11 }, (_, i) => {
    const deg = start + (sweep * i) / 10;
    const major = i % 2 === 0;
    const p1 = pt(deg, R + 5);
    const p2 = pt(deg, R + (major ? 10 : 8));
    return { i, p1, p2, major };
  });

  return (
    <svg
      viewBox="0 0 132 104"
      width={132}
      height={104}
      className="shrink-0"
      role="img"
      aria-label={`${label} ${display}`}
    >
      {/* Engraved archival ink scale ticks */}
      {ticks.map((t) => (
        <line
          key={t.i}
          x1={t.p1.x.toFixed(2)}
          y1={t.p1.y.toFixed(2)}
          x2={t.p2.x.toFixed(2)}
          y2={t.p2.y.toFixed(2)}
          stroke="#1C1B19"
          strokeOpacity={t.major ? 0.55 : 0.25}
          strokeWidth={t.major ? 1.2 : 0.8}
        />
      ))}

      {/* Recessed track arc */}
      <path
        d={arcPath(start, start + sweep)}
        fill="none"
        stroke="rgba(28,27,25,0.14)"
        strokeWidth="6.5"
        strokeLinecap="round"
      />
      {/* Mineral pigment value arc */}
      <path
        d={arcPath(start, endDeg)}
        fill="none"
        stroke={color}
        strokeWidth="6.5"
        strokeLinecap="round"
        opacity="0.94"
      />
      {/* Ink-rimmed needle marker */}
      <circle
        cx={pt(endDeg).x}
        cy={pt(endDeg).y}
        r="3.2"
        fill="#FAF7F1"
        stroke="#1C1B19"
        strokeWidth="1.5"
      />

      {/* Scale=1.0: fontSize 20px and 11px both render >= 11px */}
      <text
        x={cx}
        y={cy + 3}
        textAnchor="middle"
        fontSize="20"
        fontWeight="700"
        fill="#1C1B19"
        fontFamily="JetBrains Mono, monospace"
      >
        {display}
      </text>
      <text
        x={cx}
        y={cy + 19}
        textAnchor="middle"
        fontSize="11"
        fill="#69645B"
        fontFamily="JetBrains Mono, monospace"
      >
        {label} · {sub}
      </text>
    </svg>
  );
}

function MiniMeter({ label, value, pct, color }: { label: string; value: string; pct: number; color: string }) {
  const p = Math.max(0, Math.min(1, pct));
  return (
    <div>
      <div className="flex items-baseline justify-between text-[11px]">
        <span className="text-[#46433D]">{label}</span>
        <span className="num font-mono font-semibold text-[#1C1B19]">{value}</span>
      </div>
      <div className="mt-1 h-[4px] w-full overflow-hidden rounded-[1px] bg-[#E5DED0]">
        <div
          className="h-full rounded-[1px] transition-[width] duration-500"
          style={{ width: `${p * 100}%`, background: color }}
        />
      </div>
    </div>
  );
}

function PairStat({
  label,
  value,
  unit,
  className = '',
}: {
  label: string;
  value: string;
  unit: string;
  className?: string;
}) {
  return (
    <div className={`rounded-[2px] border border-[#1C1B19]/15 bg-[#EDE7DC]/55 px-2 py-1.5 ${className}`}>
      <div className="text-[11px] uppercase tracking-[0.08em] text-[#69645B]">{label}</div>
      <div className="num mt-0.5 font-mono text-[12px] font-semibold text-[#1C1B19]">
        {value}
        <span className="ml-0.5 text-[11px] font-normal text-[#69645B]">{unit}</span>
      </div>
    </div>
  );
}

function CrystalIcon() {
  return (
    <svg viewBox="0 0 14 14" className="h-3 w-3 shrink-0 text-[#236B5E]" fill="none" stroke="currentColor" strokeWidth="1.2" aria-hidden="true">
      <path d="M7 1v12M2 4l10 6M12 4 2 10" />
      <circle cx="7" cy="7" r="1.6" fill="currentColor" stroke="none" />
    </svg>
  );
}
