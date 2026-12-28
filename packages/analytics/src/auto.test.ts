import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import { expect, it } from 'vitest';

it('counts Back and Forward restorations once each without repeating campaign attribution', async () => {
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL('./auto.ts', import.meta.url))],
    bundle: true,
    platform: 'browser',
    format: 'iife',
    write: false,
  });
  const events: Record<string, unknown>[] = [];

  function open(path: string) {
    const dom = new JSDOM('<script src="/v1/analytics/script.js" data-key="pub_test"></script>', {
      url: `https://site.example.test${path}`,
      referrer: 'https://referrer.example.test/entry',
      runScripts: 'outside-only',
    });
    const { window } = dom;
    window.fetch = async (_url, init) => {
      events.push(...JSON.parse(String(init?.body)).events);
      return new Response();
    };
    Object.defineProperty(window.document, 'currentScript', { value: window.document.querySelector('script') });
    window.eval(outputFiles[0].text);
    return { window, client: window.happierAnalytics! };
  }

  function show(window: ReturnType<typeof open>['window'], persisted: boolean) {
    window.dispatchEvent(new window.PageTransitionEvent('pageshow', { persisted }));
    window.dispatchEvent(new window.PopStateEvent('popstate', { state: {} }));
  }

  const a = open('/a?utm_source=first');
  const b = open('/b?utm_source=second');
  try {
    show(a.window, false);
    await a.client.flush();
    show(b.window, false);
    await b.client.flush();
    show(a.window, true);
    await a.client.flush();
    show(b.window, true);
    await b.client.flush();

    a.client.optOut();
    show(a.window, true);
    a.client.optIn();
    await a.client.flush();

    expect(events).toHaveLength(4);
    expect(events.map(({ name, path, utm_source, referrer, properties }) => ({ name, path, utm_source, referrer, properties }))).toEqual([
      { name: '$pageview', path: '/a', utm_source: 'first', referrer: 'referrer.example.test', properties: undefined },
      { name: '$pageview', path: '/b', utm_source: 'second', referrer: 'referrer.example.test', properties: undefined },
      { name: '$pageview', path: '/a', utm_source: undefined, referrer: undefined, properties: { navigationType: 'spa' } },
      { name: '$pageview', path: '/b', utm_source: undefined, referrer: undefined, properties: { navigationType: 'spa' } },
    ]);
  } finally {
    for (const { client, window } of [a, b]) {
      client.dispose();
      window.close();
    }
  }
});
