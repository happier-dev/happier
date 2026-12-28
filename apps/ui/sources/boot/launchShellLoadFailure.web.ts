import { resolveLanguageFromDeviceLocales } from '@/text/preferredLanguage';
import { launchShellLoadFailureTranslations } from '@/text/translations/launchShellLoadFailureTranslations';

/** The class `public/index.html` sets while its launch screen stands; the launch curtain removes it as the App mounts. */
const LAUNCHING_CLASS = 'launch-planet';
const PANEL_ID = 'launch-load-failure';
const FAILED_CLASS = 'launch-load-failed';

/**
 * The web launch screen's own answer when the App's code doesn't arrive (inlined into `public/index.html` by
 * `tools/launch/buildLaunchShellTheme.mjs`). Without it a failed or aborted entry script leaves the launch screen up
 * forever.
 *
 * Only the App's own entry scripts count: the deferred scripts the build writes into the page (Expo dev and export
 * alike). The panel shows when one of them fails to load, or throws before the App mounts. A browser notice with no
 * error, a foreign or extension script and an optional chunk the App loads later never show it. It listens to those
 * events, never a timer, and once the App mounts it stops listening and takes the panel away. Try again reloads once
 * when pressed; nothing reloads by itself.
 */
export function watchLaunchShellLoadFailure(): void {
  const root = document.documentElement;
  const onError = (event: Event) => {
    const entries = entryScripts();
    const target = event.target;
    const entryFailed = target instanceof HTMLScriptElement && entries.includes(target);
    const entryThrew = event instanceof ErrorEvent && event.error !== undefined && event.error !== null
      && entries.some((script) => script.src === event.filename);
    if (entryFailed || entryThrew) showLoadFailure();
  };
  // A script's load error doesn't bubble: listen in the capture phase.
  window.addEventListener('error', onError, true);
  const mounted = new MutationObserver(() => {
    if (root.classList.contains(LAUNCHING_CLASS)) return;
    window.removeEventListener('error', onError, true);
    mounted.disconnect();
    document.getElementById(PANEL_ID)?.remove();
    root.classList.remove(FAILED_CLASS);
  });
  mounted.observe(root, { attributes: true, attributeFilter: ['class'] });
}

/** The App's entry scripts as the build wrote them: deferred, from this page's own origin. */
function entryScripts(): HTMLScriptElement[] {
  return [...document.querySelectorAll<HTMLScriptElement>('script[src][defer]')]
    .filter((script) => isSameOrigin(script.src));
}

function isSameOrigin(url: string): boolean {
  try {
    return new URL(url, location.href).origin === location.origin;
  } catch {
    return false;
  }
}

export function showLoadFailure(): void {
  if (typeof document === 'undefined' || !document.documentElement.classList.contains(LAUNCHING_CLASS)
    || document.getElementById(PANEL_ID)) return;
  const language = resolveLanguageFromDeviceLocales();
  const copy = launchShellLoadFailureTranslations[language];
  const panel = document.createElement('div');
  panel.id = PANEL_ID;
  panel.setAttribute('role', 'alert');
  panel.setAttribute('lang', language);
  const title = document.createElement('h1');
  title.textContent = copy.title;
  const body = document.createElement('p');
  body.textContent = copy.body;
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.textContent = copy.retry;
  retry.addEventListener('click', () => location.reload());
  panel.append(title, body, retry);
  document.documentElement.classList.add(FAILED_CLASS);
  document.body.appendChild(panel);
}
