import { MODEL_META } from '../../data/openMeteo';
import { VIVIDNESS_CEILING } from '../../engine/constants';
import type { ModelId, SunsetPredictionOutput } from '../../engine/types';
import { Dot, InfoTip, Panel } from '../primitives';

/** 截断到 [0,1]，用于横轴映射 —— 保证坐标永不越界 */
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * 多模型交叉验证：分歧度、各源峰值、[min, max] 离散区间账簿。
 */
export function MultiModelCard({
  p,
  models,
  onPromote,
  embedded = false,
}: {
  p: SunsetPredictionOutput;
  models: ModelId[];
  onPromote: (m: ModelId) => void;
  embedded?: boolean;
}) {
  const peaks = p.modelPeaks;
  const vals = peaks.map((m) => m.peakVividness);
  const min = vals.length ? Math.min(...vals) : 0;
  const max = vals.length ? Math.max(...vals) : 0;
  const mean = vals.reduce((a, b) => a + b, 0) / Math.max(vals.length, 1);
  const spread = max - min;
  const hasCrossValidation = p.modelCoverage > 0;
  const fullCrossValidation = p.modelCoverage === 1;

  const d = p.modelDisagreement;
  const agreementLabel = d < 0.18 ? '高度一致' : d < 0.42 ? '基本一致' : d < 0.7 ? '存在分歧' : '分歧显著';
  const agreeLabel = !hasCrossValidation
    ? '无交叉验证'
    : fullCrossValidation
      ? agreementLabel
      : `交叉验证不完整 · ${agreementLabel}`;
  const agreeColor = !hasCrossValidation
    ? '#69645B'
    : d < 0.18
      ? '#236B5E'
      : d < 0.42
        ? '#274472'
        : d < 0.7
          ? '#8B5613'
          : '#A92B3A';

  const subtitle = hasCrossValidation ? `${agreeLabel} · 分歧 ${(d * 100).toFixed(0)}%` : agreeLabel;
  const tipText =
    '分歧度 = 峰值极差 /（峰值极差 + 0.55），只在事件窗云量完整度 ≥50% 的模型之间比较。置信度还显式包含主源完整度和交叉验证覆盖率；单源不获得一致性奖励。';

  const minPct = clamp01(min / VIVIDNESS_CEILING) * 100;
  const maxPct = clamp01(max / VIVIDNESS_CEILING) * 100;
  const bandWidthPct = vals.length ? Math.max(maxPct - minPct, 1.2) : 0;
  const bandLeftPct = Math.min(minPct, Math.max(0, 100 - bandWidthPct));

  const body = (
    <>
      {/* [min, max] 离散区间带 */}
      <div className="mt-1">
        <div className="mb-1 flex items-center justify-between text-[11px] text-[#69645B]">
          <span>模型峰值分布区间</span>
          {vals.length > 0 && (
            <span className="num text-[#46433D]">
              [{min.toFixed(2)}, {max.toFixed(2)}] · 均值 {mean.toFixed(2)}
            </span>
          )}
        </div>
        <div className="relative h-10 w-full rounded-[2px] border border-[#1C1B19]/20 bg-[#F6F2EA]">
          <div className="absolute inset-x-3 inset-y-0">
            {/* 四分位细墨刻度线 */}
            {[25, 50, 75].map((pct) => (
              <div
                key={pct}
                className="pointer-events-none absolute inset-y-0 w-px bg-[#1C1B19]/10"
                style={{ left: `${pct}%` }}
              />
            ))}

            {/* 精准 [min, max] 群青离散区间带 */}
            {vals.length > 0 && (
              <div
                className="absolute inset-y-1.5 rounded-[1px] border border-[#274472]/35 bg-[#274472]/15"
                style={{
                  left: `${bandLeftPct}%`,
                  width: `${bandWidthPct}%`,
                }}
                aria-hidden="true"
              />
            )}

            {/* 均值墨线 */}
            {vals.length > 0 && (
              <div
                className="absolute inset-y-0 w-px bg-[#1C1B19]/55"
                style={{ left: `${clamp01(mean / VIVIDNESS_CEILING) * 100}%` }}
                aria-hidden="true"
              />
            )}

            {/* 各模型圆点标记（28×28 触控热区，居中绘制矿物圆点，无裁切） */}
            {peaks.map((m) => {
              const x = clamp01(m.peakVividness / VIVIDNESS_CEILING) * 100;
              const isPrimary = m.model === p.primaryModel;
              const dotColor = MODEL_META[m.model].color;
              return (
                <button
                  key={m.model}
                  type="button"
                  onClick={() => onPromote(m.model)}
                  title={`${m.label}：峰值 ${m.peakVividness.toFixed(2)}（点击设为主源）`}
                  className="group absolute top-1/2 flex h-7 w-7 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full"
                  style={{ left: `${x}%` }}
                  aria-label={`${MODEL_META[m.model].short} 峰值 ${m.peakVividness.toFixed(2)}`}
                >
                  <span
                    className="block rounded-full transition-transform group-hover:scale-125"
                    style={{
                      width: isPrimary ? 12 : 9,
                      height: isPrimary ? 12 : 9,
                      background: dotColor,
                      border: isPrimary ? '2px solid #FAF7F1' : '1.5px solid #FAF7F1',
                      boxShadow: isPrimary
                        ? '0 0 0 1.5px #1C1B19'
                        : '0 0 0 1px rgba(28, 27, 25, 0.35)',
                    }}
                  />
                </button>
              );
            })}
          </div>

          <span className="num pointer-events-none absolute bottom-0.5 left-1.5 text-[11px] text-[#69645B]">
            0
          </span>
          <span className="num pointer-events-none absolute bottom-0.5 right-1.5 text-[11px] text-[#69645B]">
            {VIVIDNESS_CEILING.toFixed(1)}
          </span>
        </div>
      </div>

      {/* 各源对照账簿 */}
      <div className="mt-3 overflow-hidden rounded-[2px] border border-[#1C1B19]/[0.22] bg-[#FAF7F1]">
        <div className="flex items-center justify-between border-b border-[#1C1B19]/[0.18] bg-[#EDE7DC] px-2.5 py-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-[#46433D]">
          <span>数值源与峰值</span>
          <span>主源切换</span>
        </div>
        <div className="divide-y divide-[#1C1B19]/[0.12]">
          {peaks.map((m) => {
            const isPrimary = m.model === p.primaryModel;
            const modelColor = MODEL_META[m.model].color;
            return (
              <div
                key={m.model}
                className={`flex items-center gap-2.5 px-2.5 py-2 transition-colors ${
                  isPrimary ? 'bg-[#C84623]/[0.06]' : 'hover:bg-[#EDE7DC]/45'
                }`}
              >
                <Dot color={modelColor} />
                <span
                  className="w-12 shrink-0 text-[11.5px] font-semibold tracking-wide"
                  style={{ color: modelColor }}
                >
                  {MODEL_META[m.model].short}
                </span>
                <div className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-[1px] bg-[#E5DED0]">
                  <div
                    className="h-full rounded-[1px] transition-[width] duration-500"
                    style={{
                      width: `${Math.min(100, (m.peakVividness / VIVIDNESS_CEILING) * 100)}%`,
                      background: modelColor,
                      opacity: 0.88,
                    }}
                  />
                </div>
                <span className="num w-9 shrink-0 text-right text-[12px] font-semibold text-[#1C1B19]">
                  {m.peakVividness.toFixed(2)}
                </span>
                {isPrimary ? (
                  <span className="inline-flex min-h-[30px] shrink-0 items-center rounded-[2px] border border-[#B23A1A]/45 bg-[#B23A1A]/10 px-2 py-0.5 text-[11px] font-semibold text-[#B23A1A]">
                    当前主源
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => onPromote(m.model)}
                    className="inline-flex min-h-[30px] shrink-0 items-center rounded-[2px] border border-[#1C1B19]/35 bg-[#FAF7F1] px-2.5 py-0.5 text-[11px] font-medium text-[#1C1B19] transition-colors hover:border-[#1C1B19] hover:bg-[#EDE7DC]"
                    title={`切换 ${MODEL_META[m.model].label} 为主源`}
                  >
                    设为主源
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* 置信度与解读 */}
      <div className="mt-3 flex items-center justify-between border-t border-[#1C1B19]/15 pt-2.5 text-[12px]">
        <span className="font-medium text-[#46433D]">综合置信度</span>
        <div className="num flex items-center gap-2.5">
          {vals.length > 1 && <span className="text-[11px] text-[#69645B]">极差 {spread.toFixed(2)}</span>}
          <span className="font-semibold" style={{ color: agreeColor }}>
            {(p.confidence * 100).toFixed(0)}%
          </span>
        </div>
      </div>

      <p className="mt-1.5 text-[12px] leading-relaxed text-[#46433D] break-anywhere">
        {!hasCrossValidation
          ? '只有一个可比主源，一致性未知；请结合临近云图与实况判断。'
          : !fullCrossValidation
            ? '部分模型缺测，当前一致性只覆盖可比模型，结论仍有额外不确定性。'
            : d < 0.18
              ? '当前模型峰值相近；这只说明输入收敛，不构成实拍效果保证。'
              : d < 0.42
                ? '模型大方向相近，仍建议提前 10 分钟到场观察实况。'
                : '模型分歧明显：优先参考本地临近云图与实况，备好多机位与多焦段。'}
      </p>

      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        {models.map((m) => (
          <span
            key={m}
            className="num inline-flex items-center gap-1 rounded-[2px] border border-[#1C1B19]/20 bg-[#EDE7DC]/70 px-1.5 py-0.5 text-[11px] font-medium text-[#46433D]"
          >
            <span
              className="h-1.5 w-1.5 rounded-full"
              style={{ background: MODEL_META[m].color }}
            />
            {MODEL_META[m].short}
          </span>
        ))}
      </div>
    </>
  );

  if (embedded) {
    return (
      <div className="min-w-0">
        <div className="mb-2.5 flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 className="text-[13px] font-semibold text-[#1C1B19]">多模型交叉验证</h3>
            <p className="mt-0.5 text-[12px] leading-snug text-[#46433D] break-anywhere">{subtitle}</p>
          </div>
          <InfoTip text={tipText} />
        </div>
        {body}
      </div>
    );
  }

  return (
    <Panel
      className="col-span-full sm:col-span-6 lg:col-span-3 xl:col-span-2"
      title="多模型交叉验证"
      subtitle={subtitle}
      right={<InfoTip text={tipText} />}
      bodyClass="!pt-0"
    >
      {body}
    </Panel>
  );
}
