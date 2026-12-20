import React from 'react';
import { AlertCircle, Check, Loader2, X } from 'lucide-react';

export interface BackgroundOperation {
  id: string;
  status: 'running' | 'done' | 'error';
  label: string;
  detail?: string;
  actionLabel?: string;
  onAction?: () => void;
}

interface BackgroundOpsToastProps {
  operations: BackgroundOperation[];
  onDismiss: (id: string) => void;
}

export const BackgroundOpsToast: React.FC<BackgroundOpsToastProps> = ({
  operations,
  onDismiss,
}) => {
  if (operations.length === 0) {
    return null;
  }

  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed bottom-4 right-4 z-50 flex max-w-[calc(100vw-2rem)] flex-col items-end gap-2"
    >
      {operations.map((op) => {
        const toneClasses =
          op.status === 'error'
            ? 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900/70 dark:bg-rose-950/95 dark:text-rose-200'
            : op.status === 'done'
              ? 'border-emerald-200 bg-white text-slate-800 dark:border-emerald-900/60 dark:bg-slate-900 dark:text-slate-100'
              : 'border-slate-200 bg-white text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100';

        return (
          <div
            key={op.id}
            className={`pointer-events-auto flex items-start gap-2 rounded-lg border px-3 py-2 text-xs shadow-lg transition-all ${toneClasses}`}
          >
            {op.status === 'running' ? (
              <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-indigo-600 dark:text-indigo-400" />
            ) : op.status === 'done' ? (
              <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
            ) : (
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-600 dark:text-rose-400" />
            )}

            <div className="min-w-0">
              <div className="font-medium leading-snug">{op.label}</div>
              {op.detail && (
                <div className="mt-0.5 text-[11px] opacity-80 leading-snug">{op.detail}</div>
              )}
            </div>

            {op.actionLabel && op.onAction && (
              <button
                type="button"
                onClick={() => {
                  op.onAction?.();
                  onDismiss(op.id);
                }}
                className="ml-1 shrink-0 rounded px-1.5 py-0.5 text-[11px] font-semibold text-indigo-600 transition-colors hover:bg-indigo-50 dark:text-indigo-400 dark:hover:bg-indigo-950/60"
              >
                {op.actionLabel}
              </button>
            )}

            {op.status !== 'running' && (
              <button
                type="button"
                onClick={() => onDismiss(op.id)}
                aria-label="Dismiss notification"
                className="ml-0.5 shrink-0 rounded p-0.5 opacity-60 transition-opacity hover:opacity-100"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
};
