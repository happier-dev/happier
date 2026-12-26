import type { LocalSettings } from '@/sync/domains/settings/localSettings';
import {
  getPersistenceStorageWebKey,
  LOCAL_SETTINGS_STORAGE_KEY,
} from '@/sync/domains/state/persistenceStorageKeys';
import {
  resolveThemeRuntimeVisualTheme,
  type VisualTheme,
} from '@/theme/visualTheme';
import { readDesktopHostKind } from '@/utils/platform/desktopHostIdentity';

const preferenceField = 'themePreference' satisfies keyof LocalSettings;

/**
 * The theme the app will draw in, read before any of its code has loaded: the device's stored preference (the local
 * settings the app reads at start), resolved by the theme runtime's own rule against the system's scheme.
 */
export function resolveLaunchShellTheme(
  stored: string | null,
  systemDark: boolean,
): VisualTheme {
  let preference: LocalSettings[typeof preferenceField] = 'adaptive';
  try {
    const value = (
      JSON.parse(stored ?? 'null') as Partial<Record<string, unknown>> | null
    )?.[preferenceField];
    if (value === 'light' || value === 'dark') preference = value;
  } catch {
    // An unreadable record is the app's default too.
  }
  return resolveThemeRuntimeVisualTheme(
    preference,
    systemDark ? 'dark' : 'light',
  );
}

/**
 * The HTML shell's theme (`public/index.html`, inlined there by `tools/launch/buildLaunchShellTheme.mjs`): runs in
 * the head before the first frame and marks the document `data-launch-theme`, which the shell's canvas colour,
 * and the Loading mark's poster follow. It keeps the browser chrome colour for that theme and
 * preloads that theme's poster for reduced motion, the one launch that shows it.
 */
export function applyLaunchShellTheme(): void {
  let stored: string | null = null;
  try {
    stored = localStorage.getItem(
      getPersistenceStorageWebKey(LOCAL_SETTINGS_STORAGE_KEY),
    );
  } catch {
    // Storage blocked: follow the system, as the app does.
  }
  const theme = resolveLaunchShellTheme(
    stored,
    matchMedia('(prefers-color-scheme: dark)').matches,
  );
  document.documentElement.dataset.launchTheme = theme;
  for (const meta of document.querySelectorAll<HTMLMetaElement>(
    'meta[name="theme-color"][data-launch-theme]',
  )) {
    if (meta.dataset.launchTheme === theme) meta.removeAttribute('media');
    else meta.remove();
  }
  const poster = document.createElement('link');
  poster.setAttribute('rel', 'preload');
  poster.setAttribute('as', 'image');
  poster.setAttribute('href', `/launch-planet-${theme}.png`);
  // Only reduced motion shows the poster: everyone else opens on the empty canvas and sees the live mark appear in.
  poster.setAttribute('media', '(prefers-reduced-motion: reduce)');
  document.head.appendChild(poster);
}

export function showLaunchShell(): void {
  const { pathname } = location;
  // Embed previews and native auxiliary windows own their canvas, including transparent presenters.
  if (pathname.startsWith('/embed/') || (pathname.startsWith('/desktop/') && readDesktopHostKind() !== null)) return;

  const root = document.documentElement;
  root.classList.add('launch-shell', 'launch-planet');
  const picture = new Image();
  picture.onload = () => root.classList.add('launch-planet-arrived');
  picture.src = `/launch-planet-${root.dataset.launchTheme}.png`;
}
