import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import { expect, it, vi } from 'vitest';
import { deriveEventsUrl } from './auto.js';

async function buildScript() {
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL('./auto.ts', import.meta.url))],
    bundle: true,
    conditions: ['happier-source'],
    platform: 'browser',
    format: 'iife',
    write: false,
  });
  return outputFiles[0].text;
}

function open(path: string, script: string, events: Record<string, unknown>[]) {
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
  window.eval(script);
  return { window, client: window.happierAnalytics! };
}

it('derives the collector URL and captures initial and SPA pageviews', async () => {
  expect(deriveEventsUrl('https://t.acme.dev/v1/analytics/script.js')).toBe('https://t.acme.dev/v1/analytics/events');
  expect(deriveEventsUrl('https://api.happier.dev/v1/hosted/analytics/script.js')).toBe('https://api.happier.dev/v1/hosted/analytics/events');
  expect(deriveEventsUrl('https://t.acme.dev/other.js')).toBeUndefined();

  const script = await buildScript();
  const events: Record<string, unknown>[] = [];
  const { window, client } = open('/landing?utm_source=newsletter&utm_campaign=launch&token=secret', script, events);
  try {
    window.history.pushState({}, '', '/pricing?utm_source=ignored');
    await client.flush();
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      name: '$pageview',
      path: '/landing',
      utm_source: 'newsletter',
      utm_campaign: 'launch',
      referrer: 'referrer.example.test',
    });
    expect(events[1]).toMatchObject({
      name: '$pageview',
      path: '/pricing',
      properties: expect.objectContaining({ navigationType: 'spa' }),
    });
    expect(events[1]?.referrer).toBeUndefined();
  } finally {
    client.dispose();
    window.close();
  }
});

it('hands the current assignment to the app from the installed tag until tracking is withdrawn', async () => {
  const script = await buildScript();
  const answer = '/v1/deployments/environments/checkout/versions/answer';
  const address = '/v1/deployments/environments/checkout/versions/files/' + 'a'.repeat(64) + '.json';
  const dom = new JSDOM(
    `<script src="/v1/analytics/script.js" data-key="pub_test" data-versions-url="${answer}" data-versions-consent="allowed"></script>
    <button id="direct">Save</button>
    <section id="section"><button id="nested" class="choice">Choose</button></section>
    <button id="other" class="choice">Other choice</button><button id="menu" hidden>Menu action</button>
    <button id="separate">Separate version action</button>`,
    { url: 'https://site.example.test/checkout', runScripts: 'outside-only' },
  );
  const { window } = dom;
  const version = { testId: 'checkout', round: 1, allocationRevision: 1, visitorId: 'visitor' };
  const events: Record<string, unknown>[] = [];
  window.fetch = async (url: RequestInfo | URL, init?: RequestInit) => {
    const pathname = new URL(String(url), window.location.href).pathname;
    if (pathname === answer) {
      return Response.json({ versions: [{ key: 'delivery', revision: 1, versionId: 'B',
        value: { kind: 'page', address: new URL(address, window.location.href).href },
        assignment: { ...version, versionId: 'B', untilMs: null } }, {
        key: 'other', revision: 1, versionId: 'original',
        value: { kind: 'page', address: new URL(address + '?other', window.location.href).href },
      }] });
    }
    if (pathname === address) {
      const target = (id: string) => ({ kind: 'id', id, matchCount: 1 });
      const press = (id: string) => ({ id, kind: 'press', name: id, targets: [target(id)] });
      const hide = (id: string) => ({ id, kind: 'hidden', hidden: true, target: target(id) });
      return Response.json(new URL(String(url), window.location.href).search
        ? { v: 1, paths: ['/checkout'], edits: [hide('separate')], events: [] }
        : { v: 1, paths: ['/checkout'], edits: [hide('direct'), hide('section')], events: [
          { id: 'buy-button', kind: 'press', name: 'purchase', targets: [target('buy')] },
          press('direct'), press('nested'), press('menu'), press('separate'),
          { id: 'choice', kind: 'press', name: 'choice', targets: [{ kind: 'selector', selector: '.choice', matchCount: 2 }] },
        ] });
    }
    events.push(...JSON.parse(String(init?.body)).events);
    return new Response();
  };
  Object.defineProperty(window.document, 'currentScript', { value: window.document.querySelector('script') });
  window.eval(script);
  const client = window.happierAnalytics!;
  try {
    expect(typeof client.readVersionContext).toBe('function');
    const expected = [
      { kind: 'test', ...version, version: 'B' },
      { kind: 'flag', key: 'other', revision: 1, version: 'original' },
    ];
    await vi.waitFor(() => expect(client.readVersionContext()).toEqual(expected));
    client.capture('checkout_clicked');
    await client.flush();
    expect(events).toContainEqual(expect.objectContaining({ name: 'checkout_clicked', versionContext: expected }));
    const observations = events.filter(({ name }) => name === '$version_event_missing');
    expect(observations.map(({ properties }) => properties)).toEqual([
      { ruleId: 'buy-button', path: '/checkout', event: 'purchase' },
      { ruleId: 'direct', path: '/checkout', event: 'direct' },
      { ruleId: 'nested', path: '/checkout', event: 'nested' },
    ]);
    const [missing] = observations;
    expect(missing).toMatchObject({ versionContext: expected, properties: { ruleId: 'buy-button', path: '/checkout' } });
    expect(missing?.properties).toMatchObject({ event: 'purchase' });
    client.optOut();
    expect(client.readVersionContext()).toBeUndefined();
  } finally {
    client.dispose();
    window.close();
  }
});

it('counts Back and Forward restorations once each without repeating campaign attribution', async () => {
  const script = await buildScript();
  const events: Record<string, unknown>[] = [];

  function show(window: ReturnType<typeof open>['window'], persisted: boolean) {
    window.dispatchEvent(new window.PageTransitionEvent('pageshow', { persisted }));
    window.dispatchEvent(new window.PopStateEvent('popstate', { state: {} }));
  }

  const a = open('/a?utm_source=first', script, events);
  const b = open('/b?utm_source=second', script, events);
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

it('releases browser navigation on dispose and sends only from the restarted client', async () => {
  const script = await buildScript();
  const events: Record<string, unknown>[] = [];
  const { window, client } = open('/initial', script, events);
  const wrappedPush = window.history.pushState;
  const hostPush: History['pushState'] = function (...args) {
    return wrappedPush.apply(window.history, args);
  };
  window.history.pushState = hostPush;

  try {
    await client.flush();
    events.length = 0;
    client.dispose();

    window.history.pushState({}, '', '/disposed');
    window.history.replaceState({}, '', '/replaced');
    window.dispatchEvent(new window.PopStateEvent('popstate'));
    window.dispatchEvent(new window.PageTransitionEvent('pageshow', { persisted: true }));
    await client.flush();
    expect(events).toEqual([]);
    expect(window.history.pushState).toBe(hostPush);
    expect(window.history.replaceState).toBe(window.History.prototype.replaceState);

    window.eval(script);
    const restarted = window.happierAnalytics!;
    await restarted.flush();
    events.length = 0;

    restarted.optOut();
    window.history.pushState({}, '', '/off');
    window.dispatchEvent(new window.PageTransitionEvent('pageshow', { persisted: true }));
    await Promise.all([client.flush(), restarted.flush()]);
    expect(events).toEqual([]);

    restarted.optIn();
    window.history.pushState({}, '', '/on');
    await Promise.all([client.flush(), restarted.flush()]);
    expect(events.map(({ name, path }) => [name, path])).toEqual([['$pageview', '/on']]);

    window.eval(script);
    const replacement = window.happierAnalytics!;
    await replacement.flush();
    events.length = 0;
    window.history.pushState({}, '', '/replacement');
    await Promise.all([client.flush(), restarted.flush(), replacement.flush()]);
    expect(events.map(({ name, path }) => [name, path])).toEqual([['$pageview', '/replacement']]);

    replacement.dispose();
    expect(window.history.pushState).toBe(hostPush);
  } finally {
    window.happierAnalytics?.dispose();
    client.dispose();
    window.close();
  }
});
