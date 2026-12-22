import { resolveLanguageFromDeviceLocales } from '@/text/preferredLanguage';
import { launchShellLoadFailureTranslations } from '@/text/translations/launchShellLoadFailureTranslations';

/** The class `public/index.html` sets while its launch screen stands; the launch curtain removes it as the app takes over. */
const LAUNCHING_CLASS = 'launch-planet';
const PANEL_ID = 'launch-load-failure';

/**
 * The web launch screen's own answer when the App's code doesn't arrive (inlined into `public/index.html` by
 * `tools/launch/buildLaunchShellTheme.mjs`). Without it a failed or aborted script leaves the launch screen up forever.
 *
 * It listens for the failing script's own `error` event (and an error thrown by the page's own scripts while they
 * start), never a timer, and only while the launch screen still stands. It then says Happier couldn't load, in the
 * device's language, with Try again, which reloads once when pressed. Nothing reloads by itself.
 */
export function watchLaunchShellLoadFailure(): void {
  const onError = (event: Event) => {
    const root = document.documentElement;
    if (!root.classList.contains(LAUNCHING_CLASS) || document.getElementById(PANEL_ID)) return;
    const target = event.target;
    const scriptFailed = target instanceof HTMLScriptElement && target.src !== '';
    const scriptThrew = event instanceof ErrorEvent && isOwnScript(event.filename);
    if (!scriptFailed && !scriptThrew) return;
    showLoadFailure();
  };
  // Resource errors don't bubble: listen in the capture phase.
  window.addEventListener('error', onError, true);
}

function isOwnScript(filename: string | undefined): boolean {
  if (!filename) return false;
  try {
    return new URL(filename, location.href).origin === location.origin;
  } catch {
    return false;
  }
}

function showLoadFailure(): void {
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
  document.documentElement.classList.add('launch-load-failed');
  document.body.appendChild(panel);
}
