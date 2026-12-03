/**
 * UrlInput: controlled YouTube URL field for the home screen. Paste resolves
 * immediately, typing resolves after a 500ms debounce (YouTube-looking URLs
 * only), Enter or the "Fetch info" button submits right away. A clipboard
 * paste button (with Tooltip) fills the field and resolves without waiting
 * for the debounce. While inspecting, an inline spinner and helper text are
 * shown; lookup failures render an inline destructive Alert (wired to the
 * input via aria-describedby) that clears as soon as the user types again.
 * The source store is the single source of truth — no callback props.
 *
 * Exports: UrlInput.
 */

'use client';

import { useEffect, useRef, useState } from 'react';
import { AlertCircle, ClipboardPaste, Loader2, WandSparkles } from 'lucide-react';
import { useSourceStore } from '@/stores/cuttiko/source';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

/** Anything that looks like a YouTube watch / share link. */
const YOUTUBE_URL_PATTERN = /youtu\.be|youtube\.com/i;

/** Debounce wait before auto-resolving a typed URL (ms). */
const RESOLVE_DEBOUNCE_MS = 500;

/** DOM ids used for aria wiring between the input and its hint / error text. */
const INPUT_ID = 'youtube-url';
const HINT_ID = 'youtube-url-hint';
const ERROR_ID = 'youtube-url-error';

/**
 * Trigger a lookup and remember the attempt so the debounced/paste paths do
 * not double-fire; a failed attempt is forgotten so the URL can be retried.
 *
 * @param candidate Trimmed URL candidate.
 * @param resolveYoutube Store resolve action.
 * @param refs Timer/pending/resolved bookkeeping refs.
 */
function fireResolve(
  candidate: string,
  resolveYoutube: (url: string) => Promise<boolean>,
  refs: {
    pendingValueRef: React.RefObject<string | null>;
    resolvedValueRef: React.RefObject<string | null>;
  },
): void {
  refs.resolvedValueRef.current = candidate;
  void resolveYoutube(candidate).then((ok) => {
    // Allow retrying the exact same URL after a failed lookup.
    if (!ok && refs.resolvedValueRef.current === candidate) {
      refs.resolvedValueRef.current = null;
    }
  });
}

/** YouTube URL input with debounced auto-resolve and inline error display. */
export function UrlInput(): React.ReactElement {
  const youtubeUrl = useSourceStore((s) => s.youtubeUrl);
  const setYoutubeUrl = useSourceStore((s) => s.setYoutubeUrl);
  const resolveYoutube = useSourceStore((s) => s.resolveYoutube);
  const inspecting = useSourceStore((s) => s.inspecting);
  const error = useSourceStore((s) => s.error);

  const [errorDismissed, setErrorDismissed] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const resolveTimerRef = useRef<number | null>(null);
  const pendingValueRef = useRef<string | null>(null);
  const resolvedValueRef = useRef<string | null>(null);

  // Cancel the pending debounce timer on unmount.
  useEffect(() => {
    return () => {
      if (resolveTimerRef.current !== null) window.clearTimeout(resolveTimerRef.current);
    };
  }, []);

  /**
   * Schedule a resolve for `rawValue` after `delay` ms, coalescing duplicate
   * schedules for the same candidate (paste fires this at 0ms; the follow-up
   * onChange for the same value is a no-op because it is still pending).
   */
  const scheduleResolve = (rawValue: string, delay: number): void => {
    const candidate = rawValue.trim();
    if (!candidate || !YOUTUBE_URL_PATTERN.test(candidate)) return;
    if (candidate === pendingValueRef.current || candidate === resolvedValueRef.current) return;
    if (resolveTimerRef.current !== null) window.clearTimeout(resolveTimerRef.current);
    pendingValueRef.current = candidate;
    resolveTimerRef.current = window.setTimeout(() => {
      resolveTimerRef.current = null;
      pendingValueRef.current = null;
      setErrorDismissed(false); // a fresh attempt re-arms the error display
      fireResolve(candidate, resolveYoutube, { pendingValueRef, resolvedValueRef });
    }, delay);
  };

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>): void => {
    setYoutubeUrl(e.target.value);
    setErrorDismissed(true); // typing always clears a visible error
    scheduleResolve(e.target.value, RESOLVE_DEBOUNCE_MS);
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLInputElement>): void => {
    const text = e.clipboardData.getData('text');
    if (!text) return;
    const input = e.currentTarget;
    const start = input.selectionStart ?? input.value.length;
    const end = input.selectionEnd ?? start;
    const next = input.value.slice(0, start) + text + input.value.slice(end);
    const candidate = next.trim();
    if (!YOUTUBE_URL_PATTERN.test(candidate)) return;
    setYoutubeUrl(candidate);
    setErrorDismissed(true);
    scheduleResolve(candidate, 0); // pasting a link resolves immediately
  };

  /**
   * Fill the field from the system clipboard and resolve right away; if the
   * clipboard is unreadable, just focus the input so the user can paste
   * manually (the native onPaste path still applies).
   */
  const handlePasteFromClipboard = (): void => {
    navigator.clipboard
      .readText()
      .then((text) => {
        const candidate = text.trim();
        if (!candidate) return;
        setYoutubeUrl(candidate);
        setErrorDismissed(true);
        scheduleResolve(candidate, 0);
      })
      .catch(() => inputRef.current?.focus());
  };

  /**
   * Explicit submit path shared by the Enter key and the fetch button:
   * cancel any pending debounce, re-arm the error display and resolve now.
   */
  const submitNow = (): void => {
    const candidate = youtubeUrl.trim();
    if (!candidate || !YOUTUBE_URL_PATTERN.test(candidate)) return;
    if (resolveTimerRef.current !== null) {
      window.clearTimeout(resolveTimerRef.current);
      resolveTimerRef.current = null;
      pendingValueRef.current = null;
    }
    setErrorDismissed(false); // explicit submit re-arms the error display
    fireResolve(candidate, resolveYoutube, { pendingValueRef, resolvedValueRef });
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    submitNow();
  };

  const showError = error !== null && !errorDismissed;
  const urlLooksValid = YOUTUBE_URL_PATTERN.test(youtubeUrl.trim());
  const describedBy = showError ? ERROR_ID : HINT_ID;

  return (
    <section aria-label="YouTube video URL" className="flex flex-col gap-2">
      <Label htmlFor={INPUT_ID}>YouTube URL</Label>
      <div className="flex flex-col gap-2 sm:flex-row">
        <div className="relative min-w-0 flex-1">
          <Input
            id={INPUT_ID}
            ref={inputRef}
            type="url"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            placeholder="https://youtube.com/watch?v=…"
            value={youtubeUrl}
            onChange={handleChange}
            onPaste={handlePaste}
            onKeyDown={handleKeyDown}
            aria-invalid={showError || undefined}
            aria-describedby={describedBy}
            className={cn('h-11 pr-10', showError && 'border-destructive')}
          />
          {inspecting ? (
            <Loader2
              className="absolute right-3 top-1/2 size-4 -translate-y-1/2 animate-spin text-muted-foreground"
              aria-hidden="true"
            />
          ) : null}
        </div>
        <div className="flex gap-2">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="outline"
                size="icon"
                className="size-11 shrink-0"
                aria-label="Paste URL from clipboard"
                onClick={handlePasteFromClipboard}
              >
                <ClipboardPaste aria-hidden="true" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Paste from clipboard</TooltipContent>
          </Tooltip>
          <Button
            type="button"
            variant="secondary"
            className="h-11 flex-1 sm:flex-none sm:px-4"
            onClick={submitNow}
            disabled={inspecting || !urlLooksValid}
          >
            <WandSparkles aria-hidden="true" />
            Fetch info
          </Button>
        </div>
      </div>
      <p id={HINT_ID} className="text-xs text-muted-foreground">
        YouTube links are detected automatically while you type or paste — then “Fetch info” pulls title and thumbnail.
      </p>
      {inspecting ? <p className="text-sm text-muted-foreground">Fetching video info…</p> : null}
      {showError && error !== null ? (
        <Alert variant="destructive" id={ERROR_ID} className="gap-x-2 py-2.5">
          <AlertCircle aria-hidden="true" />
          <AlertDescription className="text-sm">{error}</AlertDescription>
        </Alert>
      ) : null}
    </section>
  );
}
