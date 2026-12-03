/**
 * Reusable confirmation dialog on top of the shadcn Dialog primitives.
 * Destructive confirms get a warning icon for extra emphasis.
 *
 * Exports: ConfirmDialog.
 */

'use client';

import * as React from 'react';
import { TriangleAlert } from 'lucide-react';

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';

interface ConfirmDialogProps {
  /** Controlled open state. */
  open: boolean;
  /** Open-state change handler (also fired by Radix on Esc / overlay click). */
  onOpenChange: (v: boolean) => void;
  /** Dialog heading. */
  title: string;
  /** Optional supporting copy. */
  description?: string;
  /** Confirm button label. */
  confirmLabel?: string;
  /** Cancel button label. */
  cancelLabel?: string;
  /** Visual emphasis of the confirm action. */
  variant?: 'default' | 'destructive';
  /** Runs when the confirm button is pressed, before the dialog closes. */
  onConfirm: () => void;
}

/**
 * ConfirmDialog: a controlled dialog whose confirm action runs `onConfirm`
 * and then closes; cancel / Esc / overlay dismiss just close.
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  cancelLabel,
  variant = 'default',
  onConfirm,
}: ConfirmDialogProps): React.ReactElement {
  const destructive = variant === 'destructive';

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton={false} className="sm:max-w-sm">
        <DialogHeader className="gap-3">
          {destructive && (
            <span
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-destructive/15 text-destructive"
              aria-hidden="true"
            >
              <TriangleAlert className="h-5 w-5" aria-hidden />
            </span>
          )}
          <DialogTitle>{title}</DialogTitle>
          {description ? <DialogDescription>{description}</DialogDescription> : null}
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {cancelLabel ?? 'Cancel'}
          </Button>
          <Button
            variant={destructive ? 'destructive' : 'default'}
            onClick={() => {
              onConfirm();
              onOpenChange(false);
            }}
          >
            {confirmLabel ?? 'Confirm'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
