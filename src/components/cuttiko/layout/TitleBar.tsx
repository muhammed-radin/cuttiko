/**
 * TitleBar: mobile nav trigger (via MobileNav), Cuttiko logo + brand
 * (Luckiest Guy display font) + StatusPill. Sits at the top of the
 * AppShell (web analogue of the Electron title bar).
 *
 * Exports: TitleBar.
 */

'use client';

import Image from 'next/image';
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
          <Image
            src="/cuttiko.png"
            alt="Cuttiko logo"
            width={32}
            height={32}
            priority
            className="size-8 shrink-0 rounded-lg"
          />
          <div className="leading-tight">
            <p className="font-display text-base tracking-wide">Cuttiko</p>
            <p className="hidden text-[11px] text-muted-foreground sm:block">AI clip finder</p>
          </div>
          <StatusPill />
        </div>
      </div>
    </header>
  );
}
