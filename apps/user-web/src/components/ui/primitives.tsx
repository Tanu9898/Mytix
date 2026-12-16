"use client";

import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import Link from 'next/link';

export const cx = (...parts: Array<string | false | null | undefined>) => parts.filter(Boolean).join(' ');

/* ---------------------------------------------------------------- Reveal */

/** One fade-up per section on first scroll into view. No stagger, no delay. */
export function Reveal({ children, className }: { children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setShown(true);
      return;
    }
    const io = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setShown(true);
          io.disconnect();
        }
      },
      { rootMargin: '0px 0px -10% 0px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  return (
    <div ref={ref} data-shown={shown} className={cx('reveal', className)}>
      {children}
    </div>
  );
}

/* ---------------------------------------------------------------- Button */

const sizes = {
  sm: 'h-9 px-4 text-sm',
  md: 'h-11 px-5 text-sm',
  lg: 'h-12 px-6 text-base',
};

const variants = {
  primary: 'bg-brand-400 text-ink hover:bg-brand-300 shadow-sm shadow-brand-400/30',
  dark: 'bg-ink text-white hover:bg-ink-soft',
  outline: 'bg-white border border-line text-ink hover:border-line-strong hover:bg-surface',
  ghost: 'text-muted hover:text-ink hover:bg-surface',
  // For dark panels
  light: 'bg-white text-ink hover:bg-white/90',
  'outline-light': 'border border-white/40 text-white hover:border-white/70 hover:bg-white/10',
};

export function Spinner({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cx('inline-block h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent', className)}
    />
  );
}

export function Button({
  children,
  href,
  onClick,
  variant = 'primary',
  size = 'md',
  className,
  type = 'button',
  disabled,
  loading,
}: {
  children: ReactNode;
  href?: string;
  onClick?: () => void;
  variant?: keyof typeof variants;
  size?: keyof typeof sizes;
  className?: string;
  type?: 'button' | 'submit';
  disabled?: boolean;
  loading?: boolean;
}) {
  const cls = cx(
    'inline-flex items-center justify-center gap-2 rounded-lg font-semibold whitespace-nowrap cursor-pointer select-none',
    'transition-colors duration-150 disabled:opacity-50 disabled:pointer-events-none',
    sizes[size],
    variants[variant],
    className,
  );

  if (href) {
    if (/^(https?:|tel:|mailto:)/.test(href)) {
      const external = href.startsWith('http');
      return (
        <a href={href} target={external ? '_blank' : undefined} rel={external ? 'noreferrer' : undefined} className={cls}>
          {children}
        </a>
      );
    }
    return <Link href={href} className={cls}>{children}</Link>;
  }
  return (
    <button type={type} onClick={onClick} disabled={disabled || loading} aria-busy={loading} className={cls}>
      {loading ? <Spinner /> : children}
    </button>
  );
}

/* ----------------------------------------------------------------- Input */

export const inputCls =
  'h-11 w-full rounded-lg border border-line bg-white px-4 text-sm text-ink placeholder:text-faint outline-none ' +
  'transition-colors duration-150 hover:border-line-strong focus:border-brand-400 focus:ring-2 focus:ring-brand-400/25';

/* --------------------------------------------------------------- Eyebrow */

export function Eyebrow({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={cx('t-label block text-brand-700', className)}>{children}</span>;
}

/** Divider row used above every date-grouped list: "SEPTEMBER 2026 ——— 4 shows". */
export function GroupHead({ title, meta }: { title: string; meta: string }) {
  return (
    <div className="mb-4 flex items-baseline gap-4">
      <h3 className="t-label text-brand-700">{title}</h3>
      <span className="h-px flex-1 bg-line" />
      <span className="text-xs font-medium text-faint">{meta}</span>
    </div>
  );
}

/* ------------------------------------------------------------------ Chip */

export function Chip({ children, active, onClick }: { children: ReactNode; active?: boolean; onClick?: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cx(
        'h-9 shrink-0 whitespace-nowrap rounded-lg border px-4 text-sm font-medium transition-colors duration-150 cursor-pointer',
        active
          ? 'border-brand-400 bg-brand-50 font-semibold text-ink'
          : 'border-line bg-white text-muted hover:border-line-strong hover:text-ink',
      )}
    >
      {children}
    </button>
  );
}

/* ----------------------------------------------------------------- Badge */

export function Badge({
  children,
  tone = 'neutral',
  className,
}: {
  children: ReactNode;
  tone?: 'neutral' | 'brand' | 'success' | 'danger' | 'warning' | 'dark';
  className?: string;
}) {
  const tones = {
    neutral: 'bg-white/95 text-ink border-line',
    brand: 'bg-brand-400 text-ink border-brand-400',
    success: 'bg-success-light text-success border-success/20',
    danger: 'bg-danger-light text-danger border-danger/20',
    warning: 'bg-warning-light text-warning border-warning/20',
    dark: 'bg-ink/85 text-white border-transparent',
  };
  return (
    <span
      className={cx(
        'inline-flex h-6 max-w-full items-center truncate rounded-md border px-2 text-[11px] font-bold uppercase tracking-[0.06em]',
        tones[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}
