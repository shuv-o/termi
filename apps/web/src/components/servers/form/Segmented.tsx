'use client';

import { cn } from '@/lib/utils';

/** One choice out of a few, all visible. Give the column count in `className`. */
export function Segmented<T extends string>({
    label,
    options,
    value,
    onChange,
    className,
}: {
    /** Read out by screen readers. */
    label: string;
    options: readonly { value: T; label: string; icon?: React.ElementType }[];
    value: T;
    onChange: (v: T) => void;
    className?: string;
}) {
    return (
        <div
            role="radiogroup"
            aria-label={label}
            className={cn('grid gap-1 rounded-lg bg-secondary/50 p-1', className)}
        >
            {options.map(({ value: v, label: text, icon: Icon }) => (
                <button
                    key={v}
                    type="button"
                    role="radio"
                    aria-checked={value === v}
                    onClick={() => onChange(v)}
                    className={cn(
                        'flex min-h-9 items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-8',
                        value === v
                            ? 'bg-card text-foreground shadow-sm ring-1 ring-border'
                            : 'text-muted-foreground hover:text-foreground',
                    )}
                >
                    {Icon && <Icon className="h-3.5 w-3.5 shrink-0" />}
                    {text}
                </button>
            ))}
        </div>
    );
}
