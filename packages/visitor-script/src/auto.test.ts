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
  const window: Window & typeof globalThis = dom.window;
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

it.each(['pagehide', 'route change'] as const)('reports finished visit gaps through %s with the old assignment', async end => {
  const script = await buildScript();
  const answer = '/v1/deployments/environments/checkout/versions/answer';
  const files = '/v1/deployments/environments/checkout/versions/files/';
  const address = files + 'a'.repeat(64) + '.json';
  const otherAddress = files + 'b'.repeat(64) + '.json';
  const dom = new JSDOM(
    `<script src="/v1/analytics/script.js" data-key="pub_test" data-versions-url="${answer}" data-versions-consent="allowed"></script>
    <button id="direct">Save</button>
    <section id="section"><button id="nested" class="choice">Choose</button></section>
    <button id="other" class="choice">Other choice</button><button id="menu" hidden>Menu action</button>
    <button id="separate">Separate version action</button><button id="quiet">Visible but never pressed</button>`,
    { url: 'https://site.example.test/checkout', runScripts: 'outside-only' },
  );
  const window: Window & typeof globalThis = dom.window;
  // Chromium calls the window's own pagehide listeners in the order they were added, also those for capture.
  for (const method of ['addEventListener', 'removeEventListener'] as const) {
    const native = window[method].bind(window);
    window[method] = (type: string, listener: EventListenerOrEventListenerObject | null, options?: AddEventListenerOptions | boolean) => {
      if (listener) native(type, listener, type === 'pagehide' ? false : options);
    };
  }
  const version = { testId: 'checkout', round: 1, allocationRevision: 1, visitorId: 'visitor' };
  const events: Record<string, unknown>[] = [];
  const beacons: Record<string, unknown>[] = [];
  Object.defineProperty(window.navigator, 'sendBeacon', { value: (_url: string, body: string) => {
    beacons.push(...JSON.parse(body).events);
    return true;
  } });
  window.fetch = async (url: RequestInfo | URL, init?: RequestInit) => {
    const pathname = new URL(String(url), window.location.href).pathname;
    if (pathname === answer) {
      if (JSON.parse(String(init?.body)).path !== '/checkout') return Response.json({ versions: [] });
      return Response.json({ versions: [{ key: 'delivery', revision: 1, versionId: 'B',
        value: { kind: 'page', address: new URL(address, window.location.href).href },
        assignment: { ...version, versionId: 'B', untilMs: null } }, {
        key: 'other', revision: 1, versionId: 'original',
        value: { kind: 'page', address: new URL(otherAddress, window.location.href).href },
      }] });
    }
    if (pathname === address || pathname === otherAddress) {
      const target = (id: string) => ({ kind: 'id', id, matchCount: 1 });
      const press = (id: string) => ({ id, kind: 'press', name: id, targets: [target(id)] });
      const hide = (id: string) => ({ id, kind: 'hidden', hidden: true, target: target(id) });
      return Response.json(pathname === otherAddress
        ? { v: 1, paths: ['/checkout'], edits: [hide('separate'), hide('menu')], events: [
          { ...press('other'), name: 'alternative' },
          { ...press('nested'), name: 'both-hidden' },
        ] }
        : { v: 1, paths: ['/checkout'], edits: [hide('direct'), hide('section')], events: [
          { id: 'buy-button', kind: 'press', name: 'purchase', targets: [target('buy')] },
          press('direct'), press('nested'), press('menu'), press('separate'), press('quiet'), press('late'),
          { ...press('direct'), id: 'first-alternative', name: 'alternative' },
          { ...press('direct'), id: 'first-hidden', name: 'both-hidden' },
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
    await vi.waitFor(() => {
      expect(client.readVersionContext()).toEqual(expected);
      expect(window.document.querySelector('#separate')?.hasAttribute('hidden')).toBe(true);
    });
    const late = window.document.createElement('button');
    late.id = 'late';
    window.document.body.append(late);
    await Promise.resolve();
    late.remove();
    window.document.querySelector('#other')?.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    client.capture('checkout_clicked');
    await client.flush();
    expect(events).toContainEqual(expect.objectContaining({ name: 'checkout_clicked', versionContext: expected }));
    expect(events).toContainEqual(expect.objectContaining({ name: 'alternative', versionContext: expected }));
    expect.soft(events.filter(({ name }) => name === '$version_event_missing')).toEqual([]);

    if (end === 'route change') {
      window.history.pushState({}, '', '/thanks');
      await client.flush();
    }
    window.dispatchEvent(new window.PageTransitionEvent('pagehide'));
    const observations = (end === 'pagehide' ? beacons : events).filter(({ name }) => name === '$version_event_missing');
    expect(observations).toHaveLength(5);
    expect(observations).toEqual(expect.arrayContaining([
      ['buy-button', 'purchase'], ['direct', 'direct'], ['nested', 'nested'], ['separate', 'separate'],
    ].map(([ruleId, event]) => expect.objectContaining({
      versionContext: expected, properties: { ruleId, path: '/checkout', event },
    }))));
    expect(observations.filter(({ properties }) =>
      (properties as { event: string }).event === 'both-hidden')).toHaveLength(1);
    if (end === 'route change') expect(beacons).toEqual([]);

    window.history.pushState({}, '', '/checkout?again=1');
    await vi.waitFor(() => expect(client.readVersionContext()).toEqual(expected));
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
