/**
 * PhaseStepper: vertical progress stepper for the job pipeline on the
 * processing screen, grouped inside a rounded bordered container. Each
 * phase row renders a completed check, a spinning marker for the current
 * phase, a hollow circle for pending phases or a minus for skipped phases
 * (never ran, e.g. download for local uploads), with an optional phase-local
 * detail line, the live phase percentage and a mini progress bar on the
 * active row (highlighted with an accent wash — tw-animate-css only).
 *
 * Exports: PhaseStepper, PhaseStep.
 */

'use client';

import { Check, Circle, Loader2, Minus } from 'lucide-react';
import type { Phase } from '@/lib/cuttiko/shared/types';
import { Progress } from '@/components/ui/progress';
import { cn } from '@/lib/utils';

/** One stepper row descriptor. */
export interface PhaseStep {
  /** Phase key. */
  key: Phase;
  /** Display label. */
  label: string;
  /** Phase-local detail line (current phase only). */
  detail?: string;
}

/** PhaseStepper props. */
interface PhaseStepperProps {
  /** Ordered phase rows. */
  phases: PhaseStep[];
  /** Currently executing phase (null while the job is starting). */
  current: Phase | null;
  /** Set of already-finished phases. */
  completed: Set<Phase>;
  /** Phases that never ran (displayed as skipped). */
  skipped: Phase[];
  /** Percent of the currently running phase (null while unknown). */
  phasePercent?: number | null;
}

/** Vertical pipeline stepper with completed/current/pending/skipped states. */
export function PhaseStepper({ phases, current, completed, skipped, phasePercent = null }: PhaseStepperProps): React.ReactElement {
  return (
    <ol
      aria-label="Job phases"
      className="flex flex-col gap-1 rounded-xl border bg-card p-1.5"
    >
      {phases.map((step) => {
        const isSkipped = skipped.includes(step.key);
        const isCompleted = !isSkipped && completed.has(step.key);
        const isCurrent = !isCompleted && !isSkipped && current === step.key;
        return (
          <li
            key={step.key}
            aria-current={isCurrent ? 'step' : undefined}
            className={cn(
              'flex items-start gap-3 rounded-lg px-3 py-2.5 transition-colors',
              isCurrent && 'bg-accent/50',
            )}
          >
            <span aria-hidden="true" className="flex size-6 shrink-0 items-center justify-center">
              {isSkipped ? (
                <Minus className="size-4 text-muted-foreground/50" />
              ) : isCompleted ? (
                <span className="flex size-6 animate-in fade-in zoom-in-95 items-center justify-center rounded-full bg-success/15 text-success">
                  <Check className="size-3.5" />
                </span>
              ) : isCurrent ? (
                <Loader2 className="size-5 animate-spin text-primary" />
              ) : (
                <Circle className="size-5 text-muted-foreground/40" />
              )}
            </span>
            <span className="min-w-0 flex-1 pt-0.5">
              <span className="flex items-center justify-between gap-2">
                <span
                  className={cn(
                    'block text-sm font-medium',
                    isCurrent || isCompleted ? 'text-foreground' : 'text-muted-foreground',
                    isSkipped && 'text-muted-foreground/50 line-through',
                  )}
                >
                  {step.label}
                </span>
                {isCurrent && phasePercent !== null ? (
                  <span className="text-xs tabular-nums text-muted-foreground">{Math.round(phasePercent)}%</span>
                ) : null}
              </span>
              {step.detail ? (
                <span className="mt-0.5 block text-xs text-muted-foreground">{step.detail}</span>
              ) : null}
              {isCurrent ? (
                <Progress
                  value={phasePercent ?? undefined}
                  aria-label={`${step.label} progress`}
                  className="mt-1.5 h-1"
                />
              ) : null}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
