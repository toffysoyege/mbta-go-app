// A route's name on its GTFS route_color (lib/line-badge.ts picks readable
// text). Without a usable color it is a neutral outline badge.

import type { ReactNode } from 'react';
import { lineBadgeStyle } from '@/lib/line-badge';
import { cn } from '@/lib/utils';

export function LineBadge({
  color,
  children,
  className,
}: {
  color: string | null | undefined;
  children: ReactNode;
  className?: string;
}) {
  const style = lineBadgeStyle(color);
  return (
    <span
      className={cn(
        'inline-flex h-5 items-center whitespace-nowrap rounded px-1.5 text-[11px] font-semibold leading-none',
        !style && 'border border-border text-muted-foreground',
        className,
      )}
      style={style ?? undefined}
    >
      {children}
    </span>
  );
}
