import { useEffect, useMemo, useState } from 'react';
import { useStore } from './state/store';
import { TopBar } from './ui/TopBar';
import { HeroScore } from './ui/cards/HeroScore';
import { RayMarchCard } from './ui/cards/RayMarchCard';
import { TimelineCard } from './ui/cards/TimelineCard';
import { TacticalCard } from './ui/cards/TacticalCard';
import { CloudProfileCard } from './ui/cards/CloudProfileCard';
import { DiagnosticsStudio } from './ui/cards/DiagnosticsStudio';
import { SkyMapCard } from './ui/cards/SkyMapCard';
import { R_EFF_KM, VIVIDNESS_CEILING } from './engine/constants';
import type { ModelId } from './engine/types';

export default function App() {
  const { status, error, prediction: p, load, query, setQuery, quotaResetAtMs, stale, staleAgeMs } = useStore();

  // 首次加载
  useEffect(() => {
    void load();
  }, [load]);

  const sunEventWord = query.mode === 'sunrise' ? '日出' : '日落';
  const promote = (m: ModelId) => setQuery({ primaryModel: m });

  return (
    <div className="grain app-shell relative min-h-screen text-[#1C1B19]">
      <TopBar />

      <main className="relative z-10 mx-auto max-w-[1440px] px-4 pb-20 pt-5 sm:px-6 sm:pt-6 lg:px-8">
        {status === 'error' && p != null && (
          <ErrorBanner
            message={error}
            onRetry={() => load({ force: false })}
            resetAtMs={quotaResetAtMs}
            hasStaleData
          />
        )}
        {status !== 'error' && stale && p != null && (
          <div
            role="status"
            aria-live="polite"
            className="mb-4 flex flex-wrap items-center gap-2.5 rounded-[2px] border border-[#274472]/40 bg-[#FAF7F1] px-4 py-2.5 shadow-[0_1px_2px_rgba(28,27,25,0.04)]"
          >
            <span className="rounded-[2px] border border-[#274472]/35 bg-[#274472]/10 px-2 py-0.5 font-mono text-[11px] font-semibold text-[#274472]">
              非实时数据
            </span>
            <span className="min-w-0 flex-1 text-[12px] text-[#46433D] break-anywhere">
              数据源暂时不可用，当前展示的是 {Math.round((staleAgeMs || 0) / 60000)} 分钟前的缓存。{sunEventWord}前后请以实况为准。
            </span>
            <button
              type="button"
              onClick={() => load({ force: true })}
              className="btn-ghost shrink-0 border-[#274472]/40 text-[#274472] hover:border-[#274472] hover:bg-[#274472]/10"
            >
              尝试刷新
            </button>
          </div>
        )}

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {p && (!p.eventExists || p.primaryCompleteness === 0) ? (
            <section role="status" className="atlas-plate col-span-full space-y-3 p-6">
              <h2 className="text-lg font-semibold">{p.locationLabel} · {p.mode === 'sunrise' ? '朝霞' : '晚霞'}</h2>
              {!p.eventExists ? (
                <p>当地当天无{p.mode === 'sunrise' ? '日出' : '日落'}，无法计算常规霞光窗口。请切换日期或地点。</p>
              ) : (
                <>
                  <p>主模型在该时段缺少有效分层云量，无法判断霞光强度。请切换模型或日期。</p>
                  {p.modelPeaks.map(m => (
                    <button key={m.model} className="quiet-button mr-2" disabled={status !== 'ready'}
                      onClick={() => promote(m.model)}>切换至 {m.label}</button>
                  ))}
                </>
              )}
            </section>
          ) : p ? (
            <>
              <div className="col-span-full">
                <HeroScore p={p} />
              </div>

              <SectionHeading
                chapter="CHAPTER I"
                plates="PLATE II–III"
                title="光的路径与云属剖面"
                caption="从云的高度到地平线的地形遮挡，解析暮光如何穿越大气抵达镜头。"
              />
              <RayMarchCard />
              <CloudProfileCard p={p} />

              <SectionHeading
                chapter="CHAPTER II"
                plates="PLATE IV–V"
                title="时序演化与外拍手账"
                caption="将分钟级光强演进转译为拍摄时刻、方位角、焦段与曝光手账。"
              />
              <TimelineCard p={p} />
              <TacticalCard p={p} />

              <SectionHeading
                chapter="CHAPTER III"
                plates="PLATE VI–VIII"
                title="光谱证据与多源观测"
                caption="保留可追溯的光谱通量、逐层贡献、多数值模式比对与 450 km 极坐标天图。"
              />
              <DiagnosticsStudio p={p} models={query.models} onPromote={promote} />
              <SkyMapCard p={p} />
              <MethodCard />
            </>
          ) : status === 'error' ? (
            <ErrorEmptyState
              message={error}
              resetAtMs={quotaResetAtMs}
              onRetry={() => load({ force: false })}
            />
          ) : (
            <LoadingSkeleton />
          )}
        </div>

        <Footer />
      </main>
    </div>
  );
}

function SectionHeading({
  chapter,
  plates,
  title,
  caption,
}: {
  chapter: string;
  plates: string;
  title: string;
  caption: string;
}) {
  return (
    <div className="section-heading col-span-full">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <span className="section-index">{chapter}</span>
          <span className="text-[#1C1B19]/30" aria-hidden="true">·</span>
          <span className="atlas-kicker">{plates}</span>
        </div>
        <h2 className="mt-1">{title}</h2>
        <p>{caption}</p>
      </div>
      <span className="section-rule" aria-hidden="true" />
    </div>
  );
}

/** 首屏初始化失败（status === 'error' && !p）时的独立恢复卡片 */
function ErrorEmptyState({
  message,
  resetAtMs,
  onRetry,
}: {
  message: string | null;
  resetAtMs?: number;
  onRetry: () => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  const quota = resetAtMs != null && resetAtMs > 0;
  useEffect(() => {
    if (!quota) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [quota]);

  const remainMs = quota ? Math.max(0, resetAtMs! - now) : 0;
  const remainMin = Math.ceil(remainMs / 60000);
  const recovered = quota && remainMs <= 0;

  return (
    <section
      role="alert"
      className="atlas-plate double-rule-top col-span-full mx-auto my-8 w-full max-w-xl p-6 pt-7 sm:p-8 sm:pt-9"
    >
      <div className="atlas-kicker mb-2 text-[#69645B]">
        {quota ? 'OBSERVATORY NOTICE · RATE LIMIT' : 'OBSERVATORY NOTICE · CONNECTION'}
      </div>
      <div className="flex items-start gap-3">
        <span
          className={`mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-[2px] border font-mono text-sm font-bold ${
            quota
              ? 'border-[#8B5613] bg-[#8B5613]/10 text-[#8B5613]'
              : 'border-[#A92B3A] bg-[#A92B3A]/10 text-[#A92B3A]'
          }`}
        >
          !
        </span>
        <div>
          <h2 className="bento-title text-[18px] text-[#1C1B19]">
            {quota ? (recovered ? '数据源额度已恢复' : '数据源额度暂时耗尽') : '暂时无法获取气象场数据'}
          </h2>
          <p className="mt-1 text-[13px] leading-relaxed text-[#46433D]">
            {quota
              ? recovered
                ? 'Open-Meteo 的小时额度已重置，点击下方按钮重新拉取预测。'
                : `Open-Meteo 免费额度（5000 单位/小时）已用尽，约 ${remainMin} 分钟后恢复。单次查询约消耗 106.5 单位（3 模型 × 6 环 × 58 变量）。`
              : message ?? '网络超时或气象服务暂不可用。'}
          </p>
        </div>
      </div>

      <p className="mt-4 border-t border-[#1C1B19]/[0.12] pt-3 text-[12.5px] leading-relaxed text-[#69645B]">
        你可以检查网络连接、在顶部切换其他城市或日期（命中本地缓存的站点可直接查看），或在服务恢复后重试。
      </p>

      <div className="mt-5 flex flex-wrap items-center gap-2.5">
        <button
          type="button"
          onClick={onRetry}
          disabled={quota && !recovered}
          className={`btn-ghost font-semibold ${
            quota
              ? 'border-[#8B5613] text-[#8B5613] hover:bg-[#8B5613]/10'
              : 'border-[#A92B3A] text-[#A92B3A] hover:bg-[#A92B3A]/10'
          }`}
        >
          {quota ? (recovered ? '重新拉取' : `${remainMin} 分钟后重试`) : '重新请求'}
        </button>
      </div>
    </section>
  );
}

/**
 * 顶部错误横幅（已有旧数据时展示）。
 */
function ErrorBanner({
  message,
  onRetry,
  resetAtMs,
  hasStaleData,
}: {
  message: string | null;
  onRetry: () => void;
  resetAtMs?: number;
  hasStaleData?: boolean;
}) {
  const [now, setNow] = useState(() => Date.now());
  const quota = resetAtMs != null && resetAtMs > 0;
  useEffect(() => {
    if (!quota) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [quota]);

  const remainMs = quota ? Math.max(0, resetAtMs! - now) : 0;
  const remainMin = Math.ceil(remainMs / 60000);
  const recovered = quota && remainMs <= 0;

  if (quota) {
    return (
      <div
        role="alert"
        className="mb-4 flex flex-wrap items-center gap-3 rounded-[2px] border border-[#8B5613]/50 bg-[#FAF7F1] px-4 py-3 shadow-[0_1px_2px_rgba(28,27,25,0.04)]"
      >
        <span className="rounded-[2px] border border-[#8B5613]/40 bg-[#8B5613]/10 px-2 py-0.5 font-mono text-[11px] font-semibold text-[#8B5613]">
          {recovered ? '额度已恢复' : '数据源额度耗尽'}
        </span>
        <span className="min-w-0 flex-1 text-[12px] text-[#46433D] break-anywhere">
          {recovered
            ? 'Open-Meteo 的小时额度已重置，可以重新拉取。'
            : `Open-Meteo 免费额度（5000 单位/小时）已用尽，约 ${remainMin} 分钟后恢复。本应用单次查询约消耗 106.5 单位（3 模型 × 6 环 × 58 变量）。`}
          {hasStaleData && ' 下方展示的是最近一次成功获取的数据。'}
        </span>
        <button
          type="button"
          onClick={onRetry}
          disabled={!recovered}
          className="btn-ghost shrink-0 border-[#8B5613] text-[#8B5613] hover:bg-[#8B5613]/10 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {recovered ? '重新拉取' : `${remainMin} 分钟后重试`}
        </button>
      </div>
    );
  }

  return (
    <div
      role="alert"
      className="mb-4 flex flex-wrap items-center gap-3 rounded-[2px] border border-[#A92B3A]/50 bg-[#FAF7F1] px-4 py-3 shadow-[0_1px_2px_rgba(28,27,25,0.04)]"
    >
      <span className="rounded-[2px] border border-[#A92B3A]/40 bg-[#A92B3A]/10 px-2 py-0.5 font-mono text-[11px] font-semibold text-[#A92B3A]">
        数据请求失败
      </span>
      <span className="min-w-0 flex-1 text-[12px] text-[#46433D] break-anywhere">
        {message ?? '未知错误'}
        {hasStaleData && ' · 下方展示的是最近一次成功获取的数据'}
      </span>
      <button
        type="button"
        onClick={onRetry}
        className="btn-ghost shrink-0 border-[#A92B3A] text-[#A92B3A] hover:bg-[#A92B3A]/10"
      >
        重试
      </button>
    </div>
  );
}

function LoadingSkeleton() {
  return (
    <>
      <div className="col-span-full">
        <div className="atlas-plate skeleton-sweep h-[300px] sm:h-[340px]" />
      </div>
      <div className="col-span-full xl:col-span-8">
        <div className="atlas-plate skeleton-sweep h-[420px]" />
      </div>
      <div className="col-span-full xl:col-span-4">
        <div className="atlas-plate skeleton-sweep h-[420px]" />
      </div>
      {Array.from({ length: 4 }).map((_, i) => (
        <div key={i} className="col-span-full sm:col-span-6 xl:col-span-3">
          <div className="atlas-plate skeleton-sweep h-[240px]" />
        </div>
      ))}
      <div
        role="status"
        aria-live="polite"
        className="col-span-full flex items-center justify-center gap-2.5 py-6 text-[12px] text-[#46433D]"
      >
        <span className="h-2 w-2 animate-pulse rounded-full bg-[#B23A1A]" />
        <span className="font-mono tracking-[0.04em]">正在建立三维光路网格并同步 3 源等压面气象场…</span>
      </div>
    </>
  );
}

/** 方法论说明卡：占满整宽，把物理管线坦白地讲清楚 */
function MethodCard() {
  const steps = useMemo(
    () => [
      {
        n: '01',
        t: '天文几何',
        d: 'NOAA 太阳位置算法求日出/日落，沿方位角用球面大圆铺 6 个环（0/30/80/150/280/450km），日落前 20 分钟至后 40 分钟、日出前 40 分钟至后 20 分钟，每 2 分钟采样。',
      },
      {
        n: '02',
        t: '等压面云层',
        d: '1000/925/850/700/600/500/400/300/250/200hPa 十层云量 + 位势高度（三模型交集层），600–500hPa 为黄金层，250–200hPa 为卷云顶。云幕质量函数在 25–75% 云量时最高。',
      },
      {
        n: '03',
        t: '曲率切线光追',
        d: `H_ray = H + d·tanα + d²/(2·${R_EFF_KM}km)。地形高于光线即归零；沿途云量按 Beer–Lambert 累加 τ；跌破海平面即晨昏线。`,
      },
      {
        n: '04',
        t: 'CAMS 光谱消光',
        d: 'Rayleigh(λ⁻⁴) 与气溶胶 Angström 分通道积分得 RGB。AOD<0.18、能见度>20km、少沙尘时判为「水晶红」，饱和度增益按洁净度连续取值（约 ×1.15–1.27），不是固定常数。',
      },
      {
        n: '05',
        t: '综合量化',
        d: `逐层「质量 × 受光 × 透过 × 可见」按角色并集合成 × 晨昏辉光 × 光谱增益 → 鲜艳度标尺 0–${VIVIDNESS_CEILING.toFixed(1)}（显示上限），并输出起烧/峰值/二烧时间轴。`,
      },
    ],
    [],
  );

  return (
    <section className="atlas-plate method-card col-span-full w-full p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#1C1B19]/15 pb-3.5">
        <div>
          <div className="atlas-kicker">APPENDIX · RADIATIVE TRANSFER PIPELINE</div>
          <h2 className="bento-title mt-1 text-[17px]">物理管线 · 五步方法论</h2>
          <p className="mt-1 text-[12.5px] leading-snug text-[#46433D]">
            光路积分估算各层受光与消光，再按云层角色和暮光阶段加权评分。
          </p>
        </div>
        <span className="num shrink-0 rounded-[2px] border border-[#1C1B19]/25 bg-[#EDE7DC] px-2.5 py-1 text-[11.5px] font-medium text-[#1C1B19]">
          R_eff {R_EFF_KM} km
        </span>
      </div>
      <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {steps.map((s) => (
          <div key={s.n} className="rounded-[2px] border border-[#1C1B19]/15 bg-[#F6F2EA] p-3">
            <div className="flex items-center gap-2 border-b border-[#1C1B19]/10 pb-1.5">
              <span className="num text-[11.5px] font-semibold text-[#B23A1A]">{s.n}</span>
              <span className="font-serif text-[13.5px] font-semibold text-[#1C1B19]">{s.t}</span>
            </div>
            <p className="mt-2 text-[12px] leading-relaxed text-[#46433D] break-anywhere">{s.d}</p>
          </div>
        ))}
        <div className="rounded-[2px] border border-[#B23A1A]/35 bg-[#B23A1A]/[0.06] p-3">
          <div className="flex items-center gap-2 border-b border-[#B23A1A]/20 pb-1.5">
            <span className="font-mono text-[11.5px] font-bold text-[#B23A1A]">★</span>
            <span className="font-serif text-[13.5px] font-semibold text-[#1C1B19]">紫霞二烧</span>
          </div>
          <p className="mt-2 text-[12px] leading-relaxed text-[#46433D] break-anywhere">
            太阳低于地平线时，远处高云仍可能受光。指数综合高云贡献和经验时间窗，无法保证出现紫色。
          </p>
        </div>
      </div>
    </section>
  );
}

function Footer() {
  return (
    <footer className="double-rule-top mt-12 pt-5 text-center">
      <div className="atlas-kicker text-[#69645B]">
        COLOPHON · AETHERGLOW METEOROLOGICAL TWILIGHT ATLAS
      </div>
      <p className="mt-2 text-[12px] text-[#46433D]">
        数据来源：Open-Meteo（ECMWF IFS / NOAA GFS / DWD ICON）· CAMS 气溶胶 · Copernicus DEM 高程
      </p>
      <p className="mt-1 text-[11.5px] text-[#69645B]">
        AetherGlow 穹霞 · 免 Key 物理预测引擎 · 结果仅供摄影观测决策参考，不构成官方气象预报
      </p>
    </footer>
  );
}
