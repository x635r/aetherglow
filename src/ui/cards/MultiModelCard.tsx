import { MODEL_META } from '../../data/openMeteo';
import { VIVIDNESS_CEILING } from '../../engine/constants';
import type { ModelId, SunsetPredictionOutput } from '../../engine/types';
import { Dot, InfoTip, Panel } from '../primitives';

/** 截断到 [0,1]，用于横轴映射 —— 保证坐标永不越界 */
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * 多模型交叉验证：分歧度、各源峰值、置信度带。
 */
export function MultiModelCard({
  p,
  models,
  onPromote,
}: {
  p: SunsetPredictionOutput;
  models: ModelId[];
  onPromote: (m: ModelId) => void;
}) {
  const peaks = p.modelPeaks;
  const vals = peaks.map((m) => m.peakVividness);
  const min = vals.length ? Math.min(...vals) : 0;
  const max = vals.length ? Math.max(...vals) : 0;
  const mean = vals.reduce((a, b) => a + b, 0) / Math.max(vals.length, 1);
  const spread = max - min;
  const hasCrossValidation = p.modelCoverage > 0;
  const fullCrossValidation = p.modelCoverage === 1;

  // **必须用 modelDisagreement，不能用 uncertainty**（审查 P2）：
  // uncertainty = 0.8·分歧 + 0.6·(1−完整度)，把数据缺失也算进了"分歧"。
  // 线上实测曾出现：三源峰值 0.44/0.52/0.02，真实分歧 47.5%，
  // 却因为完整度扣分被显示成 38%，与标题「基本一致」阈值互相打架。
  const d = p.modelDisagreement;
  const agreementLabel = d < 0.18 ? '高度一致' : d < 0.42 ? '基本一致' : d < 0.7 ? '存在分歧' : '分歧显著';
  const agreeLabel = !hasCrossValidation ? '无交叉验证' : fullCrossValidation ? agreementLabel : `交叉验证不完整 · ${agreementLabel}`;
  const agreeColor = !hasCrossValidation ? '#94a3b8' : d < 0.18 ? '#38e8d0' : d < 0.42 ? '#7dd3fc' : d < 0.7 ? '#ffb340' : '#ff6b6b';

  return (
    <Panel
      className="col-span-full sm:col-span-6 lg:col-span-3 xl:col-span-2"
      title="多模型交叉验证"
      subtitle={hasCrossValidation ? `${agreeLabel} · 分歧 ${(d * 100).toFixed(0)}%` : agreeLabel}
      right={<InfoTip text="分歧度 = 峰值极差 /（峰值极差 + 0.55），只在事件窗云量完整度 ≥50% 的模型之间比较。置信度还显式包含主源完整度和交叉验证覆盖率；单源不获得一致性奖励。" />}
      bodyClass="!pt-0"
    >
      {/* 一致性条 */}
      {/*
        横轴原点必须是 **0**，与左下角刻度标着「0」严格一致。
        上一版用 `(v − 0.1) / (CEILING − 0.1)`：峰值 < 0.1 的模型会映射到
        负坐标，被 `overflow-hidden` 直接裁掉（圆点消失），而刻度仍写着 0 ——
        "无烧"的日子恰好是峰值最低的场景，最需要看到的那三个点反而全部不可见。
      */}
      <div className="relative mt-1 h-9 w-full overflow-hidden rounded-lg border border-white/[0.07] bg-white/[0.025]">
        {/* 均值±极差带 */}
        <div
          className="absolute inset-y-0 opacity-25"
          style={{
            left: `${(Math.max(min - spread / 2, 0) / VIVIDNESS_CEILING) * 100}%`,
            width: `${(Math.min(Math.max(spread, 0.02), VIVIDNESS_CEILING) / VIVIDNESS_CEILING) * 100}%`,
            background: `linear-gradient(90deg, ${agreeColor}00, ${agreeColor}, ${agreeColor}00)`,
          }}
        />
        {/* 均值线 */}
        <div
          className="absolute inset-y-0 w-px bg-white/45"
          style={{ left: `${(clamp01(mean / VIVIDNESS_CEILING)) * 100}%` }}
        />
        {/* 各模型点 */}
        {peaks.map((m) => {
          const x = clamp01(m.peakVividness / VIVIDNESS_CEILING) * 100;
          const isPrimary = m.model === p.primaryModel;
          return (
            <button
              key={m.model}
              type="button"
              onClick={() => onPromote(m.model)}
              title={`${m.label}：峰值 ${m.peakVividness.toFixed(2)}（点击切换为主源）`}
              className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full transition-transform hover:scale-125"
              style={{
                left: `${x}%`,
                width: isPrimary ? 11 : 8,
                height: isPrimary ? 11 : 8,
                background: MODEL_META[m.model].color,
                boxShadow: `0 0 10px ${MODEL_META[m.model].color}aa`,
                border: isPrimary ? '1.5px solid rgba(255,255,255,0.85)' : '1px solid rgba(0,0,0,0.4)',
              }}
              aria-label={`${MODEL_META[m.model].short} 峰值 ${m.peakVividness.toFixed(2)}`}
            />
          );
        })}
        <span className="num absolute bottom-0.5 left-1 text-[11px] text-slate-500">0</span>
        <span className="num absolute bottom-0.5 right-1 text-[11px] text-slate-500">{VIVIDNESS_CEILING.toFixed(1)}</span>
      </div>

      {/* 各源明细 */}
      <div className="mt-2.5 space-y-1">
        {peaks.map((m) => {
          const isPrimary = m.model === p.primaryModel;
          return (
            <button
              key={m.model}
              type="button"
              onClick={() => onPromote(m.model)}
              className={`flex w-full items-center gap-2 rounded-lg border px-2 py-1.5 text-left transition-colors ${
                isPrimary ? 'border-amber-300/30 bg-amber-300/[0.07]' : 'border-white/[0.06] hover:border-white/15'
              }`}
              title={isPrimary ? '当前主源' : '点击切换为主源'}
            >
              <Dot color={MODEL_META[m.model].color} />
              <span className="w-10 shrink-0 text-[11px] font-semibold tracking-wide" style={{ color: MODEL_META[m.model].color }}>
                {MODEL_META[m.model].short}
              </span>
              <div className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-white/[0.08]">
                <div
                  className="h-full rounded-full transition-[width] duration-500"
                  style={{
                    width: `${Math.min(100, (m.peakVividness / VIVIDNESS_CEILING) * 100)}%`,
                    background: `${MODEL_META[m.model].color}cc`,
                  }}
                />
              </div>
              <span className="num w-8 shrink-0 text-right text-[11px] font-semibold text-slate-200">
                {m.peakVividness.toFixed(2)}
              </span>
              {isPrimary && (
                <span className="shrink-0 rounded bg-amber-300/20 px-1 text-[11px] font-bold uppercase tracking-wider text-amber-200">
                  主
                </span>
              )}
            </button>
          );
        })}
      </div>

      <div className="mt-2.5 flex items-center justify-between border-t border-white/[0.07] pt-2 text-[11px]">
        <span className="text-slate-500">置信度</span>
        <span className="num font-semibold" style={{ color: agreeColor }}>
          {(p.confidence * 100).toFixed(0)}%
        </span>
      </div>
      <p className="mt-1 text-[11px] leading-snug text-slate-500 break-anywhere">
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
      <div className="mt-1.5 flex flex-wrap gap-1">
        {models.map((m) => (
          <span key={m} className="chip !px-1.5 !py-0.5 !text-[11px]">
            {MODEL_META[m].short}
          </span>
        ))}
      </div>
    </Panel>
  );
}
