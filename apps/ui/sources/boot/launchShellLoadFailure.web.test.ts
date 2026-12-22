/** @vitest-environment node */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';

import { launchShellLoadFailureTranslations } from '@/text/translations/launchShellLoadFailureTranslations';

/*
 * `public/index.html` run as a browser would, inline scripts included (browser boundary: the network that fails the
 * App's script, and the device's languages). When the App's code can't load, the launch screen says so itself.
 */
const html = readFileSync(resolve(__dirname, '../../public/index.html'), 'utf8');

function openShell(languages: readonly string[] = ['en-US']) {
  const { window } = new JSDOM(html, {
    url: 'http://localhost/',
    runScripts: 'dangerously',
    beforeParse(win) {
      Object.defineProperty(win.navigator, 'languages', { value: languages, configurable: true });
      win.matchMedia = ((query: string) => ({
        matches: false, media: query, addEventListener() {}, removeEventListener() {},
      })) as unknown as typeof win.matchMedia;
    },
  });
  const document = window.document;
  // What the build appends to the page: the App's own script.
  const appScript = document.createElement('script');
  appScript.src = '/apps/ui/index.ts.bundle?platform=web';
  document.body.appendChild(appScript);
  return {
    window,
    document,
    failScript: () => appScript.dispatchEvent(new window.Event('error')),
    panel: () => document.getElementById('launch-load-failure'),
  };
}

describe('the launch screen when the App’s code fails to load', () => {
  it('stays quiet until the script itself fails, then says Happier couldn’t load with Try again', () => {
    const shell = openShell();
    expect(shell.panel()).toBeNull();
    shell.failScript();
    const panel = shell.panel();
    expect(panel?.getAttribute('role')).toBe('alert');
    expect(panel?.textContent).toContain(launchShellLoadFailureTranslations.en.title);
    const retry = panel?.querySelector('button');
    expect(retry?.textContent).toBe(launchShellLoadFailureTranslations.en.retry);
    // One failure shows one panel; a second failing request does not stack another.
    shell.failScript();
    expect(shell.document.querySelectorAll('#launch-load-failure')).toHaveLength(1);
  });

  it('speaks the device’s language by the app’s own rule', () => {
    const shell = openShell(['de-DE', 'en']);
    shell.failScript();
    expect(shell.panel()?.getAttribute('lang')).toBe('de');
    expect(shell.panel()?.textContent).toContain(launchShellLoadFailureTranslations.de.title);
  });

  it('says nothing once the app has taken over the screen', () => {
    const shell = openShell();
    // The launch curtain retires the shell's poster as the app draws its first screen (boot/launchCurtain.ts).
    shell.document.documentElement.classList.remove('launch-planet');
    shell.failScript();
    expect(shell.panel()).toBeNull();
  });
});
