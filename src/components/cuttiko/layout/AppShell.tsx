/**
 * Layout shell: sidebar + title bar + routed content + sticky footer.
 * Root visual frame of the app (PROMPT §10 renderer layout).
 *
 * Exports: AppShell.
 */

'use client';

import { useEffect } from 'react';
import { Sidebar } from './Sidebar';
import { TitleBar } from './TitleBar';
import { useAppStore } from '@/stores/cuttiko/app';
import { useJobStore } from '@/stores/cuttiko/job';
import { useSettingsStore } from '@/stores/cuttiko/settings';
import { useCuttikoEvents } from '@/hooks/cuttiko/useCuttikoEvents';
import { OnboardingScreen } from '@/components/cuttiko/screens/OnboardingScreen';
import { HomeScreen } from '@/components/cuttiko/screens/HomeScreen';
import { ProcessingScreen } from '@/components/cuttiko/screens/ProcessingScreen';
import { ResultsScreen } from '@/components/cuttiko/screens/ResultsScreen';
import { SettingsScreen } from '@/components/cuttiko/screens/SettingsScreen';
import { SetupScreen } from '@/components/cuttiko/screens/SetupScreen';
import { cn } from '@/lib/utils';

/**
 * Resolve the `theme` preference onto the <html> element (dark-first app).
 *
 * @param theme Theme preference.
 */
function applyTheme(theme: 'dark' | 'light' | 'system'): void {
  const root = document.documentElement;
  const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  const dark = theme === 'dark' || (theme === 'system' && prefersDark);
  root.classList.toggle('dark', dark);
}

/**
 * The complete app shell with screen routing and event wiring.
 */
export function AppShell(): React.ReactElement {
  const screen = useAppStore((s) => s.screen);
  const theme = useAppStore((s) => s.theme);
  const ready = useAppStore((s) => s.ready);
  const navigate = useAppStore((s) => s.navigate);
  const bootstrap = useAppStore((s) => s.bootstrap);
  const hydrateJob = useJobStore((s) => s.hydrate);
  const loadSettings = useSettingsStore((s) => s.load);
  useCuttikoEvents();

  useEffect(() => {
    void loadSettings();
    void bootstrap((snapshot) => {
      hydrateJob(snapshot);
      // Resume into a job that was running before reload, or its results —
      // but NEVER skip onboarding for a fresh user.
      if (snapshot && useAppStore.getState().onboarded) {
        if (
          snapshot.status === 'running' ||
          snapshot.status === 'error' ||
          snapshot.status === 'interrupted'
        )
          navigate('processing');
        else if (snapshot.status === 'complete' && snapshot.clips.length > 0) navigate('results');
      }
    });
  }, []);

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  const screens: Record<typeof screen, React.ReactElement> = {
    onboarding: <OnboardingScreen />,
    home: <HomeScreen />,
    setup: <SetupScreen />,
    processing: <ProcessingScreen />,
    results: <ResultsScreen />,
    settings: <SettingsScreen />,
  };

  return (
    // Fixed app frame: title bar + sidebar stay put, the main area scrolls
    // INSIDE its own box, and the footer is always visible at the bottom —
    // the classic desktop-app layout, fully responsive.
    <div className="flex h-dvh flex-col overflow-hidden bg-background text-foreground">
      <TitleBar />
      <div className="flex min-h-0 w-full flex-1">
        <Sidebar />
        <main
          className="scrollbar-thin min-w-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-6 pt-5 sm:px-6 lg:px-8"
          aria-label="App content"
        >
          <div className="mx-auto w-full max-w-5xl">
            <div
              key={screen}
              className={cn(
                'min-w-0 animate-in fade-in slide-in-from-bottom-2 duration-300',
                !ready && 'pointer-events-none opacity-60',
              )}
            >
              {screens[screen]}
            </div>
          </div>
        </main>
      </div>
      <footer className="shrink-0 border-t bg-background px-4 py-2.5 sm:px-6">
        <p className="text-center text-xs text-muted-foreground">
          Cuttiko — AI clip finder. Everything runs on this machine: whisper.cpp transcribes, Ollama picks highlights, ffmpeg cuts. No cloud, no accounts.
        </p>
      </footer>
    </div>
  );
}
