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
import { resolveWebDeploymentBaseUrl } from '@/utils/web/resolveWebDeploymentBaseUrl';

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
 * The HTML shell's theme (`public/index.html`, inlined there by `tools/launch/buildLaunchShellTheme.mjs`): runs
 * before the first frame and marks the document `data-launch-theme`, which the shell's canvas colour,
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
  const root = document.documentElement;
  root.dataset.launchTheme = theme;
  // Expo writes its base URL into the favicon link before the shell runs.
  const favicon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  const basePath = favicon ? new URL('.', favicon.href).pathname : '';
  const base = resolveWebDeploymentBaseUrl(basePath);
  root.style.setProperty('--launch-poster-light', `url("${base}/launch-planet-light.png")`);
  root.style.setProperty('--launch-poster-dark', `url("${base}/launch-planet-dark.png")`);
  for (const link of document.querySelectorAll<HTMLLinkElement>('link[data-launch-asset]')) {
    link.href = `${base}/${link.dataset.launchAsset}`;
  }
  const posterUrl = `${base}/launch-planet-${theme}.png`;
  for (const meta of document.querySelectorAll<HTMLMetaElement>(
    'meta[name="theme-color"][data-launch-theme]',
  )) {
    if (meta.dataset.launchTheme === theme) meta.removeAttribute('media');
    else meta.remove();
  }
  const poster = document.createElement('link');
  poster.setAttribute('rel', 'preload');
  poster.setAttribute('as', 'image');
  poster.setAttribute('href', posterUrl);
  // Only reduced motion shows the poster: everyone else opens on the empty canvas and sees the live mark appear in.
  poster.setAttribute('media', '(prefers-reduced-motion: reduce)');
  document.head.appendChild(poster);
  showLaunchShell(posterUrl);
}

function showLaunchShell(posterUrl: string): void {
  const { pathname } = location;
  // Embed previews and native auxiliary windows own their canvas, including transparent presenters.
  if (pathname.startsWith('/embed/') || (pathname.startsWith('/desktop/') && readDesktopHostKind() !== null)) return;

  const root = document.documentElement;
  root.classList.add('launch-shell', 'launch-planet');
  const picture = new Image();
  picture.onload = () => root.classList.add('launch-planet-arrived');
  picture.src = posterUrl;
}
