import Link from 'next/link';
import { ArrowRight } from 'lucide-react';

interface SectionHeaderProps {
  title: string;
  description?: string;
  /** Small label above the title. */
  eyebrow?: string;
  action?: { href: string; label: string };
  /** Extra controls rendered on the right, e.g. filter tabs. */
  children?: React.ReactNode;
}

export default function SectionHeader({ title, description, eyebrow, action, children }: SectionHeaderProps) {
  return (
    <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
      <div className="max-w-2xl">
        {eyebrow && <span className="t-label mb-3 block text-brand-700">{eyebrow}</span>}
        <h2 className="t-h2">{title}</h2>
        {description && <p className="mt-2 max-w-xl text-muted">{description}</p>}
      </div>
      {(children || action) && (
        <div className="flex flex-wrap items-center gap-3">
          {children}
          {action && (
            <Link
              href={action.href}
              className="group inline-flex items-center gap-2 text-sm font-semibold text-ink underline decoration-brand-400 decoration-2 underline-offset-[6px] transition-colors hover:text-brand-700"
            >
              {action.label}
              <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
            </Link>
          )}
        </div>
      )}
    </div>
  );
}
