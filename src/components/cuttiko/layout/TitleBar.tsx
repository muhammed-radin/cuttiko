/**
 * TitleBar: mobile nav trigger (via MobileNav), app brand + StatusPill.
 * Sits at the top of the AppShell (web analogue of the Electron title bar).
 *
 * Exports: TitleBar.
 */

'use client';

import { Scissors } from 'lucide-react';
import { MobileNav } from './Sidebar';
import { StatusPill } from './StatusPill';

/**
 * Top app bar with brand and engine status.
 */
export function TitleBar(): React.ReactElement {
  return (
    <header className="z-40 shrink-0 border-b bg-background">
      <div className="flex h-14 items-center justify-between px-4 sm:px-6">
        <div className="flex min-w-0 items-center gap-2.5">
          <MobileNav />
          <span
            className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-primary text-primary-foreground"
            aria-hidden="true"
          >
            <Scissors className="size-4" />
          </span>
          <div className="leading-tight">
            <p className="text-sm font-semibold tracking-tight">Cuttiko</p>
            <p className="hidden text-[11px] text-muted-foreground sm:block">AI clip finder</p>
          </div>
          <StatusPill />
        </div>
      </div>
    </header>
  );
}
