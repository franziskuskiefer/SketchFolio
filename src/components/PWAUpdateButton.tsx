import React from 'react';
import { RefreshCw } from 'lucide-react';
import { usePWAUpdate } from '../hooks/usePWAUpdate';

interface PWAUpdateButtonProps {
  onBeforeRefresh?: () => Promise<void> | void;
}

export const PWAUpdateButton: React.FC<PWAUpdateButtonProps> = ({ onBeforeRefresh }) => {
  const { needRefresh, isUpdating, applyUpdate } = usePWAUpdate();

  if (!needRefresh) {
    return null;
  }

  return (
    <button
      type="button"
      onClick={() => void applyUpdate(onBeforeRefresh)}
      disabled={isUpdating}
      title="A newer version of SketchFolio is available. Click to update and reload."
      aria-label="Refresh app to apply update"
      className="flex items-center gap-1.5 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-emerald-700 disabled:opacity-60 whitespace-nowrap"
    >
      <RefreshCw className={`h-3.5 w-3.5 ${isUpdating ? 'animate-spin' : ''}`} />
      <span className="sm:hidden">{isUpdating ? 'Updating...' : 'Refresh'}</span>
      <span className="hidden sm:inline">
        {isUpdating ? 'Updating...' : 'Update · Refresh'}
      </span>
    </button>
  );
};
