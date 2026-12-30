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
    beforeParse(win: Window) {
      Object.defineProperty(win.navigator, 'languages', { value: languages, configurable: true });
      win.matchMedia = ((query: string) => ({
        matches: false, media: query, addEventListener() {}, removeEventListener() {},
      })) as unknown as typeof win.matchMedia;
    },
  });
  const document = window.document;
  // What the build appends to the page: the App's own entry script, deferred (Expo dev and export alike).
  const appScript = document.createElement('script');
  appScript.src = '/apps/ui/index.ts.bundle?platform=web';
  appScript.defer = true;
  document.body.appendChild(appScript);
  const failing = (src: string) => {
    const script = document.createElement('script');
    script.src = src;
    document.body.appendChild(script);
    script.dispatchEvent(new window.Event('error'));
  };
  return {
    window,
    document,
    failScript: () => appScript.dispatchEvent(new window.Event('error')),
    throwInEntry: () => window.dispatchEvent(new window.ErrorEvent('error', {
      error: new Error('module init failed'), filename: appScript.src, message: 'module init failed',
    })),
    failForeignScript: () => failing('https://extension.example/inject.js'),
    failOptionalChunk: () => failing('/apps/ui/chunk-123.bundle'),
    harmlessNotice: () => window.dispatchEvent(new window.ErrorEvent('error', {
      message: 'ResizeObserver loop completed with undelivered notifications.',
    })),
    appTakesOver: () => document.documentElement.classList.remove('launch-planet'),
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
    expect(shell.panel()?.querySelector('h1')?.textContent).toBe('Happier konnte nicht starten');
    expect(shell.panel()?.querySelector('button')?.textContent).toBe('Erneut versuchen');
  });

  it('shows the panel when the entry script throws before the App mounts', () => {
    const shell = openShell();
    shell.throwInEntry();
    expect(shell.panel()).not.toBeNull();
  });

  it('ignores harmless errors: a browser notice, a foreign script, an optional chunk (VC p343)', () => {
    const shell = openShell();
    shell.harmlessNotice();
    shell.failForeignScript();
    shell.failOptionalChunk();
    expect(shell.panel()).toBeNull();
  });

  it('removes the panel and stops listening once the App takes over', async () => {
    const shell = openShell();
    shell.failScript();
    expect(shell.panel()).not.toBeNull();
    // The launch curtain retires the shell's poster as the App draws its first screen (boot/launchCurtain.ts).
    shell.appTakesOver();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(shell.panel()).toBeNull();
    shell.failScript();
    shell.throwInEntry();
    expect(shell.panel()).toBeNull();
  });
});
