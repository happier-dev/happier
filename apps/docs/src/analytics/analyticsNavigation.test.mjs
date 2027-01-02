import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { transformSync } from 'esbuild';
import { JSDOM } from 'jsdom';
import { Fragment, act, createElement } from 'react';
import { createRoot } from 'react-dom/client';

test('captures restored docs pages only while analytics are on', async t => {
  const { window } = new JSDOM('<div id="root"></div>', { url: 'https://docs.example.test/first' });
  const globals = {
    window,
    document: window.document,
    IS_REACT_ACT_ENVIRONMENT: true,
    docsAnalyticsPath: () => window.location.pathname,
  };
  const captures = [];
  let started = 0;
  let release;
  globals.docsAnalyticsPostHog = new Promise(resolve => {
    // Like the real client: a dropped event is not sent, and an undefined setting changes nothing.
    let beforeSend = [];
    release = () => resolve({
      init() { started += 1; },
      register() {},
      capture(event) {
        if ([beforeSend].flat().some(hook => hook(event) === null)) return;
        captures.push([event, window.location.pathname]);
      },
      set_config({ before_send }) { if (before_send !== undefined) beforeSend = before_send; },
    });
  });
  const restore = Object.entries(globals).map(([name, value]) => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    return () => descriptor ? Object.defineProperty(globalThis, name, descriptor) : Reflect.deleteProperty(globalThis, name);
  });
  const key = process.env.NEXT_PUBLIC_POSTHOG_KEY;
  process.env.NEXT_PUBLIC_POSTHOG_KEY = 'phc_test';
  const clientUrl = new URL('./client.tsx', import.meta.url).href;
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === 'next/navigation') {
        return next('data:text/javascript,export const usePathname = globalThis.docsAnalyticsPath', context);
      }
      if (specifier === 'posthog-js') {
        return next('data:text/javascript,export default await globalThis.docsAnalyticsPostHog', context);
      }
      if (context.parentURL === clientUrl && specifier === './analytics') {
        return next('./analytics.ts', context);
      }
      return next(specifier, context);
    },
    load(url, context, next) {
      if (url !== clientUrl) return next(url, context);
      const { code } = transformSync(readFileSync(new URL(url), 'utf8'), { loader: 'tsx', jsx: 'automatic' });
      return { format: 'module', source: code, shortCircuit: true };
    },
  });
  t.after(() => {
    hooks.deregister();
    if (key === undefined) delete process.env.NEXT_PUBLIC_POSTHOG_KEY;
    else process.env.NEXT_PUBLIC_POSTHOG_KEY = key;
    for (const reset of restore) reset();
    window.close();
  });

  const { Analytics, AnalyticsNotice } = await import('./client.tsx');
  const root = createRoot(window.document.getElementById('root'));
  const render = async () => act(async () => root.render(createElement(
    Fragment, null, createElement(Analytics), createElement(AnalyticsNotice),
  )));
  const toggle = async () => act(async () => window.document.querySelector('button').click());
  try {
    await render();
    window.history.pushState(null, '', '/destination');
    await render();
    assert.deepEqual(captures, []);

    const analytics = await import('./analytics.ts');
    const active = new Promise(resolve => {
      const unsubscribe = analytics.subscribeAnalyticsStatus(() => {
        if (analytics.getAnalyticsStatus() !== 'active') return;
        unsubscribe();
        resolve();
      });
    });
    await act(async () => { release(); await active; });
    assert.equal(started, 1);
    assert.deepEqual(captures, [['$pageview', '/destination']]);

    const show = async (persisted) => act(async () => {
      window.dispatchEvent(new window.PageTransitionEvent('pageshow', { persisted }));
    });
    await show(false);
    assert.deepEqual(captures, [['$pageview', '/destination']]);
    await show(true);
    assert.deepEqual(captures, [['$pageview', '/destination'], ['$pageview', '/destination']]);

    await toggle();
    await show(true);
    window.history.pushState(null, '', '/private');
    await render();
    await toggle();
    window.history.pushState(null, '', '/next');
    await render();
    assert.equal(started, 1);
    assert.deepEqual(captures, [['$pageview', '/destination'], ['$pageview', '/destination'], ['$pageview', '/next']]);

    const iframe = window.document.createElement('iframe');
    window.document.body.append(iframe);
    const sibling = iframe.contentWindow;
    const changeFromSibling = async change => act(async () => {
      const delivered = new Promise(resolve => window.addEventListener('storage', resolve, { once: true }));
      change();
      await delivered;
    });
    captures.length = 0;
    await changeFromSibling(() => sibling.localStorage.setItem('happier:analytics', 'off'));
    window.history.pushState(null, '', '/neighbor-off');
    await render();
    await show(true);
    await changeFromSibling(() => sibling.localStorage.removeItem('happier:analytics'));
    window.history.pushState(null, '', '/neighbor-allowed');
    await render();
    assert.deepEqual(captures.filter(([, path]) => path === '/neighbor-off'), []);
    assert.deepEqual(captures.at(-1), ['$pageview', '/neighbor-allowed']);

    // This browser still allows reads, but cannot save a new choice.
    const storage = Object.getPrototypeOf(window.localStorage);
    let refusedWrites = 0;
    t.mock.method(storage, 'setItem', () => {
      refusedWrites += 1;
      throw new window.DOMException('Storage quota reached', 'QuotaExceededError');
    });
    captures.length = 0;
    await toggle();
    assert.equal(refusedWrites, 1);
    assert.equal(window.localStorage.getItem('happier:analytics'), null);
    window.history.pushState(null, '', '/off');
    await render();
    assert.deepEqual(captures, [], 'Off stops capture on the next client-side route');

    const back = new Promise(resolve => window.addEventListener('popstate', resolve, { once: true }));
    window.history.back();
    await back;
    await show(true);
    assert.deepEqual(captures, [], 'Back must not resume capture after the browser refused to save Off');

    await toggle();
    window.history.pushState(null, '', '/on-again');
    await render();
    assert.deepEqual(captures, [['$pageview', '/on-again']]);
  } finally {
    await act(async () => root.unmount());
  }
});
