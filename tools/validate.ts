/**
 * 验证脚手架：用实测标签评估预报质量
 * ===========================================================================
 * 这个文件存在的理由，是让「准不准」成为一个**可以测量**的量，而不是感觉。
 *
 * 背景（两套独立验证都指向同一结论）：
 *   · SunsetBot 自公布混淆矩阵：不烧类 93.7% 正确，其余五档只有 5–48%
 *   · Skyglow 严格 train/test：AUC 0.797，但 Brier 0.167（不与其他标签集直接比较）
 *   即：领域内所有系统的技能都集中在「不烧」这一侧，
 *   而"能否改进"必须先有一把尺子。
 *
 * 用法：
 *   npx tsx tools/validate.ts labels.csv
 *
 * labels.csv 格式（UTF-8，含表头，缺列用空值）：
 *   date,lat,lon,mode,label
 *   2026-06-24,31.2304,121.4737,sunset,major
 *   2026-06-25,31.2304,121.4737,sunset,none
 *
 * `label` 取 SunriseBot 六档（none/faint/minor/moderate-to-major/major/epic 的
 * 任意同义写法，见 GRADE_ALIASES），或直接填 0–1 的观察强度。
 *
 * 输出：
 *   · 二分类头（P(burn)）的 Brier / Brier skill vs 基础率 / AUC / TSS / 可靠度表
 *   · 有序头（grade|burn）的 Spearman ρ / 相邻档准确率 / 混淆矩阵
 *   · 全部指标同时给出「按日期分组」的交叉验证结果（汇总留出混淆矩阵计算 pooledOutTss）
 *
 * **本文件不修改任何引擎代码**，只是消费引擎输出。
 */

import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { predictSunset } from '../src/engine/SunsetPhysicsEngine';
import { loadForecastBundle, resolveEvent } from '../src/data/openMeteo';
import { fetchOzoneColumn } from '../src/data/ozone';
import {
  ENSEMBLE_HISTORY_DAYS,
  ENSEMBLE_QUOTA_COST,
  fetchEnsembleProbability,
} from '../src/data/ensemble';
import { sunEvent, sunPosition } from '../src/engine/astro';
import { GRADES } from '../src/engine/constants';
import type { GradeKey } from '../src/engine/constants';
import type { ModelId, SunMode } from '../src/engine/types';

// ── 标签归一化 ──────────────────────────────────────────────────────────

const GRADE_ALIASES: Record<string, GradeKey> = {
  none: 'none', '不烧': 'none', '无烧': 'none', '0': 'none',
  faint: 'faint', '微烧': 'faint', '微微烧': 'faint', '1': 'faint',
  minor: 'minor', '小烧': 'minor', '2': 'minor',
  moderate: 'moderate', '中烧': 'moderate', '小到中烧': 'moderate', '3': 'moderate',
  moderateplus: 'moderatePlus',
  'moderate-to-major': 'majorLow',
  majorlow: 'majorLow',
  majordlow: 'majorLow', // 兼容历史误拼写
  '中到大烧': 'majorLow',
  major: 'major', '大烧': 'major', '4': 'major',
  extreme: 'extreme', '特大烧': 'extreme', '5': 'extreme',
  premium: 'premium',
  epic: 'epic', '世纪大烧': 'epic', '6': 'epic',
};

/** 六个非平凡档位在有序尺度上的位置（0 = 不烧） */
const GRADE_INDEX: Record<GradeKey, number> = {
  none: 0, faint: 1, minor: 2, moderate: 3,
  moderatePlus: 3, majorLow: 4, major: 4,
  extreme: 5, premium: 5, epic: 6,
};

/** 二分类的真实标签：是否达到「小烧」及以上（SunsetBot 口径的"会烧"） */
const BURN_THRESHOLD_INDEX = 2;

/** 单次 `loadForecastBundle` 消耗（Open-Meteo 免费额度 5,000 单位/小时） */
export const FORECAST_QUOTA_COST = 106.5;
/** 同时请求确定性预报与 ECMWF 集合预报时的总消耗（106.5 + 91.8 = 198.3） */
export const TOTAL_QUOTA_WITH_ENSEMBLE = FORECAST_QUOTA_COST + ENSEMBLE_QUOTA_COST;
/** 小时预算留 ~15% 安全余量，防止在边界处触发 429 */
const HOURLY_QUOTA_BUDGET = 4_260;

export interface LabelRow {
  date: string;
  lat: number;
  lon: number;
  mode: SunMode;
  label: string;
}

export interface Prediction {
  date: string;
  /** 二分类头：P(会烧) */
  burnProbability: number;
  /** 有序头：条件强度 */
  gradeIfBurn: number;
  /** 主输出，仅用于全天诊断；条件强度评估使用 gradeIfBurn */
  vividness: number;
  /** ECMWF 集合频率；无集合数据时不进入集合指标 */
  ensembleProbability: number | null;
  /** 模型选择的主源 */
  model: ModelId;
}

export interface DateGroupedCVFold {
  fold: number;
  date: string;
  trainN: number;
  testN: number;
  threshold: number;
  tssTrain: number;
  tssTest: number;
  /** 本折留出混淆矩阵计数（用于跨折汇总计算 pooledOutTss） */
  tp: number;
  fp: number;
  tn: number;
  fn: number;
  /** 本折测试集是否同时包含正负类（单类折上逐折 tssTest 数学退化） */
  hasBothClasses: boolean;
  /** 汇总所有留出折后的整体 TSS = pooledTPR − pooledFPR */
  pooledOutTss: number;
}

export type DateGroupedCVResult = DateGroupedCVFold[] & {
  pooledOutTss: number;
  pooledConfusion: { tp: number; fp: number; tn: number; fn: number };
};

// ── 辅助函数 ────────────────────────────────────────────────────────────

/** 校验等长并过滤非有限数值（NaN / ±Infinity） */
function finitePairs(a: number[], b: number[]): Array<[number, number]> | null {
  if (a.length !== b.length) return null;
  const pairs: Array<[number, number]> = [];
  for (let i = 0; i < a.length; i++) {
    if (Number.isFinite(a[i]) && Number.isFinite(b[i])) {
      pairs.push([a[i], b[i]]);
    }
  }
  return pairs;
}

/** 按实际消耗配额计算节流间隔（ms），确保每小时总消耗不超过预算 */
export function quotaThrottleMs(consumedUnits: number): number {
  if (!Number.isFinite(consumedUnits) || consumedUnits <= 0) return 0;
  return Math.ceil((consumedUnits / HOURLY_QUOTA_BUDGET) * 3_600_000);
}

/** 集合预报历史窗口仅约 3 天；超期样本跳过集合请求避免白烧 91.8 单位并撞 429 */
export function isEnsembleEligible(eventMs: number, nowMs = Date.now()): boolean {
  if (!Number.isFinite(eventMs) || !Number.isFinite(nowMs)) return false;
  return nowMs - eventMs <= ENSEMBLE_HISTORY_DAYS * 86_400_000;
}

/**
 * 使用 Open-Meteo 返回的真实 `tzOffsetSeconds` 解析事件时刻，
 * 避免在政区时区与经度太阳时偏差 >1.5h 地区（如乌鲁木齐、西班牙、萨摩亚）发生 ±1 天错位。
 */
export function resolveEventWithTimezone(
  point: { lat: number; lon: number },
  dateISO: string,
  mode: SunMode,
  tzOffsetSeconds?: number,
): ReturnType<typeof resolveEvent> {
  if (tzOffsetSeconds === undefined || !Number.isFinite(tzOffsetSeconds)) {
    return resolveEvent(point, dateISO, mode);
  }
  const [y, mo, d] = dateISO.split('-').map(Number);
  const localMidnightUtc = Date.UTC(y, mo - 1, d, 0, 0) - tzOffsetSeconds * 1000;
  const searchFrom = localMidnightUtc - 2 * 3600 * 1000;
  const searchEnd = searchFrom + 38 * 3600 * 1000;
  const candidates: number[] = [];
  let t = searchFrom;
  while (t < searchEnd && candidates.length < 3) {
    const ev = sunEvent(t, point.lat, point.lon, mode);
    if (ev === null) break;
    candidates.push(ev);
    t = ev + 3 * 3600 * 1000;
  }

  const localDateOf = (ms: number): string =>
    new Date(ms + tzOffsetSeconds * 1000).toISOString().slice(0, 10);

  const onDay = candidates.find((ms) => localDateOf(ms) === dateISO);
  const localNoonUtc = localMidnightUtc + 12 * 3600 * 1000;
  const exists = onDay !== undefined;
  const eventMs =
    onDay ??
    (candidates.length
      ? candidates.reduce((best, ms) =>
          Math.abs(ms - localNoonUtc) < Math.abs(best - localNoonUtc) ? ms : best,
        )
      : localMidnightUtc + (mode === 'sunrise' ? 6 : 18) * 3600 * 1000);

  const sun = sunPosition(eventMs, point.lat, point.lon);
  return { eventMs, azimuthDeg: sun.azimuth, mode, localDayStartUtcMs: localMidnightUtc, exists };
}

// ── 指标 ────────────────────────────────────────────────────────────────

/** Brier score：`mean((p − o)²)`。必须与基础率 Brier `p̄(1−p̄)` 一起看，否则无意义。 */
export function brier(preds: number[], obs: number[]): number {
  const pairs = finitePairs(preds, obs);
  if (!pairs || !pairs.length) return Number.NaN;
  let s = 0;
  for (const [p, o] of pairs) s += (p - o) ** 2;
  return s / pairs.length;
}

/** Brier skill score：`1 − BS/BS_ref`。>0 才算赢过气候态。 */
export function brierSkill(preds: number[], obs: number[]): number {
  const pairs = finitePairs(preds, obs);
  if (!pairs || !pairs.length) return Number.NaN;
  let bsSum = 0;
  let obsSum = 0;
  for (const [p, o] of pairs) {
    bsSum += (p - o) ** 2;
    obsSum += o;
  }
  const bs = bsSum / pairs.length;
  const base = obsSum / pairs.length;
  const bsRef = base * (1 - base);
  return bsRef > 0 ? 1 - bs / bsRef : Number.NaN;
}

/** AUC（阈值无关的排序能力）。用秩和公式，避免逐阈值积分。 */
export function auc(scores: number[], labels: number[]): number {
  const pairs = finitePairs(scores, labels);
  if (!pairs || !pairs.length) return Number.NaN;
  let nPos = 0;
  let nNeg = 0;
  for (const [, l] of pairs) {
    if (l) nPos++;
    else nNeg++;
  }
  if (!nPos || !nNeg) return Number.NaN;
  // 秩（含并列取平均）；已完成有限值过滤，避免 NaN 破坏 sort 传递性
  const all = pairs
    .map(([s, l]) => ({ s, l: l ? 1 : 0 }))
    .sort((a, b) => a.s - b.s);
  const ranks = new Array<number>(all.length);
  for (let i = 0; i < all.length; ) {
    let j = i;
    while (j + 1 < all.length && all[j + 1].s === all[i].s) j++;
    const r = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) ranks[k] = r;
    i = j + 1;
  }
  let sumPosRanks = 0;
  for (let i = 0; i < all.length; i++) {
    if (all[i].l) sumPosRanks += ranks[i];
  }
  return (sumPosRanks - (nPos * (nPos + 1)) / 2) / (nPos * nNeg);
}

/** TSS = TPR − FPR，在给定阈值下。 */
export function tss(preds: number[], obs: number[], threshold = 0.5): number {
  const pairs = finitePairs(preds, obs);
  if (!pairs || !pairs.length) return Number.NaN;
  let tp = 0, fp = 0, tn = 0, fn = 0;
  for (const [pred, o] of pairs) {
    const p = pred >= threshold;
    if (p && o) tp++;
    else if (p && !o) fp++;
    else if (!p && !o) tn++;
    else fn++;
  }
  const tpr = tp / Math.max(tp + fn, 1);
  const fpr = fp / Math.max(fp + tn, 1);
  return tpr - fpr;
}

/** 扫描 TSS 最优阈值 —— 报告最优阈值比只报 0.5 有用得多（Skyglow 的做法）。 */
export function bestTss(preds: number[], obs: number[]): { threshold: number; tss: number } {
  const pairs = finitePairs(preds, obs);
  if (!pairs || !pairs.length) return { threshold: 0.5, tss: Number.NaN };
  const ps = pairs.map(([p]) => p);
  const os = pairs.map(([, o]) => o);
  let best = { threshold: 0.5, tss: -Infinity };
  for (let step = 5; step <= 95; step++) {
    const t = step / 100;
    const v = tss(ps, os, t);
    if (v > best.tss) best = { threshold: t, tss: v };
  }
  return best;
}

/** Spearman 秩相关（有序标签的正确度量 —— 6 档标签上不该用 Pearson）。 */
export function spearman(a: number[], b: number[]): number {
  const pairs = finitePairs(a, b);
  if (!pairs || pairs.length < 2) return Number.NaN;
  const rank = (xs: number[]): number[] => {
    const idx = xs.map((v, i) => ({ v, i })).sort((p, q) => p.v - q.v);
    const out = new Array<number>(xs.length);
    for (let i = 0; i < idx.length; ) {
      let j = i;
      while (j + 1 < idx.length && idx[j + 1].v === idx[i].v) j++;
      const r = (i + j) / 2 + 1;
      for (let k = i; k <= j; k++) out[idx[k].i] = r;
      i = j + 1;
    }
    return out;
  };
  const ra = rank(pairs.map(([x]) => x));
  const rb = rank(pairs.map(([, y]) => y));
  const n = pairs.length;
  const ma = ra.reduce((x, y) => x + y, 0) / n;
  const mb = rb.reduce((x, y) => x + y, 0) / n;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < n; i++) {
    num += (ra[i] - ma) * (rb[i] - mb);
    da += (ra[i] - ma) ** 2;
    db += (rb[i] - mb) ** 2;
  }
  // 常量向量（方差为 0）秩相关无定义，返回 NaN 而非 0
  if (da === 0 || db === 0) return Number.NaN;
  return num / Math.sqrt(da * db);
}

/** 相邻档准确率 —— 6 档有序问题的正确度量（差一档 ≠ 差四档）。 */
export function adjacentAccuracy(predIdx: number[], obsIdx: number[], tolerance = 1): number {
  const pairs = finitePairs(predIdx, obsIdx);
  if (!pairs || !pairs.length) return Number.NaN;
  let ok = 0;
  for (const [p, o] of pairs) {
    if (Math.abs(p - o) <= tolerance) ok++;
  }
  return ok / pairs.length;
}

/** 可靠度表（可靠性图的数据源）：按预测概率分箱，看实际发生率。 */
export function reliabilityTable(
  preds: number[],
  obs: number[],
  bins = 10,
): Array<{ bin: string; n: number; predicted: number; observed: number }> {
  const pairs = finitePairs(preds, obs);
  if (!pairs || !pairs.length) return [];
  const rows: Array<{ bin: string; n: number; predicted: number; observed: number }> = [];
  for (let b = 0; b < bins; b++) {
    const lo = b / bins;
    const hi = (b + 1) / bins;
    const bucket = pairs.filter(([p]) => p >= lo && (p < hi || (b === bins - 1 && p <= 1)));
    if (!bucket.length) continue;
    const predicted = bucket.reduce((a, [p]) => a + p, 0) / bucket.length;
    const observed = bucket.reduce((a, [, o]) => a + o, 0) / bucket.length;
    rows.push({ bin: `${(lo * 100).toFixed(0)}–${(hi * 100).toFixed(0)}%`, n: bucket.length, predicted, observed });
  }
  return rows;
}

/** 混淆矩阵（行 = 实际，列 = 预测），并给出两种归一化。 */
export function confusionMatrix(
  predIdx: number[],
  obsIdx: number[],
  n = 7,
): { raw: number[][]; colNorm: number[][]; rowNorm: number[][] } {
  const raw = Array.from({ length: n }, () => new Array(n).fill(0));
  for (let i = 0; i < predIdx.length; i++) {
    const r = obsIdx[i];
    const c = predIdx[i];
    // 越界必须显式跳过而不是静默写入。JS 数组对 `raw[3][9]++` 不会报错，
    // 会把该行悄悄变成稀疏数组，后续 colNorm 的 reduce 求和就错了。
    if (!Number.isInteger(r) || !Number.isInteger(c)) continue;
    if (r < 0 || r >= n || c < 0 || c >= n) continue;
    raw[r][c]++;
  }
  const colNorm = raw.map((row) => {
    return row.map((v, j) => {
      const colSum = raw.reduce((a, r) => a + r[j], 0);
      return colSum ? v / colSum : 0;
    });
  });
  const rowNorm = raw.map((row) => {
    const s = row.reduce((a, b) => a + b, 0);
    return row.map((v) => (s ? v / s : 0));
  });
  return { raw, colNorm, rowNorm };
}

/** 终端对齐：CJK 字符占两个显示列，String.padStart 会把它们当 1 列 */
function displayWidth(s: string): number {
  let w = 0;
  for (const ch of s) w += (ch.codePointAt(0) ?? 0) > 0xff ? 2 : 1;
  return w;
}
function padStartDisplay(s: string, n: number): string {
  const d = n - displayWidth(s);
  return d > 0 ? ' '.repeat(d) + s : s;
}
function padEndDisplay(s: string, n: number): string {
  const d = n - displayWidth(s);
  return d > 0 ? s + ' '.repeat(d) : s;
}

/**
 * 按**日期**分组的 rolling-origin 交叉验证。
 *
 * 在全样本上选 TSS 最优阈值、再在全样本上报这个 TSS，是教科书式的
 * 过拟合 —— Skyglow 的教训正是"训练集 AUC 0.85、留出集 0.797"。
 *
 * 分组必须按日期：同一地点相邻日期的云场强相关，随机打散会把
 * "几乎同一天"同时放进训练折和测试折，留出误差虚低。
 *
 * 留出技能必须**汇总所有留出折的二值预测 `(pred >= foldThreshold, obs)`** 后
 * 在汇总混淆矩阵上统一计算 `pooledOutTss = pooledTPR − pooledFPR`，
 * 避免单日折（`testN = 1` 或单类折）上逐折求 `tssTest` 再加权平均导致
 * 数学上界被锁死在正类基础率 `p̄` 的退化问题。
 *
 * @returns 每折一行（附带 `pooledOutTss` 与汇总 `pooledConfusion`）；
 *          不同日期数 < 3 或数组长度不一致时返回 null。
 */
export function dateGroupedCV(
  dates: string[],
  preds: number[],
  obs: number[],
  k = 5,
): DateGroupedCVResult | null {
  if (dates.length !== preds.length || preds.length !== obs.length) return null;
  const validDates: string[] = [];
  const validPreds: number[] = [];
  const validObs: number[] = [];
  for (let i = 0; i < dates.length; i++) {
    if (Number.isFinite(preds[i]) && Number.isFinite(obs[i])) {
      validDates.push(dates[i]);
      validPreds.push(preds[i]);
      validObs.push(obs[i]);
    }
  }
  const uniq = [...new Set(validDates)].sort();
  if (uniq.length < 3) return null;
  const rows: DateGroupedCVFold[] = [];
  const firstTest = Math.max(1, uniq.length - Math.max(1, k));
  let pooledTp = 0;
  let pooledFp = 0;
  let pooledTn = 0;
  let pooledFn = 0;

  for (let testIndex = firstTest; testIndex < uniq.length; testIndex++) {
    const testDate = uniq[testIndex];
    const trP: number[] = [], trO: number[] = [], teP: number[] = [], teO: number[] = [];
    for (let i = 0; i < validPreds.length; i++) {
      if (validDates[i] === testDate) { teP.push(validPreds[i]); teO.push(validObs[i]); }
      else if (validDates[i] < testDate) { trP.push(validPreds[i]); trO.push(validObs[i]); }
    }
    if (!teP.length || !trP.length) continue;
    const rawBt = bestTss(trP, trO);
    const threshold = Number.isFinite(rawBt.tss) ? rawBt.threshold : 0.5;
    const tssTrain = Number.isFinite(rawBt.tss) ? rawBt.tss : Number.NaN;

    let tp = 0, fp = 0, tn = 0, fn = 0;
    for (let i = 0; i < teP.length; i++) {
      const p = teP[i] >= threshold;
      if (p && teO[i]) tp++;
      else if (p && !teO[i]) fp++;
      else if (!p && !teO[i]) tn++;
      else fn++;
    }
    pooledTp += tp;
    pooledFp += fp;
    pooledTn += tn;
    pooledFn += fn;
    const hasBothClasses = tp + fn > 0 && fp + tn > 0;
    rows.push({
      fold: testIndex,
      date: testDate,
      trainN: trP.length,
      testN: teP.length,
      threshold,
      tssTrain,
      tssTest: tss(teP, teO, threshold),
      tp,
      fp,
      tn,
      fn,
      hasBothClasses,
      pooledOutTss: Number.NaN,
    });
  }
  if (!rows.length) return null;

  const pooledOutTss =
    pooledTp + pooledFn > 0 && pooledFp + pooledTn > 0
      ? pooledTp / (pooledTp + pooledFn) - pooledFp / (pooledFp + pooledTn)
      : Number.NaN;
  for (const r of rows) r.pooledOutTss = pooledOutTss;

  return Object.assign(rows, {
    pooledOutTss,
    pooledConfusion: { tp: pooledTp, fp: pooledFp, tn: pooledTn, fn: pooledFn },
  });
}

// ── CSV 读取 ────────────────────────────────────────────────────────────

/** 解析单行 RFC 4180 CSV（支持双引号字段与 `""` 转义引号） */
function parseCsvLine(line: string, lineNo: number): string[] {
  const fields: string[] = [];
  let cur = '';
  let inQuotes = false;
  let justClosedQuote = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < line.length && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = false;
          justClosedQuote = true;
        }
      } else {
        cur += ch;
      }
    } else if (justClosedQuote) {
      if (ch === ',') {
        fields.push(cur.trim());
        cur = '';
        justClosedQuote = false;
      } else if (ch === ' ' || ch === '\t') {
        // 允许闭合引号与逗号/行尾之间存在空白
      } else {
        throw new Error(`CSV 第 ${lineNo} 行闭合引号后存在非法字符 "${ch}"`);
      }
    } else if (ch === '"') {
      if (cur.trim().length > 0) {
        throw new Error(`CSV 第 ${lineNo} 行引号位置非法`);
      }
      cur = '';
      inQuotes = true;
    } else if (ch === ',') {
      fields.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (inQuotes) {
    throw new Error(`CSV 第 ${lineNo} 行存在未闭合的双引号`);
  }
  fields.push(cur.trim());
  return fields;
}

/** 严格校验 `YYYY-MM-DD` 格式及真实日历日期（拒绝 `2026-2-3`、`2026-02-30` 等） */
function isValidIsoDate(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() + 1 === mo && dt.getUTCDate() === d;
}

export function parseLabels(csv: string): LabelRow[] {
  const normalizedCsv = csv.replace(/^\uFEFF/, '');
  const rawLines = normalizedCsv.split(/\r?\n/);
  const entries: Array<{ text: string; lineNo: number }> = [];
  for (let idx = 0; idx < rawLines.length; idx++) {
    const trimmed = rawLines[idx].trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    entries.push({ text: rawLines[idx], lineNo: idx + 1 });
  }
  if (!entries.length) return [];

  const header = parseCsvLine(entries[0].text, entries[0].lineNo).map((h) => h.toLowerCase());
  const iDate = header.indexOf('date');
  const iLat = header.indexOf('lat');
  const iLon = header.indexOf('lon');
  const iMode = header.indexOf('mode');
  const iLabel = header.indexOf('label');
  if (iDate < 0 || iLat < 0 || iLon < 0 || iLabel < 0) {
    throw new Error('CSV 必须包含 date,lat,lon,label 四列（mode 可选，默认 sunset）');
  }

  const rows: LabelRow[] = [];
  for (const { text, lineNo } of entries.slice(1)) {
    const c = parseCsvLine(text, lineNo);
    const date = c[iDate] ?? '';
    if (!isValidIsoDate(date)) {
      throw new Error(`CSV 第 ${lineNo} 行日期格式非法 "${date}"（必须为有效 YYYY-MM-DD）`);
    }
    const rawLat = c[iLat] ?? '';
    const rawLon = c[iLon] ?? '';
    const lat = rawLat === '' ? Number.NaN : Number(rawLat);
    const lon = rawLon === '' ? Number.NaN : Number(rawLon);
    if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
      throw new Error(`CSV 第 ${lineNo} 行纬度非法 "${rawLat}"（必须在 [-90, 90] 内）`);
    }
    if (!Number.isFinite(lon) || lon < -180 || lon > 180) {
      throw new Error(`CSV 第 ${lineNo} 行经度非法 "${rawLon}"（必须在 [-180, 180] 内）`);
    }
    const rawMode = iMode >= 0 ? (c[iMode] ?? '') : '';
    let mode: SunMode;
    if (rawMode === '') {
      mode = 'sunset';
    } else {
      const lowerMode = rawMode.toLowerCase();
      if (lowerMode !== 'sunrise' && lowerMode !== 'sunset') {
        throw new Error(`CSV 第 ${lineNo} 行 mode 非法 "${rawMode}"（仅允许 sunrise 或 sunset）`);
      }
      mode = lowerMode;
    }
    rows.push({
      date,
      lat,
      lon,
      mode,
      label: c[iLabel] ?? '',
    });
  }
  return rows;
}

/** 把离散别名或 0–1 连续标签统一为有序尺度，同时保留连续值供 Spearman 使用。 */
export function normalizeObservedLabel(label: string): { index: number; ordinal: number } | null {
  const text = label.trim();
  if (!text) return null;
  const gradeKey = GRADE_ALIASES[text.toLowerCase()] ?? GRADE_ALIASES[text];
  if (gradeKey) {
    const index = GRADE_INDEX[gradeKey];
    return { index, ordinal: index };
  }
  const numeric = Number(text);
  if (!Number.isFinite(numeric) || numeric < 0 || numeric > 1) return null;
  const ordinal = numeric * 6;
  return { index: Math.min(6, Math.max(0, Math.round(ordinal))), ordinal };
}

// ── 主流程 ──────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const arg = process.argv[2];
  if (!arg) {
    console.error('用法: npx tsx tools/validate.ts labels.csv');
    console.error('CSV 列: date,lat,lon,mode,label');
    process.exit(1);
  }
  const file = resolve(arg);
  if (!existsSync(file)) {
    console.error(`找不到标签文件: ${file}`);
    process.exit(1);
  }

  const rows = parseLabels(readFileSync(file, 'utf8'));
  if (!rows.length) {
    console.error('标签文件为空');
    process.exit(1);
  }
  console.log(`载入 ${rows.length} 条标签，开始逐条预测…`);

  const preds: Prediction[] = [];
  const obsIdx: number[] = [];
  // 秩相关保留连续观测强度；obsIdx 的离散副本只用于分类与混淆矩阵。
  const obsOrdinal: number[] = [];
  const skipped: string[] = [];
  let requestCount = 0;
  let lastConsumedUnits = FORECAST_QUOTA_COST;
  const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

  for (const row of rows) {
    const normalized = normalizeObservedLabel(row.label);
    if (!normalized) {
      skipped.push(`${row.date} 无法识别的标签 "${row.label}"`);
      continue;
    }
    let rowConsumedUnits = FORECAST_QUOTA_COST;
    try {
      // **速率节流**：单次确定性预报约 106.5 单位，若启用集合再加 91.8 单位（共 198.3 单位）。
      // 按上一条实际消耗配额动态计算休眠间隔，确保小时消耗不超过 4,260 / 5,000 免费上限。
      if (requestCount > 0) await sleep(quotaThrottleMs(lastConsumedUnits));
      requestCount++;
      const res = await loadForecastBundle({
        point: { lat: row.lat, lon: row.lon },
        dateISO: row.date,
        mode: row.mode,
        models: ['ecmwf', 'gfs', 'icon'],
      });
      // **真实时区解析**：优先使用 `res.resolved`（若由数据层返回）或基于 `res.tzOffsetSeconds` 重新解析，
      // 不再丢弃 API 返回的真实时区。
      const resResolved = (res as { resolved?: ReturnType<typeof resolveEvent> }).resolved;
      const resolved =
        resResolved ??
        resolveEventWithTimezone(
          { lat: row.lat, lon: row.lon },
          row.date,
          row.mode,
          res.tzOffsetSeconds,
        );
      if (!resolved.exists) {
        skipped.push(`${row.date} 当地无${row.mode === 'sunrise' ? '日出' : '日落'}，跳过兜底时刻`);
        continue;
      }
      const model: ModelId = 'ecmwf';
      // **必须传臭氧**（第四轮 RES-12）：`predictSunset` 不传 `ozoneColumnDu`
      // 时用 300 DU 气候值，而线上 UI 会先用 NASA POWER 的真实柱量。
      // 不传则回测与线上是两套色相模型（Chappuis 带对红光的吸收差 ±30%）。
      const ozone = await fetchOzoneColumn(
        { lat: row.lat, lon: row.lon },
        resolved.eventMs,
      ).catch(() => null);
      const p = predictSunset({
        point: { lat: row.lat, lon: row.lon },
        mode: row.mode,
        observerHeightM: 0,
        bundle: res.bundle,
        primaryModel: model,
        timezoneOffsetSeconds: res.tzOffsetSeconds,
        timezone: res.tzName,
        locationLabel: `${row.lat},${row.lon}`,
        eventMs: resolved.eventMs,
        // **必须按 mode 填对字段**（P2 修复）：上一版无论朝霞晚霞都写
        // `sunriseMs: null`，于是所有朝霞样本在引擎里都是"今日无日出"，
        // 走极昼/极夜兜底分支 —— 样本外校准的朝霞部分完全无效。
        daily:
          row.mode === 'sunrise'
            ? { sunriseMs: resolved.eventMs, sunsetMs: null }
            : { sunriseMs: null, sunsetMs: resolved.eventMs },
        eventExists: resolved.exists,
        compareModels: ['ecmwf', 'gfs', 'icon'],
        // 与线上 UI 同一口径（第四轮 RES-12）
        ozoneColumnDu: ozone?.totalColumnDu,
      });
      if (p.primaryCompleteness === 0) {
        skipped.push(`${row.date} 主模型无有效云量`);
        continue;
      }
      // 历史超过 3 天直接跳过集合预报请求，避免白烧 91.8 单位配额并撞 429
      let ensemble: Awaited<ReturnType<typeof fetchEnsembleProbability>> = null;
      if (isEnsembleEligible(resolved.eventMs)) {
        rowConsumedUnits = TOTAL_QUOTA_WITH_ENSEMBLE;
        ensemble = await fetchEnsembleProbability({
          point: { lat: row.lat, lon: row.lon },
          eventMs: resolved.eventMs,
          mode: row.mode,
          tzOffsetSeconds: res.tzOffsetSeconds,
          azimuthDeg: resolved.azimuthDeg,
          altitudeAt: (timeMs: number) => sunPosition(timeMs, row.lat, row.lon).altitude,
        });
      }
      preds.push({
        date: row.date,
        burnProbability: p.dual.burnProbability,
        gradeIfBurn: p.dual.gradeIfBurn,
        vividness: p.vividness,
        ensembleProbability: ensemble?.probability ?? null,
        model,
      });
      obsIdx.push(normalized.index);
      obsOrdinal.push(normalized.ordinal);
    } catch (e) {
      skipped.push(`${row.date} 预测失败: ${(e as Error).message}`);
    } finally {
      lastConsumedUnits = rowConsumedUnits;
    }
  }

  if (!preds.length) {
    console.error('没有任何成功预测：', skipped.slice(0, 5).join('; '));
    process.exit(1);
  }

  const obsBurn: number[] = obsIdx.map((i) => (i >= BURN_THRESHOLD_INDEX ? 1 : 0));
  const burnP = preds.map((p) => p.burnProbability);
  const conditionalRows = preds.map((p, i) => ({ p, i })).filter(({ i }) => obsBurn[i] === 1);
  const conditionalGrade = conditionalRows.map(({ p }) => p.gradeIfBurn);
  const conditionalObsOrdinal = conditionalRows.map(({ i }) => obsOrdinal[i]);
  const conditionalObsIdx = conditionalRows.map(({ i }) => obsIdx[i]);
  // **必须映射到 0..6 的有序档位（GRADE_INDEX 的值域），而不是 0..9 的
  // GRADES 数组下标**。上一版直接取 `GRADES` 下标（0..9），而真实标签只有
  // 7 档（GRADE_INDEX 把 moderatePlus→3、majorLow→4、premium→5 归并了），
  // `confusionMatrix(predIdx, obsIdx)` 默认 n=7 就会越界写：
  //   predIdx = 7（extreme）→ raw[obs][7] 虽然还在 7×7 外但 JS 数组不报错，
  //   实际是把 7×7 矩阵当成稀疏扩展，导致 colNorm 求和错误、出现 NaN；
  //   且 `adjacentAccuracy` 在 7 档与 10 档之间错位比较，准确率完全失真。
  const predIdx = conditionalGrade.map((v) => {
    for (let i = 0; i < GRADES.length; i++) if (v < GRADES[i].max) return GRADE_INDEX[GRADES[i].key];
    return GRADE_INDEX[GRADES[GRADES.length - 1].key];
  });

  const t = bestTss(burnP, obsBurn);

  console.log('\n═══ 结果 ═══');
  console.log('历史重算未锁定预报起报批次，不能解释为提前预报技能。');
  console.log(`样本数: ${preds.length}    跳过: ${skipped.length}    烧的天数占比(基础率): ${(obsBurn.reduce((a: number, b: number) => a + b, 0) / obsBurn.length * 100).toFixed(1)}%`);

  console.log('\n— 二分类头 P(burn) —');
  const baseRate = obsBurn.reduce((a: number, b: number) => a + b, 0) / obsBurn.length;
  console.log(`  Brier       : ${brier(burnP, obsBurn).toFixed(4)}   (基础率 Brier ${(baseRate * (1 - baseRate)).toFixed(4)})`);
  console.log(`  Brier Skill : ${brierSkill(burnP, obsBurn).toFixed(4)}   (以本批样本发生率为参照)`);
  console.log(`  AUC         : ${auc(burnP, obsBurn).toFixed(4)}`);
  console.log(`  TSS@0.50    : ${tss(burnP, obsBurn, 0.5).toFixed(4)}`);
  console.log(`  TSS 最优    : ${t.tss.toFixed(4)} @ 阈值 ${t.threshold.toFixed(2)}   (in-sample，偏乐观)`);

  // 按日期分组的交叉验证：阈值只在训练折上选，汇总所有留出折的二值预测后
  // 在整体留出混淆矩阵上统一计算 pooledOutTss = TPR − FPR。
  const cv = dateGroupedCV(preds.map((p) => p.date), burnP, obsBurn);
  if (cv) {
    console.log('\n  Rolling-origin 交叉验证（阈值仅由测试日期之前的训练折选出）:');
    console.log('    fold  trainN  testN  阈值    TSS(训练)  TP/FP/TN/FN   TSS(单折)');
    for (const r of cv) {
      const counts = `${r.tp}/${r.fp}/${r.tn}/${r.fn}`.padEnd(11);
      const foldTssText = r.hasBothClasses ? r.tssTest.toFixed(4) : '— (单类折)';
      console.log(
        `    ${String(r.fold).padEnd(5)} ${String(r.trainN).padStart(6)} ${String(r.testN).padStart(6)}  ${r.threshold.toFixed(2)}    ${Number.isFinite(r.tssTrain) ? r.tssTrain.toFixed(4) : '—     '}     ${counts}   ${foldTssText}`,
      );
    }
    const { tp, fp, tn, fn } = cv.pooledConfusion;
    const pooledText = Number.isFinite(cv.pooledOutTss) ? cv.pooledOutTss.toFixed(4) : '— (留出集缺正类或负类)';
    console.log(
      `    留出汇总 TSS (pooled): ${pooledText}   [TP=${tp} FP=${fp} TN=${tn} FN=${fn}]   (相对 in-sample 最优 ${t.tss.toFixed(4)} 的落差，可能包含分布变化)`,
    );
  } else {
    console.log('\n  交叉验证：不同日期 < 3 天，无法分组，以上 TSS 均为 in-sample（偏乐观）。');
  }
  console.log('\n  可靠度表:');
  for (const r of reliabilityTable(burnP, obsBurn)) {
    console.log(`    ${r.bin.padEnd(9)} n=${String(r.n).padStart(4)}  预测 ${(r.predicted * 100).toFixed(1)}%  实际 ${(r.observed * 100).toFixed(1)}%`);
  }

  const ensembleRows = preds.map((p, i) => ({ p, i })).filter(({ p }) => p.ensembleProbability != null);
  console.log('\n— ECMWF 集合概率（与确定性头分开）—');
  console.log(`  集合覆盖率: ${ensembleRows.length}/${preds.length} (${(ensembleRows.length / preds.length * 100).toFixed(1)}%)`);
  if (ensembleRows.length) {
    const ensP = ensembleRows.map(({ p }) => p.ensembleProbability!);
    const ensObs = ensembleRows.map(({ i }) => obsBurn[i]);
    console.log(`  Brier       : ${brier(ensP, ensObs).toFixed(4)}`);
    console.log(`  Brier Skill : ${brierSkill(ensP, ensObs).toFixed(4)}`);
    console.log(`  AUC         : ${auc(ensP, ensObs).toFixed(4)}`);
    for (const r of reliabilityTable(ensP, ensObs)) {
      console.log(`    ${r.bin.padEnd(9)} n=${String(r.n).padStart(4)}  预测 ${(r.predicted * 100).toFixed(1)}%  实际 ${(r.observed * 100).toFixed(1)}%`);
    }
  } else {
    console.log('  无集合样本；不计算指标，也不把缺测当成 0 概率。');
  }

  console.log(`\n— 有序头 grade|burn（仅实际会烧，n=${conditionalRows.length}）—`);
  if (conditionalRows.length) {
    const rho = spearman(conditionalGrade, conditionalObsOrdinal);
    console.log(`  Spearman ρ      : ${Number.isFinite(rho) ? rho.toFixed(4) : '—'}`);
    console.log(`  相邻档准确率(±1) : ${adjacentAccuracy(predIdx, conditionalObsIdx, 1).toFixed(4)}`);
    console.log(`  精确档准确率     : ${adjacentAccuracy(predIdx, conditionalObsIdx, 0).toFixed(4)}`);
    const cm = confusionMatrix(predIdx, conditionalObsIdx);
    console.log('\n  混淆矩阵（行=实际，列=预测，按列归一化）:');
    const names = ['无烧', '微烧', '小烧', '中烧', '中大/大烧', '特大/极品', '世纪大烧'];
    console.log('          ' + names.map((n) => padStartDisplay(n, 10)).join(''));
    cm.colNorm.forEach((row, i) => {
      const total = cm.raw[i].reduce((a, b) => a + b, 0);
      const recallText = total > 0 ? `${((cm.raw[i][i] / total) * 100).toFixed(1)}%` : '—';
      console.log(padEndDisplay(names[i], 10) + row.map((v) => `${(v * 100).toFixed(0)}%`.padStart(10)).join('') + `  n=${total} 召回=${recallText}`);
    });
  } else {
    console.log('  没有实际会烧样本，条件强度指标不适用。');
  }

  if (skipped.length) {
    console.log('\n跳过明细（前 10 条）:');
    for (const s of skipped.slice(0, 10)) console.log('  ' + s);
  }

  console.log('\n提示：报告 Brier 时**必须**同时给出基础率，否则数字没有意义。');
  console.log('      报告准确率时**必须**给出混淆矩阵，否则看不出「技能只集中在不烧类」。');
}

// 仅在被直接执行时跑主流程（被单测 import 时不跑）
const isDirectRun =
  typeof process !== 'undefined' &&
  process.argv[1] &&
  /validate\.(ts|js|mjs)$/.test(process.argv[1]);
if (isDirectRun) {
  void main();
}
