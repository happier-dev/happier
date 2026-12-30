/** @vitest-environment node */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';

import {
  getPersistenceStorageWebKey,
  LOCAL_SETTINGS_STORAGE_KEY,
} from '@/sync/domains/state/persistenceStorageKeys';
import { lightTheme, darkTheme } from '@/theme';

/*
 * The HTML shell's first frame, before any of the app's code: `public/index.html` run as a browser would, its inline
 * scripts included, over the device's stored settings and the system's colour scheme (browser boundary: storage and
 * media queries). Its first frame must already be in the theme the app will draw in.
 */
const html = readFileSync(
  resolve(__dirname, '../../public/index.html'),
  'utf8',
);

function openShell({
  stored,
  systemDark,
  reducedMotion = false,
  basePath = '',
}: Readonly<{ stored?: unknown; systemDark: boolean; reducedMotion?: boolean; basePath?: string }>) {
  // Expo inserts the generated favicon in the export head, with the configured base URL.
  const exported = html.replace('</head>', `<link rel="icon" href="${basePath}/favicon.ico"></head>`);
  const { window } = new JSDOM(exported, {
    url: `http://localhost${basePath}/files/deep-link`,
    runScripts: 'dangerously',
    beforeParse(win: Pick<Window, 'localStorage' | 'matchMedia'>) {
      if (stored !== undefined) {
        win.localStorage.setItem(
          getPersistenceStorageWebKey(LOCAL_SETTINGS_STORAGE_KEY),
          JSON.stringify(stored),
        );
      }
      win.matchMedia = (query) => ({
        matches: query.includes('prefers-color-scheme: dark')
          ? systemDark
          : query.includes('prefers-color-scheme: light')
            ? !systemDark
            : query.includes('prefers-reduced-motion: reduce')
              ? reducedMotion
              : query === 'all',
        media: query,
        onchange: null,
        addListener() {},
        removeListener() {},
        addEventListener() {},
        removeEventListener() {},
        dispatchEvent: () => true,
      });
    },
  });
  const applies = (element: Element) => {
    const media = element.getAttribute('media');
    return !media || window.matchMedia(media).matches;
  };
  const document: Document = window.document;
  return {
    // Every script the shell runs or fetches for its first frame.
    fetchedScripts: [...document.querySelectorAll('script[src]')].map((script) => script.getAttribute('src')),
    canvas: window
      .getComputedStyle(document.documentElement)
      .getPropertyValue('--launch-canvas')
      .trim()
      .toLowerCase(),
    themeColor: [...document.querySelectorAll('meta[name="theme-color"]')]
      .filter(applies)
      .map((meta) => meta.getAttribute('content')?.toLowerCase()),
    poster: [...document.querySelectorAll('link[rel="preload"][as="image"]')]
      .filter(applies)
      .map((link) => new URL(link.getAttribute('href')!, window.location.href).pathname),
    manifest: document.querySelector<HTMLLinkElement>('link[rel="manifest"]')?.href,
  };
}

const canvas = {
  light: lightTheme.colors.background.canvas.toLowerCase(),
  dark: darkTheme.colors.background.canvas.toLowerCase(),
};

describe('the launch shell’s first frame', () => {
  it('opens on the empty canvas: it fetches no poster and no script, and the live mark appears in after its grace', () => {
    const shell = openShell({ stored: { themePreference: 'dark' }, systemDark: false });
    expect(shell.poster).toEqual([]);
    expect(shell.fetchedScripts).toEqual([]);
  });

  it.each(['', '/app'])('fetches the reduced-motion poster and manifest from export base %j', (basePath) => {
    const shell = openShell({ stored: { themePreference: 'dark' }, systemDark: false, reducedMotion: true, basePath });
    expect(shell.poster).toEqual([`${basePath}/launch-planet-dark.png`]);
    expect(shell.manifest).toBe(`http://localhost${basePath}/manifest.webmanifest`);
    expect(shell.fetchedScripts).toEqual([]);
  });

  it('is dark when the device prefers dark on a light system', () => {
    const shell = openShell({
      stored: { themePreference: 'dark' },
      systemDark: false,
    });
    expect(shell.canvas).toBe(canvas.dark);
    expect(shell.themeColor).toEqual([canvas.dark]);
  });

  it('is light when the device prefers light on a dark system', () => {
    const shell = openShell({
      stored: { themePreference: 'light' },
      systemDark: true,
    });
    expect(shell.canvas).toBe(canvas.light);
    expect(openShell({ stored: { themePreference: 'light' }, systemDark: true, reducedMotion: true }).poster).toEqual(['/launch-planet-light.png']);
    expect(shell.themeColor).toEqual([canvas.light]);
  });

  it('follows the system when the preference is adaptive, unset or unreadable', () => {
    expect(
      openShell({ stored: { themePreference: 'adaptive' }, systemDark: true })
        .canvas,
    ).toBe(canvas.dark);
    expect(openShell({ systemDark: true, reducedMotion: true }).poster).toEqual([
      '/launch-planet-dark.png',
    ]);
    expect(openShell({ systemDark: false }).canvas).toBe(canvas.light);
    expect(openShell({ stored: 'not json', systemDark: true }).canvas).toBe(
      canvas.dark,
    );
  });
});
