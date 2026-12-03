/**
 * LiveLog: monospace scrolling log viewer for the running job, framed in a
 * shadcn Card with a "Log" header. Follows the tail only while the user is
 * near the bottom (tracked via onScroll), so reading history is never
 * interrupted by auto-scrolling. Scrolls inside a max-h-96 box with the
 * shared thin scrollbar styles and shows a waiting hint while no log lines
 * have arrived. Focusable so keyboard users can scroll the history too.
 *
 * Exports: LiveLog.
 */

'use client';

import { useEffect, useRef } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';

/** LiveLog props. */
interface LiveLogProps {
  /** Log lines, oldest first. */
  logs: string[];
}

/** Distance (px) from the bottom within which tail-following stays active. */
const STICK_THRESHOLD_PX = 40;

/** Auto-scrolling job log with bottom-following only when near the tail. */
export function LiveLog({ logs }: LiveLogProps): React.ReactElement {
  const scrollRef = useRef<HTMLPreElement>(null);
  const stickToBottomRef = useRef(true);

  // Follow the tail on new lines, but only when the user hasn't scrolled up.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !stickToBottomRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [logs]);

  const handleScroll = (): void => {
    const el = scrollRef.current;
    if (!el) return;
    stickToBottomRef.current = el.scrollTop + el.clientHeight >= el.scrollHeight - STICK_THRESHOLD_PX;
  };

  return (
    <Card className="gap-3 py-4">
      <CardHeader className="px-4">
        <CardTitle className="text-sm font-medium">Log</CardTitle>
      </CardHeader>
      <CardContent className="px-4">
        <pre
          ref={scrollRef}
          onScroll={handleScroll}
          role="log"
          aria-label="Job log"
          aria-live="polite"
          tabIndex={0}
          className="scrollbar-thin max-h-96 overflow-y-auto rounded-md bg-muted p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          {logs.length > 0 ? logs.join('\n') : 'Waiting for log output…'}
        </pre>
      </CardContent>
    </Card>
  );
}
