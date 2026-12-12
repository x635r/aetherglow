import { LEVEL_BY_KEY } from '../../engine/constants';
import { cloudLitFactor } from '../../engine/optics';
import type { SunsetPredictionOutput } from '../../engine/types';
import { InfoTip, Panel } from '../primitives';
import {
  CLOUD_ROLE_COLORS,
  CLOUD_ROLE_FILLS,
  CLOUD_ROLE_LABELS,
  type CloudRoleKey,
} from '../shared/cloudRoleColors';

const ROLE_ORDER: CloudRoleKey[] = ['golden', 'high', 'mid', 'low'];

/**
 * 逐层光学账簿 + 否决说明 + 光路环衰减。
 */
export function DiagnosticsCard({
  p,
  embedded = false,
}: {
  p: SunsetPredictionOutput;
  embedded?: boolean;
}) {
  const veto = p.veto;

  const body = (
    <>
      {/* 否决状态条 */}
      {veto.active ? (
        <div className="mb-3 rounded-[2px] border border-[#A92B3A]/40 bg-[#A92B3A]/[0.07] p-2.5">
          <div className="flex items-start gap-2.5">
            <span className="mt-0.5 grid h-4 w-4 shrink-0 place-items-center rounded-[2px] border border-[#A92B3A]/45 bg-[#FAF7F1] text-[#A92B3A]">
              <AlertIcon />
            </span>
            <div className="min-w-0">
              <div className="text-[12px] font-semibold text-[#A92B3A]">{veto.title}</div>
              <p className="mt-0.5 text-[11.5px] leading-relaxed text-[#46433D] break-anywhere">
                {veto.detail}
              </p>
            </div>
            <span className="num ml-auto shrink-0 rounded-[2px] border border-[#A92B3A]/35 bg-[#FAF7F1] px-1.5 py-0.5 text-[11px] font-semibold text-[#A92B3A]">
              ×{veto.penalty.toFixed(2)}
            </span>
          </div>
        </div>
      ) : (
        <div className="mb-3 flex items-center gap-2 rounded-[2px] border border-[#236B5E]/35 bg-[#236B5E]/[0.06] px-2.5 py-2">
          <span className="grid h-4 w-4 shrink-0 place-items-center rounded-[2px] border border-[#236B5E]/40 bg-[#FAF7F1] text-[#236B5E]">
            <CheckIcon />
          </span>
          <span className="text-[12px] font-medium text-[#1C1B19]">{veto.title}</span>
          <span className="ml-auto text-[11px] font-medium text-[#236B5E]">光路无否决</span>
        </div>
      )}

      {/* 云层角色图例（统一矿物颜料映射） */}
      <div className="mb-2 flex flex-wrap items-center gap-x-3.5 gap-y-1 text-[11px] text-[#46433D]">
        {ROLE_ORDER.map((role) => (
          <span key={role} className="inline-flex items-center gap-1.5">
            <span
              className="h-2 w-2 shrink-0 rounded-[1px]"
              style={{ background: CLOUD_ROLE_COLORS[role] }}
              aria-hidden="true"
            />
            <span>{CLOUD_ROLE_LABELS[role]}</span>
          </span>
        ))}
      </div>

      {/* 瑞士印刷墨线逐层账簿表 */}
      <div className="overflow-x-auto rounded-[2px] border border-[#1C1B19]/25 bg-[#FAF7F1]">
        <div className="min-w-[300px]">
          <div className="grid grid-cols-[48px_1fr_40px_44px_34px_44px] gap-1.5 border-b border-[#1C1B19]/20 bg-[#EDE7DC] px-2.5 py-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-[#46433D] sm:grid-cols-[54px_1fr_44px_48px_38px_48px]">
            <span>层</span>
            <span>云量</span>
            <span className="text-right">质量</span>
            <span className="text-right">环透过</span>
            <span className="text-center">可见</span>
            <span className="text-right">贡献</span>
          </div>
          <div className="divide-y divide-[#1C1B19]/[0.12]">
            {p.layers.map((l) => {
              const role = l.role as CloudRoleKey;
              const textColor = CLOUD_ROLE_COLORS[role] ?? '#46433D';
              const fillColor = CLOUD_ROLE_FILLS[role] ?? textColor;
              const dbg = p.debug.layerDebug.find((d) => d.key === l.key);
              const lit = cloudLitFactor(l.altitudeM, p.sunAltitudeDeg, l.role);
              const litText = `受光 ${Math.round(lit * 100)}%`;
              return (
                <div
                  key={l.key}
                  className="grid grid-cols-[48px_1fr_40px_44px_34px_44px] items-center gap-1.5 px-2.5 py-1.5 transition-colors hover:bg-[#EDE7DC]/45 sm:grid-cols-[54px_1fr_44px_48px_38px_48px]"
                  style={{
                    backgroundColor: l.role === 'golden' ? 'rgba(200, 70, 35, 0.045)' : undefined,
                  }}
                  title={
                    dbg
                      ? `${litText} · 光路穿层里程 ${dbg.pathKm.toFixed(0)}km · 最优受光环 ${dbg.bestRingKm}km · 累计 τ ${dbg.pathOpticalDepth.toFixed(2)}`
                      : litText
                  }
                >
                  <span
                    className="num flex items-center gap-1.5 text-[11.5px] font-semibold"
                    style={{ color: textColor }}
                  >
                    <span className="h-2 w-2 shrink-0 rounded-[1px]" style={{ background: textColor }} />
                    {LEVEL_BY_KEY[l.key].hpa}
                  </span>
                  <div className="flex items-center gap-2">
                    <div className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-[1px] bg-[#E5DED0]">
                      <div
                        className="h-full rounded-[1px]"
                        style={{ width: `${l.cover}%`, background: fillColor, opacity: 0.85 }}
                      />
                    </div>
                    <span className="num w-6 shrink-0 text-right text-[11.5px] text-[#1C1B19]">
                      {Math.round(l.cover)}
                    </span>
                  </div>
                  <span className="num text-right text-[11.5px] text-[#46433D]">
                    {l.quality.toFixed(2)}
                  </span>
                  <span
                    className={`num text-right text-[11.5px] ${
                      l.terrainBlocked ? 'font-semibold text-[#A92B3A]' : 'text-[#1C1B19]'
                    }`}
                  >
                    {l.transmittance.toFixed(2)}
                  </span>
                  <span
                    className="flex items-center justify-center"
                    title={l.visible >= 1 ? '可见' : l.visible > 0.1 ? '部分可见' : '被低云遮挡'}
                    aria-label={l.visible >= 1 ? '可见' : l.visible > 0.1 ? '部分可见' : '不可见'}
                  >
                    {l.visible >= 1 ? (
                      <span className="text-[#236B5E]">
                        <CheckIcon />
                      </span>
                    ) : l.visible > 0.1 ? (
                      <span className="text-[#8B5613]">
                        <PartialIcon />
                      </span>
                    ) : (
                      <span className="text-[#A92B3A]">
                        <CrossIcon />
                      </span>
                    )}
                  </span>
                  <span
                    className="num text-right text-[11.5px] font-semibold"
                    style={{ color: l.contribution > 0.05 ? textColor : '#69645B' }}
                  >
                    {l.contribution.toFixed(2)}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* 光路环衰减 */}
      <div className="mt-3.5">
        <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#46433D]">
            光路环衰减
          </span>
          <span className="text-[11px] text-[#69645B]">主导光路 · 胭脂红=地形阻断</span>
        </div>
        <div className="flex items-end gap-1.5 border-b border-[#1C1B19]/20 pb-1.5">
          {p.rings.map((r) => {
            const h = 8 + r.transmittance * 32;
            return (
              <div key={r.ringKm} className="flex min-w-0 flex-1 flex-col items-center gap-1">
                <div
                  className="w-full rounded-t-[1px] border-t transition-all duration-500"
                  style={{
                    height: h,
                    borderTopColor: r.terrainBlocked ? '#A92B3A' : '#A66A1E',
                    background: r.terrainBlocked
                      ? 'linear-gradient(to top, rgba(169,43,58,0.22), rgba(169,43,58,0.82))'
                      : `linear-gradient(to top, rgba(166,106,30,0.16), rgba(200,70,35,${0.28 + r.transmittance * 0.56}))`,
                  }}
                  title={`${r.ringKm}km · T=${r.transmittance.toFixed(2)} · 云 ${Math.round(r.cloudCoverTotal)}%${r.terrainBlocked ? ' · 地形阻断' : ''}`}
                />
                <span className="num text-[11px] text-[#46433D]">{r.ringKm}</span>
              </div>
            );
          })}
        </div>
        <div className="mt-2.5 grid grid-cols-3 gap-2">
          <SmallStat label="观测海拔" value={`${Math.round(p.observerHeightM)}m`} />
          <SmallStat label="最低云层" value={lowestLayerLabel(p)} />
          <SmallStat
            label="云海反转"
            value={p.cloudSeaReversal ? '已触发' : '未触发'}
            accent={p.cloudSeaReversal ? '#236B5E' : undefined}
          />
        </div>
      </div>
    </>
  );

  if (embedded) {
    return (
      <div className="min-w-0">
        <div className="mb-2.5 flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 className="text-[13px] font-semibold text-[#1C1B19]">逐层光学账簿 · 可追溯贡献</h3>
            <p className="mt-0.5 text-[12px] leading-snug text-[#46433D] break-anywhere">
              质量 × 受光 × 透过 × 可见 = 贡献；透过 = 阳光沿实际光路穿过各相交云层、降水与地形后剩余的照明份额
            </p>
          </div>
          <InfoTip text="受光(晨昏线)与透过(云光学厚度+地形)是两个独立判据。悬停逐层行可查看受光比例、光路穿层里程与累计 τ。" />
        </div>
        {body}
      </div>
    );
  }

  return (
    <Panel
      className="col-span-full lg:col-span-6 xl:col-span-4"
      title="逐层光学账簿 · 可追溯贡献"
      subtitle="质量 × 受光 × 透过 × 可见 = 贡献；透过 = 阳光沿实际光路穿过各相交云层、降水与地形后剩余的照明份额"
      right={<InfoTip text="受光(晨昏线)与透过(云光学厚度+地形)是两个独立判据。悬停逐层行可查看受光比例、光路穿层里程与累计 τ。" />}
      bodyClass="!pt-0"
    >
      {body}
    </Panel>
  );
}

function AlertIcon() {
  return (
    <svg
      viewBox="0 0 12 12"
      className="h-3 w-3"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M6 2.5v4.2" />
      <circle cx="6" cy="9.3" r="0.7" fill="currentColor" stroke="none" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg
      viewBox="0 0 12 12"
      className="h-3.5 w-3.5"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M2.2 6.3 4.8 8.9 9.8 3.3" />
    </svg>
  );
}

function CrossIcon() {
  return (
    <svg
      viewBox="0 0 12 12"
      className="h-3.5 w-3.5"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M3 3l6 6M9 3 3 9" />
    </svg>
  );
}

function PartialIcon() {
  return (
    <svg
      viewBox="0 0 12 12"
      className="h-3.5 w-3.5"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M2.5 6h7" />
    </svg>
  );
}

function lowestLayerLabel(p: SunsetPredictionOutput): string {
  const withCloud = p.layers.filter((l) => l.cover > 5).sort((a, b) => a.altitudeM - b.altitudeM);
  if (!withCloud.length) return '无';
  const l = withCloud[0];
  return `${LEVEL_BY_KEY[l.key].hpa}hPa · ${Math.round(l.altitudeM)}m`;
}

function SmallStat({ label, value, accent }: { label: string; value: string; accent?: string }) {
  return (
    <div className="rounded-[2px] border border-[#1C1B19]/[0.18] bg-[#F6F2EA] px-2 py-1.5">
      <div className="text-[11px] uppercase tracking-[0.08em] text-[#69645B]">{label}</div>
      <div
        className="num mt-0.5 truncate text-[11.5px] font-semibold"
        style={{ color: accent ?? '#1C1B19' }}
      >
        {value}
      </div>
    </div>
  );
}
