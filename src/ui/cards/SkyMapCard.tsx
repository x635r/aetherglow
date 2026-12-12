import { useId, useMemo } from 'react';
import type { SunsetPredictionOutput } from '../../engine/types';
import { InfoTip } from '../primitives';

/**
 * 「PLATE VII · 450KM POLAR SKY CHART」19 世纪铜版画极坐标天图。
 */
export function SkyMapCard({ p }: { p: SunsetPredictionOutput }) {
  const uid = useId();
  const washId = `hz-wash-${uid}`;

  const W = 260;
  const H = 260;
  const cx = W / 2;
  const cy = H / 2;
  const R = 98;

  const rings = p.rings;
  const maxKm = 450;
  const rOf = (km: number) => (km / maxKm) * R;

  const fovHalf = 34;
  const az = p.sunAzimuthDeg;

  const sectors = useMemo(
    () =>
      rings.map((r) => {
        const score = Math.max(0, Math.min(1, r.score));
        const rInner = r.ringKm === 0 ? 0 : rOf(Math.max(12, r.ringKm - 24));
        const rOuter = r.ringKm === 0 ? rOf(12) : Math.min(R, rOf(r.ringKm + 24));
        return { r, score, rInner, rOuter };
      }),
    [rings],
  );

  const colorFor = (score: number, blocked: boolean) => {
    if (blocked) return 'rgba(169, 43, 58, 0.58)';
    if (score > 0.55) return 'rgba(200, 70, 35, 0.72)';
    if (score > 0.34) return 'rgba(166, 106, 30, 0.56)';
    if (score > 0.16) return 'rgba(39, 68, 114, 0.34)';
    return 'rgba(28, 27, 25, 0.10)';
  };

  const arcSector = (inner: number, outer: number, a0: number, a1: number) => {
    const rad = (d: number) => ((d - 90) * Math.PI) / 180;
    const p0 = { x: cx + Math.cos(rad(a0)) * inner, y: cy + Math.sin(rad(a0)) * inner };
    const p1 = { x: cx + Math.cos(rad(a1)) * outer, y: cy + Math.sin(rad(a1)) * outer };
    const p2 = { x: cx + Math.cos(rad(a0)) * outer, y: cy + Math.sin(rad(a0)) * outer };
    const p3 = { x: cx + Math.cos(rad(a1)) * inner, y: cy + Math.sin(rad(a1)) * inner };
    return [
      `M ${p0.x.toFixed(2)} ${p0.y.toFixed(2)}`,
      `L ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`,
      `A ${outer} ${outer} 0 0 1 ${p1.x.toFixed(2)} ${p1.y.toFixed(2)}`,
      `L ${p3.x.toFixed(2)} ${p3.y.toFixed(2)}`,
      `A ${inner} ${inner} 0 0 0 ${p0.x.toFixed(2)} ${p0.y.toFixed(2)}`,
      'Z',
    ].join(' ');
  };

  const degreeTicks = useMemo(() => {
    const out: Array<{ deg: number; major: boolean }> = [];
    for (let deg = 0; deg < 360; deg += 15) {
      out.push({ deg, major: deg % 45 === 0 });
    }
    return out;
  }, []);

  return (
    <section className="atlas-plate col-span-full xl:col-span-4 rounded-[2px] border border-[#1C1B19]/25 bg-[#FAF7F1] p-4 shadow-[0_1px_2px_rgba(28,27,25,0.04)] sm:p-5">
      <header className="flex items-start justify-between gap-3 border-b border-[#1C1B19]/15 pb-3">
        <div className="min-w-0">
          <div className="num text-[11px] font-medium uppercase tracking-[0.16em] text-[#69645B]">
            PLATE VII · 450KM POLAR SKY CHART
          </div>
          <h2
            className="mt-1 text-[18px] font-semibold leading-snug tracking-[0.02em] text-[#1C1B19]"
            style={{
              fontFamily:
                "'Iowan Old Style', 'Palatino Linotype', 'Songti SC', 'STSong', 'Noto Serif CJK SC', Georgia, serif",
            }}
          >
            区域火烧云分布
          </h2>
          <p className="num mt-0.5 text-[12px] leading-snug text-[#46433D]">
            {p.eventExists ? `朝向 ${az.toFixed(0)}° · 0–450km` : '无地平线交点 · 0–450km'}
          </p>
        </div>
        <div className="shrink-0 pt-0.5">
          <InfoTip text="19 世纪铜版画式极坐标天图：圆心为观测者，向外 450km 为真实大圆距离。扇叶矿物色洗 = 该环「受光云幕得分」（云量 × 受光 × 透过率）；胭脂红 = 地形阻断。" />
        </div>
      </header>

      <div className="mt-3 rounded-[2px] border border-[#1C1B19]/15 bg-[#FAF7F1] py-2">
        <svg
          viewBox="0 0 260 260"
          width={240}
          height={240}
          className="mx-auto block shrink-0"
          role="img"
          aria-label="区域火烧云热力分布"
        >
          <defs>
            <radialGradient id={washId}>
              <stop offset="0" stopColor="rgba(200, 70, 35, 0.14)" />
              <stop offset="1" stopColor="rgba(166, 106, 30, 0.02)" />
            </radialGradient>
          </defs>

          {/* 浅羊皮纸底盘与双层铜版画外框 */}
          <circle cx={cx} cy={cy} r={R} fill="#FAF7F1" />
          <circle cx={cx} cy={cy} r={R + 3.2} fill="none" stroke="rgba(28, 27, 25, 0.28)" strokeWidth="0.7" />

          {/* 外圈方位刻度线 */}
          {degreeTicks.map(({ deg, major }) => {
            const rad = ((deg - 90) * Math.PI) / 180;
            const r1 = R - (major ? 4.5 : 2.5);
            const r2 = R;
            return (
              <line
                key={deg}
                x1={cx + Math.cos(rad) * r1}
                y1={cy + Math.sin(rad) * r1}
                x2={cx + Math.cos(rad) * r2}
                y2={cy + Math.sin(rad) * r2}
                stroke={major ? 'rgba(28, 27, 25, 0.42)' : 'rgba(28, 27, 25, 0.22)'}
                strokeWidth={major ? '0.9' : '0.6'}
              />
            );
          })}

          {/* 对角象限细虚线 */}
          {[45, 135].map((deg) => {
            const rad = ((deg - 90) * Math.PI) / 180;
            return (
              <line
                key={deg}
                x1={cx - Math.cos(rad) * R}
                y1={cy - Math.sin(rad) * R}
                x2={cx + Math.cos(rad) * R}
                y2={cy + Math.sin(rad) * R}
                stroke="rgba(28, 27, 25, 0.10)"
                strokeWidth="0.7"
                strokeDasharray="2 3"
              />
            );
          })}

          {/* 主十字准线 */}
          <line x1={cx - R} y1={cy} x2={cx + R} y2={cy} stroke="rgba(28, 27, 25, 0.24)" strokeWidth="0.9" />
          <line x1={cx} y1={cy - R} x2={cx} y2={cy + R} stroke="rgba(28, 27, 25, 0.24)" strokeWidth="0.9" />

          {/* 视场与矿物色洗云幕扇叶（无地平线交点时 cleanly hidden） */}
          {p.eventExists && (
            <>
              <path d={arcSector(0, R, az - fovHalf, az + fovHalf)} fill={`url(#${washId})`} />

              {sectors.map(({ r, score, rInner, rOuter }) => (
                <path
                  key={r.ringKm}
                  d={arcSector(rInner, rOuter, az - fovHalf, az + fovHalf)}
                  fill={colorFor(score, r.terrainBlocked)}
                  stroke="rgba(28, 27, 25, 0.22)"
                  strokeWidth="0.6"
                >
                  <title>{`${r.ringKm}km · 得分 ${(score * 100).toFixed(0)} · 云 ${Math.round(r.cloudCoverTotal)}% · T ${r.transmittance.toFixed(2)}`}</title>
                </path>
              ))}
            </>
          )}

          {/* 细墨线同心距离环：80 标在南轴，150 / 280 / 450 标在东轴，带纸底光晕防东向日出扇叶遮挡 */}
          {[80, 150, 280, 450].map((km) => (
            <g key={km}>
              <circle
                cx={cx}
                cy={cy}
                r={rOf(km)}
                fill="none"
                stroke={km === 450 ? 'rgba(28, 27, 25, 0.65)' : 'rgba(28, 27, 25, 0.22)'}
                strokeWidth={km === 450 ? '1.1' : '0.85'}
                strokeDasharray={km === 450 ? undefined : '2.5 2.5'}
              />
              {km === 80 ? (
                <text
                  x={cx + 3}
                  y={cy + rOf(km) + 11}
                  textAnchor="start"
                  fontSize="12"
                  fill="#46433D"
                  paintOrder="stroke"
                  stroke="#FAF7F1"
                  strokeWidth="3"
                  strokeLinejoin="round"
                  fontFamily="JetBrains Mono, ui-monospace, monospace"
                >
                  {km}
                </text>
              ) : (
                <text
                  x={cx + rOf(km) - 2}
                  y={cy - 4}
                  textAnchor="end"
                  fontSize="12"
                  fill="#46433D"
                  paintOrder="stroke"
                  stroke="#FAF7F1"
                  strokeWidth="3"
                  strokeLinejoin="round"
                  fontFamily="JetBrains Mono, ui-monospace, monospace"
                >
                  {km}
                </text>
              )}
            </g>
          ))}

          {/* 矿物朱红太阳方位向量 */}
          {p.eventExists && (
            <g transform={`rotate(${az} ${cx} ${cy})`}>
              <line
                x1={cx}
                y1={cy}
                x2={cx}
                y2={cy - R - 10}
                stroke="#C84623"
                strokeWidth="1.8"
                strokeLinecap="round"
              />
              <circle cx={cx} cy={cy - R - 10} r="6.5" fill="#C84623" opacity="0.16" />
              <circle
                cx={cx}
                cy={cy - R - 10}
                r="3.2"
                fill="#C84623"
                stroke="#FAF7F1"
                strokeWidth="0.9"
              />
            </g>
          )}

          {/* 铜版画四方方位标（fontSize=12 -> 11.08px >= 11px） */}
          {[
            { d: 0, t: 'N' },
            { d: 90, t: 'E' },
            { d: 180, t: 'S' },
            { d: 270, t: 'W' },
          ].map(({ d, t }) => {
            const rad = ((d - 90) * Math.PI) / 180;
            return (
              <text
                key={t}
                x={cx + Math.cos(rad) * (R + 13.5)}
                y={cy + Math.sin(rad) * (R + 13.5) + 4}
                textAnchor="middle"
                fontSize="12"
                fontWeight="700"
                fill="#1C1B19"
                fontFamily="Iowan Old Style, Palatino Linotype, Georgia, serif"
              >
                {t}
              </text>
            );
          })}

          {/* 中心观测点 */}
          <circle cx={cx} cy={cy} r="6" fill="none" stroke="#236B5E" strokeWidth="1" opacity="0.65" />
          <circle cx={cx} cy={cy} r="3" fill="#236B5E" stroke="#FAF7F1" strokeWidth="0.8" />
        </svg>
      </div>

      {p.eventExists ? (
        <>
          {/* 矿物色洗图例 */}
          <div className="mt-2.5 flex flex-wrap items-center justify-center gap-3 text-[11px] text-[#46433D]">
            <span className="flex items-center gap-1.5">
              <span className="h-2 w-3 rounded-[1px] bg-[#C84623]/80" />
              大烧
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-2 w-3 rounded-[1px] bg-[#A66A1E]/70" />
              中烧
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-2 w-3 rounded-[1px] bg-[#274472]/45" />
              弱
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-2 w-3 rounded-[1px] bg-[#A92B3A]/75" />
              阻断
            </span>
          </div>

          {/* 得分前三环速览 */}
          <div className="mt-3 space-y-1.5 border-t border-[#1C1B19]/15 pt-2.5">
            {[...rings]
              .sort((a, b) => b.score - a.score)
              .slice(0, 3)
              .map((r) => (
                <div key={r.ringKm} className="flex items-center gap-2 text-[11.5px]">
                  <span className="num w-11 shrink-0 text-[#46433D]">{r.ringKm}km</span>
                  <div className="h-1.5 flex-1 overflow-hidden rounded-[1px] bg-[#E5DED0]">
                    <div
                      className="h-full rounded-[1px]"
                      style={{
                        width: `${Math.min(100, r.score * 100)}%`,
                        background: r.terrainBlocked
                          ? '#A92B3A'
                          : r.score > 0.4
                            ? '#C84623'
                            : '#A66A1E',
                      }}
                    />
                  </div>
                  <span className="num w-7 shrink-0 text-right font-semibold text-[#1C1B19]">
                    {(r.score * 100).toFixed(0)}
                  </span>
                </div>
              ))}
          </div>
        </>
      ) : (
        <div className="mt-3 rounded-[2px] border border-[#8B5613]/40 bg-[#EDE7DC] px-3 py-2 text-[11.5px] leading-relaxed text-[#46433D]">
          极昼 / 极夜期间无地平线交点，方位热力扇区已隐藏。
        </div>
      )}
    </section>
  );
}
