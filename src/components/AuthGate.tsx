import React from 'react';
import { BookOpen, HardDrive, LogOut, PenTool, Users } from 'lucide-react';
import { GoogleSignInButton } from './GoogleSignInButton';
import { PWAInstallButton } from './PWAInstallButton';
import { PWAUpdateButton } from './PWAUpdateButton';
import { OfflineIndicator } from './OfflineIndicator';

interface AuthGateProps {
  existingEmail: string | null;
  isSigningIn: boolean;
  errorMessage: string | null;
  onSignIn: () => void;
  onSelectAccount: () => void;
  onSignOut: () => void;
}

export const AuthGate: React.FC<AuthGateProps> = ({
  existingEmail,
  isSigningIn,
  errorMessage,
  onSignIn,
  onSelectAccount,
  onSignOut,
}) => {
  return (
    <div className="flex h-full flex-col overflow-y-auto bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 bg-white px-6 py-4 dark:border-slate-800 dark:bg-slate-900">
        <span className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 dark:text-slate-100">
          SketchFolio
        </span>
        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <div className="hidden text-xs text-slate-500 whitespace-nowrap sm:block dark:text-slate-400">
            Excalidraw · Google Drive Storage
          </div>
          <PWAUpdateButton />
          <PWAInstallButton />
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col justify-center px-6 py-12">
        <div className="rounded-2xl border border-slate-200 bg-white p-8 shadow-xs sm:p-10 dark:border-slate-800 dark:bg-slate-900">
          <div className="max-w-xl">
            <h1 className="font-display text-3xl font-bold tracking-tight text-slate-900 text-balance sm:text-4xl dark:text-slate-100">
              Visual note-taking, organized in notebooks.
            </h1>
            <p className="mt-4 text-base leading-relaxed text-slate-600 dark:text-slate-300">
              Sketch diagrams, lecture notes, and architecture boards with Excalidraw. Every notebook and drawing file is stored directly inside your own Google Drive.
            </p>

            {existingEmail && (
              <p className="mt-4 text-sm text-slate-600 dark:text-slate-300">
                Signed in as <span className="font-medium text-slate-900 dark:text-slate-100">{existingEmail}</span>. Grant Google Drive session access to load your notebooks.
              </p>
            )}

            {errorMessage && (
              <div className="mt-4 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300">
                {errorMessage}
              </div>
            )}

            <div className="mt-7 flex flex-wrap items-center gap-3">
              <GoogleSignInButton
                onClick={onSignIn}
                disabled={isSigningIn}
                label={
                  isSigningIn
                    ? 'Connecting...'
                    : existingEmail
                      ? 'Reconnect Google Drive'
                      : 'Sign in with Google'
                }
              />
              {existingEmail && (
                <>
                  <button
                    type="button"
                    onClick={onSelectAccount}
                    disabled={isSigningIn}
                    className="inline-flex h-10 items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 hover:text-slate-900 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700 dark:hover:text-white"
                  >
                    <Users className="h-4 w-4 shrink-0" />
                    <span>Use another account</span>
                  </button>
                  <button
                    type="button"
                    onClick={onSignOut}
                    disabled={isSigningIn}
                    className="inline-flex h-10 items-center gap-2 rounded-lg border border-slate-200 px-3.5 text-sm font-medium text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-900 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-slate-100"
                  >
                    <LogOut className="h-4 w-4 shrink-0" />
                    <span>Sign out</span>
                  </button>
                </>
              )}
            </div>
          </div>

          <div className="mt-10 grid grid-cols-1 gap-6 border-t border-slate-200 pt-8 sm:grid-cols-3 dark:border-slate-800">
            <div>
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
                <PenTool className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
                <span>Infinite Canvas</span>
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                Full Excalidraw toolbar, templates, arrows, and PNG/SVG export for every note.
              </p>
            </div>
            <div>
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
                <BookOpen className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
                <span>Notebooks</span>
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                Group visual notes into color-coded notebooks backed by Google Drive folders.
              </p>
            </div>
            <div>
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
                <HardDrive className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
                <span>Your Google Drive</span>
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                Saved as standard .excalidraw files inside a dedicated SketchFolio Notes folder.
              </p>
            </div>
          </div>
        </div>
      </main>
      <OfflineIndicator />
    </div>
  );
};
