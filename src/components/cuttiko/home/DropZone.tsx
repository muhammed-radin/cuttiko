/**
 * DropZone: drag-and-drop / click / keyboard picker for local video files on
 * the home screen. Renders as a dashed-border shadcn Card (drag-over state
 * gets a foreground border + accent wash), lists the accepted extensions and
 * validates the file extension client-side (bad formats get a toast), then
 * delegates to useSourceStore.resolveFile which owns the upload + inspect
 * state. Shows a spinner overlay while uploading or inspecting and an inline
 * destructive Alert when the store reports a failure.
 *
 * Exports: DropZone.
 */

'use client';

import { useCallback, useRef, useState } from 'react';
import { AlertCircle, Loader2, UploadCloud } from 'lucide-react';
import { toast } from 'sonner';
import { useSourceStore } from '@/stores/cuttiko/source';
import { ALLOWED_VIDEO_EXTENSIONS } from '@/lib/cuttiko/shared/constants';
import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { cn } from '@/lib/utils';

/** "accept" attribute value for the hidden file input. */
const ACCEPT_ATTR = ALLOWED_VIDEO_EXTENSIONS.join(',');

/** Uppercase extension labels shown as chips under the primary copy. */
const EXTENSION_LABELS: readonly string[] = ALLOWED_VIDEO_EXTENSIONS.map((ext) => ext.replace(/^\./, '').toUpperCase());

/** Hard cap reminder shown under the extension chips. */
const SIZE_HINT = 'Up to 2 GB per file';

/**
 * Check a file name against the allowlisted video extensions.
 *
 * @param fileName File name to check.
 * @returns True when the extension is supported.
 */
function isSupportedFile(fileName: string): boolean {
  const lower = fileName.toLowerCase();
  return ALLOWED_VIDEO_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

/** Drag-and-drop video upload zone with click and keyboard support. */
export function DropZone(): React.ReactElement {
  const resolveFile = useSourceStore((s) => s.resolveFile);
  const uploading = useSourceStore((s) => s.uploading);
  const inspecting = useSourceStore((s) => s.inspecting);
  const error = useSourceStore((s) => s.error);

  const [dragOver, setDragOver] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const busy = uploading || inspecting;

  const openPicker = useCallback((): void => {
    inputRef.current?.click();
  }, []);

  const handleFile = useCallback(
    (file: File | undefined | null): void => {
      if (!file) return;
      if (!isSupportedFile(file.name)) {
        toast.error('This file format is not supported.');
        return;
      }
      void resolveFile(file);
    },
    [resolveFile],
  );

  return (
    <section aria-label="Local video file" className="flex flex-col gap-2">
      <Card
        role="button"
        tabIndex={0}
        aria-label="Upload a video file"
        aria-busy={busy}
        onClick={() => {
          if (!busy) openPicker();
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            if (!busy) openPicker();
          }
        }}
        onDragEnter={(e) => {
          e.preventDefault();
          if (!busy) setDragOver(true);
        }}
        onDragOver={(e) => {
          e.preventDefault();
          if (!busy) setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          if (busy) return;
          handleFile(e.dataTransfer.files[0]);
        }}
        className={cn(
          'relative min-h-[160px] cursor-pointer items-center justify-center gap-1.5 rounded-xl border-2 border-dashed p-6 py-8 text-center shadow-none transition-colors',
          dragOver ? 'border-foreground/50 bg-accent/50' : 'hover:border-foreground/30 hover:bg-accent/50',
        )}
      >
        <UploadCloud
          className={cn('size-10 transition-colors', dragOver ? 'text-foreground' : 'text-muted-foreground')}
          aria-hidden="true"
        />
        <p className="text-sm font-medium text-foreground">Drop a video here</p>
        <p className="text-sm text-muted-foreground">or click to browse</p>
        <div className="mt-2 flex flex-wrap justify-center gap-1.5">
          {EXTENSION_LABELS.map((ext) => (
            <Badge key={ext} variant="outline" className="px-1.5 font-mono text-[10px] text-muted-foreground">
              {ext}
            </Badge>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">{SIZE_HINT}</p>
        {busy ? (
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 rounded-xl bg-background/70 backdrop-blur-sm">
            <Loader2 className="size-6 animate-spin text-primary" aria-hidden="true" />
            <p className="text-sm text-muted-foreground">{uploading ? 'Uploading video…' : 'Inspecting…'}</p>
          </div>
        ) : null}
      </Card>
      <input
        ref={inputRef}
        type="file"
        accept={ACCEPT_ATTR}
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          handleFile(e.target.files?.[0]);
          e.target.value = ''; // allow re-picking the same file later
        }}
      />
      {error ? (
        <Alert variant="destructive" className="py-2.5">
          <AlertCircle aria-hidden="true" />
          <AlertDescription className="text-sm">{error}</AlertDescription>
        </Alert>
      ) : null}
    </section>
  );
}
