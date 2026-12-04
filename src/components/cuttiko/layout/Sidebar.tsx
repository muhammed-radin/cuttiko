/**
 * Sidebar: main navigation (Home, Setup, Processing, Results, Settings).
 * Two renderings share one nav source: a collapsible desktop rail
 * (hidden md:flex — `w-14` icon rail when collapsed, `md:w-60` full nav
 * when expanded, labels visible at every expanded width) and a mobile
 * Sheet (side="left") exposed as `MobileNav` for the TitleBar hamburger.
 * Live badges: Processing spins while a job runs or failed, Setup pulses
 * during an install, Results shows the clip count when a job completed;
 * collapsed rail items show a dot badge + tooltip instead.
 *
 * Exports: Sidebar, MobileNav.
 */

'use client';

import { useState } from 'react';
import { Home, Loader2, Menu, PanelLeftClose, PanelLeftOpen, Settings, Film, Wrench } from 'lucide-react';
import { useAppStore } from '@/stores/cuttiko/app';
import { useJobStore } from '@/stores/cuttiko/job';
import { useSetupStore } from '@/stores/cuttiko/setup';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

/** Static nav items (processing/results get live badges). */
const NAV_ITEMS = [
  { key: 'home', label: 'Home', icon: Home },
  { key: 'setup', label: 'Setup', icon: Wrench },
  { key: 'processing', label: 'Processing', icon: Loader2 },
  { key: 'results', label: 'Results', icon: Film },
  { key: 'settings', label: 'Settings', icon: Settings },
] as const;

type NavKey = (typeof NAV_ITEMS)[number]['key'];

/**
 * Shared nav state for both rail and sheet: the live badge value per item
 * ('' = dot, number = clip count, null = none) plus the icon spin/pulse
 * signals.
 */
function useNavState(): {
  badge: (key: NavKey) => string | number | null;
  jobStatus: 'idle' | 'running' | 'complete' | 'error' | 'cancelled' | 'interrupted';
  installRunning: boolean;
} {
  const jobStatus = useJobStore((s) => s.status);
  const clipsCount = useJobStore((s) => s.clips.length);
  const installRunning = useSetupStore((s) => s.task?.status === 'running');

  const badge = (key: NavKey): string | number | null => {
    if (key === 'processing' && (jobStatus === 'running' || jobStatus === 'error' || jobStatus === 'interrupted'))
      return '';
    if (key === 'results' && jobStatus === 'complete' && clipsCount > 0) return clipsCount;
    return null;
  };

  return { badge, jobStatus, installRunning };
}

/** NavItemButton props. */
interface NavItemButtonProps {
  /** Static descriptor from NAV_ITEMS. */
  item: (typeof NAV_ITEMS)[number];
  /** Active route (screen matches the item key). */
  active: boolean;
  /** Live badge value (null = none). */
  badge: string | number | null;
  /** Render the label (false = icon-only, centered, with dot badge). */
  showLabel: boolean;
  /** Navigate handler. */
  onSelect: () => void;
  /** Extra icon classes (spin/pulse live states). */
  iconClassName?: string;
  /** Wrap in a Tooltip (used when the label is hidden on the rail). */
  tooltip?: boolean;
}

/** One navigation entry as a shadcn ghost Button with live badge. */
function NavItemButton({
  item,
  active,
  badge,
  showLabel,
  onSelect,
  iconClassName,
  tooltip = false,
}: NavItemButtonProps): React.ReactElement {
  const { key, label, icon: Icon } = item;

  const node = (
    <Button
      type="button"
      variant="ghost"
      onClick={onSelect}
      aria-current={active ? 'page' : undefined}
      title={showLabel ? undefined : label}
      className={cn(
        'relative h-10 w-full overflow-hidden text-sm font-medium',
        showLabel ? 'justify-start gap-3 px-2.5' : 'justify-center px-0',
        active ? 'bg-accent text-accent-foreground' : 'text-muted-foreground hover:text-foreground',
      )}
    >
      <Icon className={cn('size-4 shrink-0', iconClassName)} aria-hidden="true" />
      {showLabel ? (
        <>
          <span className="whitespace-nowrap">{label}</span>
          {badge !== null ? (
            <Badge className="ml-auto shrink-0 rounded-full px-1.5 text-[10px]">{badge || '•'}</Badge>
          ) : null}
        </>
      ) : badge !== null ? (
        <span
          className="absolute right-2 top-2 size-1.5 rounded-full bg-primary"
          aria-hidden="true"
        />
      ) : null}
    </Button>
  );

  if (tooltip && !showLabel) {
    const hint = badge !== null && typeof badge === 'number' ? `${label} (${badge})` : label;
    return (
      <Tooltip>
        <TooltipTrigger asChild>{node}</TooltipTrigger>
        <TooltipContent side="right">{hint}</TooltipContent>
      </Tooltip>
    );
  }
  return node;
}

/**
 * Left desktop navigation rail (hidden on mobile — MobileNav covers it).
 */
export function Sidebar(): React.ReactElement {
  const screen = useAppStore((s) => s.screen);
  const navigate = useAppStore((s) => s.navigate);
  const collapsed = useAppStore((s) => s.sidebarCollapsed);
  const toggle = useAppStore((s) => s.toggleSidebar);
  const { badge, jobStatus, installRunning } = useNavState();

  return (
    <aside
      className={cn(
        'hidden h-full shrink-0 flex-col overflow-hidden border-r border-sidebar-border bg-sidebar text-sidebar-foreground transition-[width] duration-200 md:flex',
        collapsed ? 'w-14' : 'w-14 md:w-60',
      )}
      aria-label="Main navigation"
    >
      <nav className="scrollbar-thin flex-1 space-y-1 overflow-x-hidden overflow-y-auto px-2 py-3">
        {NAV_ITEMS.map((item) => (
          <NavItemButton
            key={item.key}
            item={item}
            active={screen === item.key}
            badge={badge(item.key)}
            showLabel={!collapsed}
            tooltip
            iconClassName={cn(
              item.key === 'processing' && jobStatus === 'running' && 'animate-spin text-primary',
              item.key === 'setup' && installRunning && 'animate-pulse text-primary',
            )}
            onSelect={() => navigate(item.key)}
          />
        ))}
      </nav>
      <div className="border-t border-sidebar-border px-2 py-3">
        <Button
          type="button"
          variant="ghost"
          onClick={toggle}
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          className={cn(
            'h-9 w-full overflow-hidden text-xs text-muted-foreground',
            collapsed ? 'justify-center px-0' : 'justify-start gap-3 px-2.5',
          )}
        >
          {collapsed ? (
            <PanelLeftOpen className="size-4 shrink-0" aria-hidden="true" />
          ) : (
            <>
              <PanelLeftClose className="size-4 shrink-0" aria-hidden="true" />
              <span className="whitespace-nowrap">Collapse</span>
            </>
          )}
        </Button>
      </div>
    </aside>
  );
}

/**
 * Mobile navigation: hamburger trigger (md:hidden, rendered inside the
 * TitleBar) + Sheet with the same nav items and full labels. The sheet
 * closes itself whenever an item is picked.
 */
export function MobileNav(): React.ReactElement {
  const screen = useAppStore((s) => s.screen);
  const navigate = useAppStore((s) => s.navigate);
  const { badge, jobStatus, installRunning } = useNavState();
  const [open, setOpen] = useState(false);

  const go = (key: NavKey): void => {
    navigate(key);
    setOpen(false);
  };

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="md:hidden"
          aria-label="Open navigation"
        >
          <Menu aria-hidden="true" />
        </Button>
      </SheetTrigger>
      <SheetContent side="left" className="w-72 gap-0 p-0">
        <SheetHeader className="p-4 pb-3">
          <SheetTitle className="font-display text-lg tracking-wide">Cuttiko</SheetTitle>
          <SheetDescription>AI clip finder</SheetDescription>
        </SheetHeader>
        <Separator />
        <nav aria-label="Main navigation" className="flex-1 space-y-1 overflow-y-auto px-2 py-3">
          {NAV_ITEMS.map((item) => (
            <NavItemButton
              key={item.key}
              item={item}
              active={screen === item.key}
              badge={badge(item.key)}
              showLabel
              iconClassName={cn(
                item.key === 'processing' && jobStatus === 'running' && 'animate-spin text-primary',
                item.key === 'setup' && installRunning && 'animate-pulse text-primary',
              )}
              onSelect={() => go(item.key)}
            />
          ))}
        </nav>
      </SheetContent>
    </Sheet>
  );
}
