import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';

/** 通用图版卡片：档案纸面 + 衬线标题 + 可选的右上角操作区 */
export function Panel({
  title,
  subtitle,
  right,
  children,
  className = '',
  bodyClass = '',
  delay = 0,
}: {
  title?: string;
  subtitle?: string;
  right?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClass?: string;
  delay?: number;
}) {
  return (
    <section
      className={`atlas-plate animate-fade-up ${className}`}
      style={{ animationDelay: `${delay}ms` }}
    >
      {(title || right) && (
        <header className="flex items-start justify-between gap-3 border-b border-[#1C1B19]/[0.12] px-4 pt-3.5 pb-2.5 sm:px-5 sm:pt-4">
          <div className="min-w-0">
            {title && <h2 className="bento-title">{title}</h2>}
            {subtitle && (
              <p className="mt-1 text-[12px] leading-snug text-[#46433D] break-anywhere">{subtitle}</p>
            )}
          </div>
          {right && <div className="shrink-0">{right}</div>}
        </header>
      )}
      <div className={`px-4 pt-3.5 pb-4 sm:px-5 sm:pt-4 sm:pb-5 ${bodyClass}`}>{children}</div>
    </section>
  );
}

/** 数值 + 单位，强调用 */
export function Metric({
  label,
  value,
  unit,
  hint,
  accent = '#1C1B19',
  size = 'md',
}: {
  label: string;
  value: string;
  unit?: string;
  hint?: string;
  accent?: string;
  size?: 'sm' | 'md' | 'lg';
}) {
  const vs = size === 'lg' ? 'text-2xl sm:text-3xl' : size === 'sm' ? 'text-base' : 'text-xl';
  return (
    <div className="min-w-0">
      <div className="font-mono text-[11px] font-medium uppercase tracking-[0.12em] text-[#69645B]">{label}</div>
      <div className="mt-1 flex items-baseline gap-1">
        <span className={`num ${vs} font-semibold leading-none`} style={{ color: accent }}>
          {value}
        </span>
        {unit && <span className="text-[11.5px] font-medium text-[#69645B]">{unit}</span>}
      </div>
      {hint && <div className="mt-1 text-[11.5px] leading-tight text-[#46433D] break-anywhere">{hint}</div>}
    </div>
  );
}

/** 水平进度条（可带峰值标记，防除零） */
export function Bar({
  value,
  max = 1,
  color = '#B23A1A',
  height = 6,
  track = '#E5DED0',
  markers = [],
  glow = false,
}: {
  value: number;
  max?: number;
  color?: string;
  height?: number;
  track?: string;
  markers?: Array<{ at: number; color: string; label?: string }>;
  glow?: boolean;
}) {
  const ratio = max > 0 && Number.isFinite(value) ? value / max : 0;
  const pct = Math.max(0, Math.min(1, ratio)) * 100;
  return (
    <div className="relative w-full" style={{ height }}>
      <div
        className="absolute inset-0 overflow-hidden rounded-[1px] border border-[#1C1B19]/[0.12]"
        style={{ background: track }}
      >
        <div
          className="h-full rounded-[1px] transition-[width] duration-500 ease-out"
          style={{
            width: `${pct}%`,
            background: color,
            boxShadow: glow ? `0 0 0 1px ${color}44` : undefined,
          }}
        />
      </div>
      {markers.map((m, i) => (
        <div
          key={i}
          className="absolute top-1/2 -translate-y-1/2"
          style={{
            left: `${Math.max(0, Math.min(1, Number.isFinite(m.at) ? m.at : 0)) * 100}%`,
            width: 2,
            height: height + 6,
            background: m.color,
          }}
          title={m.label}
        />
      ))}
    </div>
  );
}

/** 单点状态灯 */
export function Dot({ color, pulse = false }: { color: string; pulse?: boolean }) {
  return (
    <span className="relative inline-flex h-2 w-2 shrink-0">
      {pulse && (
        <span
          className="absolute inline-flex h-full w-full animate-ping rounded-full opacity-55"
          style={{ background: color }}
        />
      )}
      <span className="relative inline-flex h-2 w-2 rounded-full" style={{ background: color }} />
    </span>
  );
}

/** 数字滚动（轻量，避免依赖库）。对 rAF 被节流/中断、reduced-motion 与非有限值做兜底。 */
export function AnimatedNumber({
  value,
  digits = 2,
  className = '',
}: {
  value: number;
  digits?: number;
  className?: string;
}) {
  const valid = Number.isFinite(value);
  const [display, setDisplay] = useState(valid ? value : 0);
  const shownRef = useRef(valid ? value : 0);
  const rafRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout>>();

  useEffect(() => {
    if (!Number.isFinite(value)) return;
    const from = Number.isFinite(shownRef.current) ? shownRef.current : value;
    const to = value;
    const reducedMotion =
      typeof window !== 'undefined' &&
      Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

    if (reducedMotion || Math.abs(to - from) < 1e-9) {
      cancelAnimationFrame(rafRef.current);
      if (timerRef.current) clearTimeout(timerRef.current);
      setDisplay(to);
      shownRef.current = to;
      return;
    }

    const dur = 620;
    const t0 = performance.now();
    cancelAnimationFrame(rafRef.current);
    if (timerRef.current) clearTimeout(timerRef.current);

    const tick = (now: number) => {
      const t = Math.min((now - t0) / dur, 1);
      const e = 1 - Math.pow(1 - t, 3);
      const v = from + (to - from) * e;
      shownRef.current = v;
      setDisplay(v);
      if (t < 1) rafRef.current = requestAnimationFrame(tick);
      else shownRef.current = to;
    };
    rafRef.current = requestAnimationFrame(tick);

    timerRef.current = setTimeout(() => {
      cancelAnimationFrame(rafRef.current);
      shownRef.current = to;
      setDisplay(to);
    }, dur + 260);

    return () => {
      cancelAnimationFrame(rafRef.current);
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [value]);

  if (!valid || !Number.isFinite(display)) {
    return <span className={className}>—</span>;
  }

  return <span className={className}>{display.toFixed(digits)}</span>;
}

/** 分段控制器 */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  size = 'md',
  ariaLabel,
}: {
  value: T;
  options: Array<{ value: T; label: string; hint?: string }>;
  onChange: (v: T) => void;
  size?: 'sm' | 'md';
  ariaLabel?: string;
}) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className="observatory-segmented inline-flex rounded-[2px] border border-[#1C1B19]/25 bg-[#EDE7DC] p-0.5"
    >
      {options.map((o) => {
        const active = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            onClick={() => onChange(o.value)}
            aria-pressed={active}
            title={o.hint}
            className={`relative rounded-[1px] font-medium transition-colors duration-150 ${
              size === 'sm' ? 'px-3 py-1 text-[11.5px]' : 'px-3.5 py-1.5 text-[12.5px]'
            } ${
              active
                ? 'bg-[#1C1B19] text-[#FAF7F1]'
                : 'text-[#46433D] hover:text-[#1C1B19]'
            }`}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/**
 * 带 tooltip 的信息点（原生 button + ARIA tooltip + Escape 关闭 + 移动端防溢出）。
 */
export function InfoTip({
  text,
  align = 'right',
}: {
  text: string;
  align?: 'left' | 'center' | 'right';
}) {
  const tipId = useId();
  const [open, setOpen] = useState(false);
  const [shiftX, setShiftX] = useState(0);
  const shiftXRef = useRef(0);
  const wrapRef = useRef<HTMLSpanElement>(null);
  const tipRef = useRef<HTMLSpanElement>(null);

  const clampTooltip = useCallback(() => {
    const tip = tipRef.current;
    if (!tip || typeof window === 'undefined') return;
    const pad = 16;
    const rect = tip.getBoundingClientRect();
    const baseLeft = rect.left - shiftXRef.current;
    const baseRight = rect.right - shiftXRef.current;
    let delta = 0;
    if (baseLeft < pad) {
      delta = pad - baseLeft;
    } else if (baseRight > window.innerWidth - pad) {
      delta = window.innerWidth - pad - baseRight;
    }
    if (Math.abs(delta - shiftXRef.current) > 0.5) {
      shiftXRef.current = delta;
      setShiftX(delta);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    clampTooltip();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    const onPointerDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onResize = () => clampTooltip();
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('resize', onResize);
    };
  }, [open, clampTooltip]);

  const pos =
    align === 'right'
      ? 'right-0 top-full mt-2'
      : align === 'left'
        ? 'left-0 top-full mt-2'
        : 'left-1/2 top-full mt-2 -translate-x-1/2';

  return (
    <span
      ref={wrapRef}
      className="group/tip relative inline-flex align-middle"
      onMouseEnter={clampTooltip}
      onFocus={clampTooltip}
    >
      <button
        type="button"
        aria-label="指标说明"
        aria-describedby={tipId}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            setOpen(false);
            e.currentTarget.blur();
          }
        }}
        className="relative grid h-5 w-5 cursor-help place-items-center rounded-full border border-[#1C1B19]/35 bg-[#FAF7F1] font-mono text-[11px] font-bold leading-none text-[#46433D] transition-colors before:absolute before:-inset-1.5 before:content-[''] hover:border-[#B23A1A] hover:text-[#B23A1A] focus-visible:border-[#B23A1A] focus-visible:text-[#B23A1A]"
      >
        ?
      </button>
      <span
        ref={tipRef}
        id={tipId}
        role="tooltip"
        style={shiftX !== 0 ? { translate: `${shiftX}px 0` } : undefined}
        className={`pointer-events-none absolute z-50 w-60 max-w-[calc(100vw-32px)] rounded-[2px] border border-[#1C1B19] bg-[#FAF7F1] p-2.5 text-left text-[11.5px] font-normal normal-case tracking-normal leading-relaxed text-[#1C1B19] shadow-[0_8px_24px_rgba(28,27,25,0.14)] transition-opacity duration-150 ${pos} ${
          open
            ? 'opacity-100'
            : 'opacity-0 group-hover/tip:opacity-100 group-focus-within/tip:opacity-100'
        }`}
      >
        {text}
      </span>
    </span>
  );
}

export function Skeleton({ className = '' }: { className?: string }) {
  return <div className={`skeleton-sweep rounded-[2px] bg-[#E5DED0] ${className}`} />;
}
