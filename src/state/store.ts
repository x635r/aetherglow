/**
 * 全局状态：zustand。持有查询参数、加载态、预测结果、UI 交互状态。
 */

import { create } from 'zustand';
import { predictSunset } from '../engine/SunsetPhysicsEngine';
import type { ModelId, SunMode, SunsetPredictionOutput, GeoPoint, ForecastBundle } from '../engine/types';
import { loadForecastBundle, resolveEvent, QuotaExhaustedError, type ResolvedEvent } from '../data/openMeteo';
import { fetchEnsembleProbability, type EnsembleProbability } from '../data/ensemble';
import { fetchOzoneColumn } from '../data/ozone';
import { sunPosition } from '../engine/astro';
import { LEVEL_BY_KEY, timelineBounds } from '../engine/constants';
import type { LevelKey } from '../engine/constants';

export type DataStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface Query {
  point: GeoPoint;
  label: string;
  dateISO: string;
  mode: SunMode;
  observerHeightM: number;
  primaryModel: ModelId;
  models: ModelId[];
}

interface Store {
  query: Query;
  status: DataStatus;
  error: string | null;
  bundle: ForecastBundle | null;
  resolved: ResolvedEvent | null;
  tzOffsetSeconds: number;
  tzName: string;
  prediction: SunsetPredictionOutput | null;
  lastLoadedAt: number | null;
  fromCache: boolean;
  /**
   * 当前展示的数据是否为**过期缓存**（网络/额度失败时的兜底）。
   */
  stale: boolean;
  staleAgeMs: number;
  staleReason: string | null;
  /** 额度恢复时刻 (epoch ms)；0 = 非额度问题 */
  quotaResetAtMs: number;
  /** 臭氧总柱量 (DU)，来自 NASA POWER；null = 用标准 300 DU */
  ozoneDu: number | null;
  /** 臭氧观测相对事件时刻的滞后小时数 */
  ozoneLagHours: number | null;
  /** 与当前已加载 bundle 绑定的集合预报结果 */
  ensemble: EnsembleProbability | null;
  /** 当前已加载 bundle 对应的查询标识（用于防止跨城市/日期加载竞态串台） */
  loadedQueryKey: string | null;
  /** 加载失败保留旧 prediction 时，标明旧结果所属地点名称 */
  staleLocationLabel: string | null;

  /** Canvas 时间滑块：相对事件的分钟偏移 */
  scrubMin: number;
  /** Canvas 高亮的层 */
  focusLevel: LevelKey;

  setQuery: (patch: Partial<Query>) => void;
  setPoint: (p: GeoPoint, label: string) => void;
  setObserverHeight: (m: number) => void;
  setScrub: (min: number) => void;
  setFocusLevel: (k: LevelKey) => void;
  toggleModel: (m: ModelId) => void;
  resetObserverHeight: () => void;

  load: (opts?: { force?: boolean }) => Promise<void>;
  recompute: () => void;
}

export function todayISO(offsetDays = 0): string {
  const d = new Date(Date.now() + offsetDays * 86400000);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * 按目标城市时区偏移（秒）计算当地「今天 + offsetDays」的 YYYY-MM-DD。
 */
export function todayISOForOffset(tzOffsetSeconds: number, offsetDays = 0): string {
  const ms = Date.now() + tzOffsetSeconds * 1000 + offsetDays * 86400000;
  return new Date(ms).toISOString().slice(0, 10);
}

function queryKeyOf(q: Pick<Query, 'point' | 'dateISO' | 'mode'>): string {
  return `${q.point.lat.toFixed(4)}|${q.point.lon.toFixed(4)}|${q.dateISO}|${q.mode}`;
}

function withEnsemble(
  pred: SunsetPredictionOutput,
  ens: EnsembleProbability | null,
): SunsetPredictionOutput {
  if (!ens) return pred;
  return {
    ...pred,
    dual: {
      ...pred.dual,
      ensemble: {
        probability: ens.probability,
        members: ens.members,
        p10: ens.p10,
        p50: ens.p50,
        p90: ens.p90,
        peakOffsetP10: ens.peakOffsetP10,
        peakOffsetP50: ens.peakOffsetP50,
        peakOffsetP90: ens.peakOffsetP90,
      },
    },
  };
}

const DEFAULT_QUERY: Query = {
  point: { lat: 31.2304, lon: 121.4737 },
  label: '上海 · 外滩',
  dateISO: todayISOForOffset(8 * 3600),
  mode: 'sunset',
  observerHeightM: 0,
  primaryModel: 'ecmwf',
  models: ['ecmwf', 'gfs', 'icon'],
};

/** 请求序号与取消句柄（模块级，不属于 UI 状态） */
let loadSeq = 0;
let inflightAbort: AbortController | null = null;
/** 最近一次 load() 写入的 bundle 引用（区分 load 产生的 bundle 与测试直接注入的 bundle） */
let loadedBundleRef: ForecastBundle | null = null;
/** 机位高度滑块的防抖句柄 */
let heightDebounceTimer: number | null = null;

function clearHeightDebounce(): void {
  if (heightDebounceTimer !== null) {
    clearTimeout(heightDebounceTimer);
    heightDebounceTimer = null;
  }
}

export const useStore = create<Store>((set, get) => ({
  query: DEFAULT_QUERY,
  status: 'idle',
  error: null,
  bundle: null,
  resolved: null,
  tzOffsetSeconds: 8 * 3600,
  tzName: 'Asia/Shanghai',
  prediction: null,
  lastLoadedAt: null,
  fromCache: false,
  stale: false,
  staleAgeMs: 0,
  staleReason: null,
  quotaResetAtMs: 0,
  ozoneDu: null,
  ozoneLagHours: null,
  ensemble: null,
  loadedQueryKey: null,
  staleLocationLabel: null,

  scrubMin: 0,
  focusLevel: '600',

  setQuery: (patch) => {
    const prev = get().query;
    const rawModels = patch.models !== undefined ? [...new Set(patch.models)] : prev.models;
    const nextModels = rawModels.length > 0 ? rawModels : prev.models;
    let nextPrimary = patch.primaryModel ?? prev.primaryModel;
    let finalModels = nextModels;

    // 维护 models.length >= 1 与 models.includes(primaryModel) 不变式
    if (patch.primaryModel !== undefined && !finalModels.includes(nextPrimary)) {
      finalModels = [...finalModels, nextPrimary];
    } else if (!finalModels.includes(nextPrimary)) {
      nextPrimary = finalModels[0];
    }

    const next: Query = {
      ...prev,
      ...patch,
      models: finalModels,
      primaryModel: nextPrimary,
    };

    const queryDimChanged = Boolean(patch.point || patch.dateISO || patch.mode);
    const modelsChanged =
      patch.models !== undefined || finalModels.length !== prev.models.length ||
      finalModels.some((m, i) => prev.models[i] !== m);

    if (queryDimChanged || modelsChanged) {
      clearHeightDebounce();
    }

    set((s) => ({
      query: next,
      ozoneDu: queryDimChanged ? null : s.ozoneDu,
      ozoneLagHours: queryDimChanged ? null : s.ozoneLagHours,
      ensemble: queryDimChanged ? null : s.ensemble,
    }));

    if (queryDimChanged || modelsChanged) {
      void get().load();
    } else if (patch.primaryModel !== undefined || patch.observerHeightM !== undefined) {
      get().recompute();
    }
  },

  setPoint: (p, label) => {
    clearHeightDebounce();
    set((s) => ({
      query: { ...s.query, point: p, label },
      ozoneDu: null,
      ozoneLagHours: null,
      ensemble: null,
    }));
    void get().load();
  },

  setObserverHeight: (m) => {
    const h = Math.round(m);
    set((s) => ({ query: { ...s.query, observerHeightM: h } }));
    clearHeightDebounce();
    heightDebounceTimer = setTimeout(() => {
      heightDebounceTimer = null;
      get().recompute();
    }, 180) as unknown as number;
  },

  /**
   * 滑块钳制必须用**当前界面展示的那条时间轴**。
   *
   * 上一版取 `s.prediction?.mode ?? s.query.mode`：切模式后 `load()` 是异步的，
   * 在数据回来之前 `prediction` 仍是旧模式，于是滑块被按**旧窗口**钳制 ——
   * 用户刚切到朝霞、拖到 −40，会被拉回 −20；切回晚霞拖到 +40 会被压到 +20。
   *
   * 判据：只有当 `prediction` 确实对应现在的 `query.mode` 时才用它
   * （即"屏幕上画的就是这条轴"），否则按 `query.mode` 算目标窗口。
   */
  setScrub: (min) => set((s) => {
    const shownMode = s.prediction && s.prediction.mode === s.query.mode ? s.prediction.mode : s.query.mode;
    const { startMin, endMin } = timelineBounds(shownMode);
    return { scrubMin: Math.max(startMin, Math.min(endMin, Math.round(min))) };
  }),
  setFocusLevel: (k) => set({ focusLevel: k }),
  resetObserverHeight: () => {
    clearHeightDebounce();
    set((s) => ({ query: { ...s.query, observerHeightM: 0 } }));
    get().recompute();
  },

  toggleModel: (m) => {
    const cur = get().query.models;
    if (cur.includes(m)) {
      if (cur.length === 1) return;
      const next = cur.filter((x) => x !== m);
      if (get().query.primaryModel === m) {
        set((s) => ({ query: { ...s.query, models: next, primaryModel: next[0] } }));
      } else {
        set((s) => ({ query: { ...s.query, models: next } }));
      }
    } else {
      set((s) => ({ query: { ...s.query, models: [...cur, m] } }));
    }

    const state = get();
    const bundle = state.bundle;
    const nextModels = state.query.models;
    const eventMs = state.resolved?.eventMs;
    const matchesLoaded =
      state.status !== 'loading' &&
      (state.loadedQueryKey === null ||
        state.bundle !== loadedBundleRef ||
        state.loadedQueryKey === queryKeyOf(state.query));
    const allLoaded =
      matchesLoaded &&
      bundle != null && eventMs != null &&
      nextModels.every((id) => {
        const ds = bundle.models[id];
        return !!ds && ds.rings.some((ring) =>
          ring.samples.some((sample) => Math.abs(sample.timeMs - eventMs) <= 90 * 60000),
        );
      });
    if (allLoaded) {
      get().recompute();
      return;
    }
    void get().load();
  },

  load: async (opts) => {
    clearHeightDebounce();
    const { query } = get();
    const targetQueryKey = queryKeyOf(query);
    const force = opts?.force === true;

    loadSeq++;
    const mySeq = loadSeq;
    inflightAbort?.abort();
    const ac = new AbortController();
    inflightAbort = ac;

    // ── 额度冷却：允许命中本地缓存城市，无缓存时明确报错，绝不伪装新城市已就绪 ──
    const cooldownUntil = get().quotaResetAtMs;
    if (cooldownUntil > 0 && Date.now() < cooldownUntil) {
      const mins = Math.max(1, Math.ceil((cooldownUntil - Date.now()) / 60000));
      try {
        const cachedRes = await loadForecastBundle({
          point: query.point,
          dateISO: query.dateISO,
          mode: query.mode,
          models: query.models,
          cacheOnly: true,
          signal: ac.signal,
        });
        if (mySeq !== loadSeq) return;
        const resolved =
          cachedRes.resolved ??
          resolveEvent(query.point, query.dateISO, query.mode, cachedRes.tzOffsetSeconds);
        loadedBundleRef = cachedRes.bundle;
        set({
          bundle: cachedRes.bundle,
          tzOffsetSeconds: cachedRes.tzOffsetSeconds,
          tzName: cachedRes.tzName,
          resolved,
          loadedQueryKey: targetQueryKey,
          staleLocationLabel: null,
          status: 'ready',
          error: null,
          lastLoadedAt: Date.now(),
          fromCache: true,
          stale: cachedRes.stale === true,
          staleAgeMs: cachedRes.staleAgeMs ?? 0,
          staleReason: cachedRes.staleReason ?? `Open-Meteo 额度冷却中（预计 ${mins} 分钟后恢复）`,
          ensemble: null,
        });
        get().recompute();
        return;
      } catch (e) {
        if (mySeq !== loadSeq || (e as Error)?.name === 'AbortError') return;
        set((s) => ({
          status: 'error',
          error: `当前城市无本地缓存，Open-Meteo 额度预计 ${mins} 分钟后恢复，暂不重复请求。`,
          staleLocationLabel: s.prediction
            ? (s.staleLocationLabel ?? s.prediction.locationLabel ?? null)
            : null,
          bundle: s.bundle,
          prediction: s.prediction,
        }));
        return;
      }
    }

    set({ status: 'loading', error: null });
    try {
      const res = await loadForecastBundle({
        point: query.point,
        dateISO: query.dateISO,
        mode: query.mode,
        models: query.models,
        force,
        signal: ac.signal,
      });
      if (mySeq !== loadSeq) return;
      const resolved =
        res.resolved ?? resolveEvent(query.point, query.dateISO, query.mode, res.tzOffsetSeconds);
      const isNewQuery = get().loadedQueryKey !== targetQueryKey;
      loadedBundleRef = res.bundle;
      set((s) => ({
        bundle: res.bundle,
        tzOffsetSeconds: res.tzOffsetSeconds,
        tzName: res.tzName,
        resolved,
        loadedQueryKey: targetQueryKey,
        staleLocationLabel: null,
        status: 'ready',
        lastLoadedAt: Date.now(),
        fromCache: res.bundle.cached,
        stale: res.stale === true,
        staleAgeMs: res.staleAgeMs ?? 0,
        staleReason: res.staleReason ?? null,
        quotaResetAtMs: 0,
        ozoneDu: isNewQuery || force ? null : s.ozoneDu,
        ozoneLagHours: isNewQuery || force ? null : s.ozoneLagHours,
        ensemble: isNewQuery || force ? null : s.ensemble,
      }));
      get().recompute();

      // ── 臭氧总柱量（仅在 load() 成功后携带 ac.signal 触发一次）──
      if (resolved.exists && (force || get().ozoneDu == null)) {
        void fetchOzoneColumn(query.point, resolved.eventMs, ac.signal, force)
          .then((o3) => {
            if (mySeq !== loadSeq || !o3) return;
            set({ ozoneDu: o3.totalColumnDu, ozoneLagHours: o3.lagHours });
            get().recompute();
          })
          .catch(() => {
            /* 臭氧失败静默：退回标准 300 DU */
          });
      }

      // ── 集合概率（仅在 load() 成功后携带 ac.signal 触发一次）──
      if (resolved.exists) {
        void fetchEnsembleProbability(
          {
            point: query.point,
            eventMs: resolved.eventMs,
            mode: query.mode,
            tzOffsetSeconds: res.tzOffsetSeconds,
            azimuthDeg: resolved.azimuthDeg,
            altitudeAt: (t: number) => sunPosition(t, query.point.lat, query.point.lon).altitude,
            force,
          },
          ac.signal,
        )
          .then((ens) => {
            if (mySeq !== loadSeq || !ens) return;
            set((s) => {
              if (s.loadedQueryKey !== targetQueryKey) return s;
              return {
                ensemble: ens,
                prediction: s.prediction ? withEnsemble(s.prediction, ens) : s.prediction,
              };
            });
          })
          .catch(() => {
            /* 集合失败静默：主预测仍然有效 */
          });
      }
    } catch (e) {
      if (mySeq !== loadSeq || (e as Error).name === 'AbortError') return;
      const resetAtMs = e instanceof QuotaExhaustedError ? e.resetAtMs : 0;
      set((s) => ({
        status: 'error',
        error: (e as Error).message,
        quotaResetAtMs: resetAtMs,
        staleLocationLabel: s.prediction
          ? (s.staleLocationLabel ?? s.prediction.locationLabel ?? null)
          : null,
        bundle: s.bundle,
        prediction: s.prediction,
      }));
    }
  },

  recompute: () => {
    const {
      bundle,
      query,
      resolved,
      tzOffsetSeconds,
      tzName,
      status,
      loadedQueryKey,
      ensemble,
      ozoneDu,
    } = get();
    if (!bundle || !resolved) return;
    // 防止跨城市/日期加载中或加载失败后用旧 bundle 混合新 query 串台计算
    if (status === 'loading') return;
    if (loadedQueryKey !== null && bundle === loadedBundleRef && loadedQueryKey !== queryKeyOf(query)) return;

    try {
      const pred = predictSunset({
        point: query.point,
        mode: query.mode,
        observerHeightM: query.observerHeightM,
        bundle,
        primaryModel: query.primaryModel,
        timezoneOffsetSeconds: tzOffsetSeconds,
        timezone: tzName,
        locationLabel: query.label,
        eventMs: resolved.eventMs,
        daily: {
          sunriseMs: query.mode === 'sunrise' ? resolved.eventMs : null,
          sunsetMs: query.mode === 'sunset' ? resolved.eventMs : null,
        },
        eventExists: resolved.exists,
        ozoneColumnDu: ozoneDu ?? undefined,
        compareModels: query.models,
      });
      set({ prediction: withEnsemble(pred, ensemble) });
    } catch (e) {
      set({ error: (e as Error).message });
    }
  },
}));

export { LEVEL_BY_KEY };
