/**
 * SourceTabs: two-segment tab bar choosing the clip source (YouTube URL vs
 * local file), built on shadcn Tabs. State lives in useSourceStore; the
 * active trigger is styled by Radix data-state (no animation library).
 *
 * Exports: SourceTabs.
 */

'use client';

import { HardDriveUpload, Youtube, type LucideIcon } from 'lucide-react';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useSourceStore, type SourceTab } from '@/stores/cuttiko/source';

/** Static tab descriptors rendered left-to-right. */
const TABS: readonly { id: SourceTab; label: string; icon: LucideIcon }[] = [
  { id: 'youtube', label: 'YouTube', icon: Youtube },
  { id: 'disk', label: 'From disk', icon: HardDriveUpload },
] as const;

/** Source-type switcher (YouTube vs local disk). */
export function SourceTabs(): React.ReactElement {
  const tab = useSourceStore((s) => s.tab);
  const setTab = useSourceStore((s) => s.setTab);

  return (
    <Tabs value={tab} onValueChange={(v) => setTab(v as SourceTab)}>
      <TabsList className="grid h-auto w-full grid-cols-2">
        {TABS.map((t) => (
          <TabsTrigger key={t.id} value={t.id} className="min-h-11 gap-2 px-3">
            <t.icon className="size-4 shrink-0" aria-hidden="true" />
            <span>{t.label}</span>
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}
