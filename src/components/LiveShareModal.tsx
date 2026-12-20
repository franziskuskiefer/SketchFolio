import React, { useEffect, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Eye,
  EyeOff,
  Link2,
  Loader2,
  LogOut,
  Radio,
  RefreshCw,
  ShieldCheck,
  Users,
  X,
} from 'lucide-react';
import type {
  CollabConnectionStatus,
  CollabParticipant,
  CollabRole,
} from '../services/peerCollab';
import { getSavedTurnConfig, saveTurnConfig } from '../utils/collabCrypto';

interface LiveShareModalProps {
  noteName: string;
  isActive: boolean;
  role: CollabRole | null;
  status: CollabConnectionStatus;
  errorMessage: string | null;
  shareUrl: string | null;
  participants: CollabParticipant[];
  displayName: string;
  followingUserId?: string | null;
  followedByIds?: string[];
  onChangeDisplayName: (name: string) => void;
  onSaveDisplayName?: (name: string) => void;
  onToggleFollow?: (participant: CollabParticipant) => void;
  onStartSharing: () => void;
  onStopSession: () => void;
  onRetry?: () => void;
  onClose: () => void;
}

export const LiveShareModal: React.FC<LiveShareModalProps> = ({
  noteName,
  isActive,
  role,
  status,
  errorMessage,
  shareUrl,
  participants,
  displayName,
  followingUserId = null,
  followedByIds = [],
  onChangeDisplayName,
  onSaveDisplayName,
  onToggleFollow,
  onStartSharing,
  onStopSession,
  onRetry,
  onClose,
}) => {
  const [copied, setCopied] = useState(false);
  const [draftName, setDraftName] = useState(displayName);
  const [nameSaved, setNameSaved] = useState(false);
  const [turnOpen, setTurnOpen] = useState(false);
  const [turnUrl, setTurnUrl] = useState(() => getSavedTurnConfig()?.url ?? '');
  const [turnUsername, setTurnUsername] = useState(() => getSavedTurnConfig()?.username ?? '');
  const [turnCredential, setTurnCredential] = useState(() => getSavedTurnConfig()?.credential ?? '');
  const [turnSaved, setTurnSaved] = useState(false);
  const hasSavedTurn = Boolean(getSavedTurnConfig());

  useEffect(() => {
    setDraftName(displayName);
  }, [displayName]);

  const handleSaveTurn = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanUrl = turnUrl.trim();
    if (!cleanUrl) {
      saveTurnConfig(null);
      setTurnUsername('');
      setTurnCredential('');
      setTurnSaved(true);
      window.setTimeout(() => setTurnSaved(false), 1800);
      return;
    }
    if (!cleanUrl.startsWith('turn:') && !cleanUrl.startsWith('turns:')) {
      return;
    }
    saveTurnConfig({
      url: cleanUrl,
      username: turnUsername.trim(),
      credential: turnCredential,
    });
    setTurnSaved(true);
    window.setTimeout(() => setTurnSaved(false), 1800);
  };

  const handleClearTurn = () => {
    saveTurnConfig(null);
    setTurnUrl('');
    setTurnUsername('');
    setTurnCredential('');
    setTurnSaved(true);
    window.setTimeout(() => setTurnSaved(false), 1800);
  };

  const handleSaveName = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const trimmed = draftName.trim().slice(0, 32);
    if (!trimmed) {
      setDraftName(displayName);
      return;
    }
    onSaveDisplayName?.(trimmed);
    setNameSaved(true);
    window.setTimeout(() => setNameSaved(false), 1800);
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const handleCopy = async () => {
    if (!shareUrl) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(shareUrl);
      } else {
        throw new Error('Clipboard API unavailable');
      }
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = shareUrl;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.focus();
      textarea.select();
      try {
        document.execCommand('copy');
        setCopied(true);
        window.setTimeout(() => setCopied(false), 2000);
      } catch {
        // Ignore copy failure
      }
      textarea.remove();
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="live-share-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-xl border border-slate-200 bg-white shadow-xl dark:border-slate-800 dark:bg-slate-900"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 dark:border-slate-800">
          <div className="flex items-center gap-2">
            <Radio
              className={`h-4 w-4 ${
                isActive && status === 'connected'
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-indigo-600 dark:text-indigo-400'
              }`}
            />
            <h2
              id="live-share-title"
              className="font-display text-base font-semibold text-slate-900 dark:text-slate-100"
            >
              Live Collaboration
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Live Collaboration dialog"
            className="rounded-lg p-1.5 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 p-5">
          {!isActive ? (
            <>
              <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                Share <span className="font-semibold text-slate-900 dark:text-slate-100">&ldquo;{noteName}&rdquo;</span> over an encrypted peer-to-peer WebRTC link. Anyone with the link can draw with you in real time without signing into Google Drive.
              </p>

              <div>
                <label
                  htmlFor="collab-display-name"
                  className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-200"
                >
                  Your display name
                </label>
                <input
                  id="collab-display-name"
                  type="text"
                  maxLength={32}
                  value={displayName}
                  onChange={(e) => onChangeDisplayName(e.target.value)}
                  placeholder="Enter your name..."
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:focus:bg-slate-900"
                />
              </div>

              <div className="flex items-start gap-2 rounded-lg border border-emerald-200/80 bg-emerald-50/70 px-3 py-2 text-[11px] leading-snug text-emerald-800 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-300">
                <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>
                  End-to-end encrypted with AES-256-GCM. The encryption key stays in your link&apos;s <span className="font-mono">#</span> fragment and is never sent to the PeerJS signaling server.
                </span>
              </div>

              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-lg border border-slate-200 px-3.5 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={onStartSharing}
                  className="flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-indigo-700"
                >
                  <Radio className="h-3.5 w-3.5" />
                  <span>Start Live Session</span>
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 dark:border-slate-800 dark:bg-slate-950/60">
                <div className="flex items-center gap-2 text-xs font-medium">
                  {status === 'connecting' ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-indigo-600 dark:text-indigo-400" />
                      <span className="text-slate-700 dark:text-slate-200">
                        {errorMessage || (role === 'host' ? 'Opening room...' : 'Connecting to host...')}
                      </span>
                    </>
                  ) : status === 'connected' ? (
                    <>
                      <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-500" />
                      <span className="text-emerald-700 dark:text-emerald-400">
                        {role === 'host' ? 'Live — hosting session' : 'Connected to live session'}
                      </span>
                    </>
                  ) : (
                    <>
                      <span className="h-2 w-2 shrink-0 rounded-full bg-rose-500" />
                      <span className="text-rose-700 dark:text-rose-400">
                        {errorMessage || 'Connection interrupted'}
                      </span>
                    </>
                  )}
                </div>

                {status === 'error' && onRetry && (
                  <button
                    type="button"
                    onClick={onRetry}
                    className="flex shrink-0 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                  >
                    <RefreshCw className="h-3 w-3" />
                    <span>Retry</span>
                  </button>
                )}
              </div>

              {shareUrl && (
                <div>
                  <label className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-200">
                    <Link2 className="h-3.5 w-3.5 text-slate-400" />
                    <span>Invite link</span>
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      readOnly
                      value={shareUrl}
                      onFocus={(e) => e.currentTarget.select()}
                      className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2 font-mono text-[11px] text-slate-700 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                    />
                    <button
                      type="button"
                      onClick={() => void handleCopy()}
                      className="flex shrink-0 items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-medium text-white transition-colors hover:bg-indigo-700"
                    >
                      {copied ? (
                        <>
                          <Check className="h-3.5 w-3.5" />
                          <span>Copied</span>
                        </>
                      ) : (
                        <>
                          <Copy className="h-3.5 w-3.5" />
                          <span>Copy</span>
                        </>
                      )}
                    </button>
                  </div>
                  <p className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                    Keep this tab open while hosting. Changes sync peer-to-peer and save to the host&apos;s Google Drive as usual.
                  </p>
                </div>
              )}

              {onSaveDisplayName && (
                <form onSubmit={handleSaveName}>
                  <label
                    htmlFor="collab-active-display-name"
                    className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-200"
                  >
                    Your display name
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      id="collab-active-display-name"
                      type="text"
                      maxLength={32}
                      value={draftName}
                      onChange={(e) => setDraftName(e.target.value)}
                      placeholder="Enter your name..."
                      className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-sm text-slate-900 focus:border-indigo-600 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:focus:bg-slate-900"
                    />
                    <button
                      type="submit"
                      disabled={!draftName.trim() || draftName.trim() === displayName}
                      className="flex shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                    >
                      {nameSaved ? (
                        <>
                          <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                          <span>Saved</span>
                        </>
                      ) : (
                        <span>Update</span>
                      )}
                    </button>
                  </div>
                </form>
              )}

              <div>
                <div className="mb-2 flex items-center justify-between gap-2 text-xs font-medium text-slate-700 dark:text-slate-200">
                  <div className="flex items-center gap-1.5">
                    <Users className="h-3.5 w-3.5 text-slate-400" />
                    <span>Participants ({participants.length})</span>
                  </div>
                  {followedByIds.length > 0 && (
                    <span className="text-[11px] font-normal text-indigo-600 dark:text-indigo-400">
                      {followedByIds.length} following you
                    </span>
                  )}
                </div>
                <div className="max-h-44 space-y-1.5 overflow-y-auto rounded-lg border border-slate-100 bg-slate-50/70 p-2 dark:border-slate-800 dark:bg-slate-950/50">
                  {participants.map((p) => {
                    const isFollowing = followingUserId === p.id;
                    const isFollowingMe = followedByIds.includes(p.id);
                    return (
                      <div
                        key={p.id}
                        className="flex items-center justify-between gap-2 rounded-md bg-white px-2.5 py-1.5 text-xs shadow-2xs dark:bg-slate-900"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <span
                            className="h-2.5 w-2.5 shrink-0 rounded-full"
                            style={{ backgroundColor: p.color.stroke }}
                          />
                          <div className="min-w-0">
                            <div className="truncate font-medium text-slate-800 dark:text-slate-100">
                              {p.username}
                              {p.isSelf ? ' (you)' : ''}
                            </div>
                            {isFollowingMe && (
                              <div className="text-[10px] text-indigo-600 dark:text-indigo-400">
                                Following you
                              </div>
                            )}
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          <span className="text-[10px] font-medium uppercase tracking-wide text-slate-400 dark:text-slate-500">
                            {p.role}
                          </span>
                          {!p.isSelf && onToggleFollow && (
                            <button
                              type="button"
                              onClick={() => {
                                onToggleFollow(p);
                                if (!isFollowing) {
                                  onClose();
                                }
                              }}
                              title={isFollowing ? `Stop following ${p.username}` : `Follow ${p.username}'s view`}
                              className={`flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors ${
                                isFollowing
                                  ? 'border-indigo-300 bg-indigo-50 text-indigo-700 hover:bg-indigo-100 dark:border-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300 dark:hover:bg-indigo-900/60'
                                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
                              }`}
                            >
                              {isFollowing ? (
                                <>
                                  <EyeOff className="h-3 w-3" />
                                  <span>Unfollow</span>
                                </>
                              ) : (
                                <>
                                  <Eye className="h-3 w-3" />
                                  <span>Follow</span>
                                </>
                              )}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="rounded-lg border border-slate-200/80 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setTurnOpen((prev) => !prev)}
                  className="flex w-full items-center justify-between px-3 py-2 text-left text-[11px] font-medium text-slate-600 transition-colors hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200"
                >
                  <span>
                    TURN relay (optional, for strict networks){hasSavedTurn ? ' · Configured' : ''}
                  </span>
                  {turnOpen ? (
                    <ChevronUp className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5 shrink-0" />
                  )}
                </button>
                {turnOpen && (
                  <form
                    onSubmit={handleSaveTurn}
                    className="space-y-2 border-t border-slate-200/80 px-3 py-2.5 dark:border-slate-800"
                  >
                    <p className="text-[11px] leading-snug text-slate-500 dark:text-slate-400">
                      Most networks connect directly via STUN. If a firewall or mobile NAT blocks direct WebRTC, add credentials from a free-tier Metered or Cloudflare TURN server (stored only in this browser).
                    </p>
                    <input
                      type="text"
                      value={turnUrl}
                      onChange={(e) => setTurnUrl(e.target.value)}
                      placeholder="turn:your-server.example:3478 (comma-separated)"
                      aria-label="TURN server URL"
                      className="w-full rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-[11px] text-slate-900 focus:border-indigo-600 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    />
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="text"
                        value={turnUsername}
                        onChange={(e) => setTurnUsername(e.target.value)}
                        placeholder="Username"
                        aria-label="TURN username"
                        className="w-full rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[11px] text-slate-900 focus:border-indigo-600 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                      />
                      <input
                        type="password"
                        value={turnCredential}
                        onChange={(e) => setTurnCredential(e.target.value)}
                        placeholder="Credential / password"
                        aria-label="TURN credential"
                        className="w-full rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[11px] text-slate-900 focus:border-indigo-600 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                      />
                    </div>
                    <div className="flex items-center justify-end gap-2">
                      {hasSavedTurn && (
                        <button
                          type="button"
                          onClick={handleClearTurn}
                          className="rounded-md border border-slate-200 px-2.5 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                        >
                          Clear
                        </button>
                      )}
                      <button
                        type="submit"
                        className="flex items-center gap-1 rounded-md bg-indigo-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-indigo-700"
                      >
                        {turnSaved ? (
                          <>
                            <Check className="h-3 w-3" />
                            <span>Saved</span>
                          </>
                        ) : (
                          <span>Save TURN</span>
                        )}
                      </button>
                    </div>
                  </form>
                )}
              </div>

              <div className="flex items-center justify-between border-t border-slate-100 pt-3 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => {
                    onStopSession();
                    onClose();
                  }}
                  className="flex items-center gap-1.5 rounded-lg border border-rose-200 px-3 py-1.5 text-xs font-medium text-rose-600 transition-colors hover:bg-rose-50 dark:border-rose-900/60 dark:text-rose-400 dark:hover:bg-rose-950/40"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  <span>{role === 'host' ? 'Stop Sharing' : 'Leave Session'}</span>
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-lg border border-slate-200 px-3.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  Done
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
