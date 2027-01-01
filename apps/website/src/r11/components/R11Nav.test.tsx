// @vitest-environment jsdom
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DISCORD_INVITE_URL } from '../../data/community';
import { LocaleProvider } from '../../i18n';
import { AGENT_ROSTER, agentHref } from '../agentRoster';
import { PLUS_PRICE } from '../data/cloudPlans';
import { STORE_KINDS, storeKindHref } from '../storeKinds';
import { R11Layout } from './R11Layout';
import { R11Nav } from './R11Nav';

it('prerenders every dropdown with its links, hidden until opened', () => {
  const html = renderToStaticMarkup(
    <LocaleProvider locale="en" path="/">
      <R11Layout>{null}</R11Layout>
    </LocaleProvider>,
  );
  const page = new DOMParser().parseFromString(html, 'text/html');
  const controls = page.querySelectorAll(
    'nav[aria-label="Primary"] [aria-controls]',
  );

  // Crawlers and no-JS readers get the menus' internal links in the initial HTML.
  expect(controls).toHaveLength(4);
  for (const control of controls) {
    const panel = page.getElementById(control.getAttribute('aria-controls')!);
    expect(control.getAttribute('aria-expanded')).toBe('false');
    expect(panel?.hidden).toBe(true);
    expect(panel?.querySelectorAll('a').length).toBeGreaterThan(0);
  }
  const hrefs = (id: string) =>
    [...page.querySelectorAll(`#${id} a`)].map((a) => a.getAttribute('href'));
  expect(hrefs('r11-agents-menu')).toEqual(
    expect.arrayContaining(AGENT_ROSTER.map(agentHref)),
  );
  expect(hrefs('r11-store-menu')).toEqual(
    expect.arrayContaining(STORE_KINDS.map((kind) => storeKindHref(kind.id))),
  );
  expect(
    page.querySelector('nav[aria-label="Primary"] a[href="/agents"]'),
  ).toBeTruthy();
  expect(
    page.querySelector('nav[aria-label="Primary"] a[href="/store"]'),
  ).toBeTruthy();
});

describe('R11 navigation', () => {
  type WorkerReply = { status: number; body: unknown };
  let alphaReply: WorkerReply;
  let starsReply: WorkerReply;
  let unsubscribeReply: number | 'offline' = 200;
  let root: ReturnType<typeof createRoot> | undefined;
  const confirmPosts: string[] = [];
  let confirmOffline = 0;
  const originalDecode = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'decode');
  const unsubscribePosts: { url: string; body: string }[] = [];
  const fetchMock = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/github/stars')
        return Response.json(starsReply.body, { status: starsReply.status });
      if (url.startsWith('/api/alpha/confirm?') && init?.method === 'POST') {
        if (confirmOffline-- > 0) throw new TypeError('Failed to fetch');
        confirmPosts.push(url);
        return new Response(null, { status: 200 });
      }
      if (url.startsWith('/api/alpha/unsubscribe?') && init?.method === 'POST') {
        unsubscribePosts.push({ url, body: String(init.body) });
        if (unsubscribeReply === 'offline') throw new TypeError('Failed to fetch');
        return new Response(null, { status: unsubscribeReply });
      }
      if (url === '/api/alpha/email' && init?.method === 'POST') {
        return new Response(JSON.stringify(alphaReply.body), {
          status: alphaReply.status,
          headers: { 'content-type': 'application/json' },
        });
      }
      throw new Error(`unexpected fetch ${url}`);
    },
  );

  beforeEach(() => {
    vi.stubEnv('VITE_ALPHA_GITHUB', '1');
    (
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    starsReply = { status: 503, body: { error: 'unavailable' } };
    fetchMock.mockClear();
    unsubscribeReply = 200;
    unsubscribePosts.length = 0;
    confirmPosts.length = 0;
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(async () => {
    await act(async () => root?.unmount());
    root = undefined;
    vi.restoreAllMocks();
    if (originalDecode) Object.defineProperty(HTMLImageElement.prototype, 'decode', originalDecode);
    else Reflect.deleteProperty(HTMLImageElement.prototype, 'decode');
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    window.localStorage.clear();
    window.history.replaceState(null, '', '/');
    document.body.innerHTML = '';
  });

  async function mountNav() {
    const container = document.createElement('div');
    document.body.append(container);
    const navRoot = root = createRoot(container);
    await act(async () =>
      navRoot.render(
        <LocaleProvider locale="en" path="/">
          <R11Nav plusPrice={PLUS_PRICE} storeLinks={[]} useCases={[]} />
        </LocaleProvider>,
      ),
    );
    return container;
  }

  it('moves focus into the mobile menu, skips collapsed links, and restores focus on Escape', async () => {
    // jsdom cannot decode images or rasterize the decorative menu icons.
    HTMLImageElement.prototype.decode = async () => {};
    vi.stubGlobal('Path2D', class Path2D { addPath() {} moveTo() {} lineTo() {} rect() {} roundRect() {} ellipse() {} arc() {} closePath() {} });
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:,');
    const noop = () => {};
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      setTransform: noop, clearRect: noop, drawImage: noop, beginPath: noop,
      moveTo: noop, arc: noop, fill: noop, fillRect: noop, stroke: noop,
      save: noop, restore: noop, translate: noop, createLinearGradient: () => ({ addColorStop: noop }),
      getImageData: (_x: number, _y: number, width: number, height: number) => ({
        data: new Uint8ClampedArray(width * height * 4),
      }),
    } as unknown as CanvasRenderingContext2D);
    await import('../engines/marks-r11.js');
    const container = await mountNav();
    const opener = container.querySelector<HTMLButtonElement>('[aria-label="Open menu"]')!;
    opener.focus();
    await act(async () => opener.click());
    const menu = container.querySelector<HTMLElement>('[aria-label="Menu"]')!;
    expect(document.activeElement).toBe(menu.querySelector('[aria-label="Close menu"]'));

    const groups = [...menu.querySelectorAll<HTMLButtonElement>('.navsheet__g h2 button')];
    for (const group of [groups[1], groups.find(button => button.textContent?.includes('Use cases'))!]) {
      const list = group.closest('section')!.querySelector('.navsheet__list')!;
      expect(list.hasAttribute('inert')).toBe(true);
      expect(group.getAttribute('aria-expanded')).toBe('false');
      await act(async () => group.click());
      expect(list.hasAttribute('inert')).toBe(false);
      expect(group.getAttribute('aria-expanded')).toBe('true');
    }

    const first = menu.querySelector<HTMLAnchorElement>('a[href]')!;
    const last = menu.querySelector<HTMLAnchorElement>('.navsheet__foot a')!;
    first.focus();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, cancelable: true }));
    expect(document.activeElement).toBe(last);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', cancelable: true }));
    expect(document.activeElement).toBe(first);
    await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    expect(container.querySelector('[aria-label="Menu"]')).toBeNull();
    expect(document.activeElement).toBe(opener);

    await act(async () => opener.click());
    await act(async () => container.querySelector<HTMLAnchorElement>('.navsheet__foot a')!.click());
    expect(document.activeElement).toBe(container.querySelector('input[type="email"]'));
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Close"]')!.click());
    expect(document.activeElement).toBe(opener);
  });

  it('confirms with the click in the email alone, and then celebrates', async () => {
    window.history.replaceState(null, '', '/?alpha=email-confirm&t=fixture#alpha');
    const container = await mountNav();
    expect(window.location.search).toBe('');
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(container.querySelector('#wl-title')?.textContent).toBe('You’re on the list.');
    });
    expect(confirmPosts).toEqual(['/api/alpha/confirm?t=fixture']);
    expect(document.activeElement?.textContent).toBe('Back to the website');
    await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    expect(container.querySelector('[aria-modal="true"]')).toBeNull();
    await act(async () => container.querySelector<HTMLAnchorElement>('.nav__cta')!.click());
    expect(container.querySelector('[aria-modal="true"] input[type="email"]')).toBeTruthy();
  });

  it('offers a button when the confirmation did not get through', async () => {
    window.history.replaceState(null, '', '/?alpha=email-confirm&t=fixture#alpha');
    confirmOffline = 1;
    const container = await mountNav();
    const again = await vi.waitFor(async () => {
      await act(async () => {});
      const button = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Confirm email');
      expect(button).toBeDefined();
      return button!;
    });
    await act(async () => again.click());
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(container.querySelector('#wl-title')?.textContent).toBe('You’re on the list.');
    });
  });

  it.each(['email-unsubscribed'])('focuses Close on arrival from %s', async (result) => {
    window.history.replaceState(null, '', `/?alpha=${result}`);
    const container = await mountNav();
    const modal = container.querySelector('[aria-modal="true"]')!;
    expect(document.activeElement).toBe(modal.querySelector('[aria-label="Close"]'));
  });

  it('shows the formatted star count from the same-origin Worker', async () => {
    starsReply = { status: 200, body: { stars: 1490 } };
    const container = await mountNav();
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/github/stars']);
    await vi.waitFor(async () => {
      await act(async () => {});
      const count = container.querySelector('[aria-label="Happier on GitHub, 1.5k stars"] .count');
      expect(count?.textContent).toBe('1.5k');
    });
  });

  it('keeps the GitHub link and hides the count when the Worker returns 503', async () => {
    const container = await mountNav();
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/github/stars']);
    const link = container.querySelector('[aria-label="Happier on GitHub"]');
    expect(link?.getAttribute('href')).toBe('https://github.com/happier-dev/happier');
    expect(link?.querySelector('.count')).toBeNull();
  });

  async function openDialog(container: HTMLElement) {
    await act(async () =>
      container.querySelector<HTMLAnchorElement>('.nav__cta')!.click(),
    );
    const dialog = container.querySelector<HTMLElement>(
      '[role="dialog"][aria-labelledby="wl-title"]',
    );
    expect(dialog).toBeTruthy();
    return dialog!;
  }

  async function submitEmail(dialog: HTMLElement, value: string) {
    const input = dialog.querySelector<HTMLInputElement>(
      'input[type="email"]',
    )!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value',
      )!.set!;
      setter.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      dialog.querySelector<HTMLFormElement>('form')!.requestSubmit();
    });
    // Wait for the Worker's reply to land: the button leaves "Sending…" (or the form goes away).
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(dialog.querySelector('form[aria-busy="true"]')).toBeNull();
    });
  }

  it('leaves GitHub out until its sign-in app is connected', async () => {
    vi.stubEnv('VITE_ALPHA_GITHUB', '');
    const dialog = await openDialog(await mountNav());
    expect(dialog.querySelector('a[href="/api/alpha/github"]')).toBeNull();
    expect(dialog.querySelector('a[href="/api/alpha/discord"]')).not.toBeNull();
  });

  it('offers email, GitHub and Discord', async () => {
    const dialog = await openDialog(await mountNav());
    expect(dialog.querySelector('input[type="email"]')).toBeTruthy();
    expect(dialog.querySelector('a[href="/api/alpha/github"]')?.textContent).toMatch(/Join with GitHub/);
    expect(
      dialog.querySelector('a[href="/api/alpha/discord"]')?.textContent,
    ).toMatch(/Join with Discord/);
    expect(dialog.querySelector('a[href="/download"]')?.textContent).toMatch(
      /Use 0\.2 today/,
    );
  });

  it('sends the email to the Worker and asks the person to confirm it, saving nothing locally', async () => {
    alphaReply = { status: 200, body: { state: 'confirm_sent' } };
    const dialog = await openDialog(await mountNav());
    await submitEmail(dialog, '  ada@example.dev ');

    const call = fetchMock.mock.calls.find(
      ([url]) => url === '/api/alpha/email',
    );
    expect(call).toBeTruthy();
    expect(JSON.parse(String(call![1]!.body))).toEqual({
      email: 'ada@example.dev',
      website: '',
    });
    expect(dialog.textContent).toMatch(/Check your inbox/);
    expect(dialog.textContent).toContain('ada@example.dev');
    expect(dialog.textContent).not.toMatch(/on the list\./i);
    expect(window.localStorage.length).toBe(0);
  });

  it('shows the typed refusal from the Worker and keeps the form', async () => {
    alphaReply = { status: 429, body: { error: 'rate_limited' } };
    const dialog = await openDialog(await mountNav());
    await submitEmail(dialog, 'ada@example.dev');

    expect(dialog.querySelector('[role="alert"]')?.textContent).toMatch(
      /Too many tries/,
    );
    expect(
      dialog.querySelector<HTMLInputElement>('input[type="email"]')?.value,
    ).toBe('ada@example.dev');
    expect(dialog.textContent).not.toMatch(/Check your inbox/);
  });

  it('never calls the Worker for an address that cannot be valid', async () => {
    const dialog = await openDialog(await mountNav());
    await submitEmail(dialog, 'not-an-email');

    expect(
      fetchMock.mock.calls.some(([url]) => url === '/api/alpha/email'),
    ).toBe(false);
    expect(dialog.querySelector('[role="alert"]')?.textContent).toMatch(
      /valid email/,
    );
  });

  it.each([
    ['confirmed', /You’re on the list/, false],
    ['unsubscribed', /Unsubscribed/, false],
    ['expired', /Confirmation link expired/, true],
    ['invalid', /This email link is invalid/, true],
    ['unavailable', /Email links are unavailable/, true],
  ])('shows the %s email-link result and cleans the URL', async (state, title, retry) => {
    window.history.replaceState(null, '', `/?alpha=email-${state}&ref=x#alpha`);
    const container = await mountNav();
    const dialog = container.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog?.querySelector('#wl-title')?.textContent).toMatch(title);
    expect(Boolean(dialog?.querySelector('input[type="email"]'))).toBe(retry);
    expect(window.location.search).toBe('?ref=x');
    expect(window.location.hash).toBe('');
  });

  it('opens on the Discord return, shows the joined state and cleans the URL', async () => {
    window.history.replaceState(null, '', '/?alpha=discord-joined&ref=x#alpha');
    const container = await mountNav();
    const dialog = container.querySelector<HTMLElement>(
      '[role="dialog"][aria-labelledby="wl-title"]',
    );

    expect(dialog?.textContent).toMatch(/You’re in/);
    expect(
      dialog?.querySelector(`a[href="${DISCORD_INVITE_URL}"]`)?.textContent,
    ).toMatch(/Open Discord/);
    expect(window.location.search).toBe('?ref=x');
    expect(window.location.hash).toBe('');
    await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    await act(async () => container.querySelector<HTMLAnchorElement>('.nav__cta')!.click());
    expect(container.querySelector(`[aria-modal="true"] a[href="${DISCORD_INVITE_URL}"]`)).toBeTruthy();
  });

  it('opens the GitHub success state with Discord as the next step', async () => {
    window.history.replaceState(null, '', '/?alpha=github-joined&ref=x#alpha');
    const container = await mountNav();
    const dialog = container.querySelector('[role="dialog"]');

    expect(dialog?.querySelector('#wl-title')?.textContent).toMatch(/You’re on the list/);
    expect(dialog?.querySelector('input[type="email"]')).toBeNull();
    expect(dialog?.querySelector('a[href="/api/alpha/github"]')).toBeNull();
    expect(dialog?.querySelector('a[href="/api/alpha/discord"]')?.textContent).toMatch(/Join with Discord/);
    expect(window.location.search).toBe('?ref=x');
    expect(window.location.hash).toBe('');
  });

  it('shows a failed Discord return with a way to try again', async () => {
    window.history.replaceState(null, '', '/?alpha=discord-access_denied#alpha');
    const container = await mountNav();
    const dialog = container.querySelector<HTMLElement>(
      '[role="dialog"][aria-labelledby="wl-title"]',
    )!;

    expect(dialog.querySelector('[role="alert"]')?.textContent).toMatch(
      /cancelled/,
    );
    expect(
      dialog.querySelector('a[href="/api/alpha/discord"]')?.textContent,
    ).toMatch(/Try Discord again/);
    expect(window.location.search).toBe('');
  });

  async function openUnsubscribeStep() {
    const token = 'c0ffee00-0000-4000-8000-000000000001.unsubscribe.0.sig_-';
    window.history.replaceState(null, '', `/?alpha=email-unsubscribe&t=${token}&ref=x#alpha`);
    const container = await mountNav();
    const dialog = container.querySelector<HTMLElement>('[role="dialog"][aria-labelledby="wl-title"]')!;
    return { token, dialog };
  }

  async function pressUnsubscribe(dialog: HTMLElement) {
    await act(async () => dialog.querySelector<HTMLButtonElement>('.wl-primary')!.click());
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(dialog.querySelector('[aria-busy="true"]')).toBeNull();
    });
  }

  it('asks before unsubscribing, keeps the link token out of the URL, then posts the one-click form', async () => {
    const { token, dialog } = await openUnsubscribeStep();
    expect(dialog.querySelector('#wl-title')?.textContent).toMatch(/Leave the Alpha list/);
    expect(dialog.querySelector('input[type="email"]')).toBeNull();
    expect(window.location.search).toBe('?ref=x');
    expect(window.location.hash).toBe('');
    expect(unsubscribePosts).toEqual([]);
    const button = dialog.querySelector<HTMLButtonElement>('.wl-primary');
    expect(button?.textContent).toMatch(/Unsubscribe/);
    expect(document.activeElement).toBe(button);

    await pressUnsubscribe(dialog);
    expect(unsubscribePosts).toEqual([{
      url: `/api/alpha/unsubscribe?t=${encodeURIComponent(token)}`,
      body: 'List-Unsubscribe=One-Click',
    }]);
    expect(dialog.querySelector('#wl-title')?.textContent).toMatch(/^Unsubscribed/);
    expect(dialog.querySelector('.wl-primary')).toBeNull();
  });

  it.each([
    [400, /This email link is invalid/],
    [503, /Email links are unavailable/],
  ])('shows the Worker result when the unsubscribe post returns %s', async (status, title) => {
    unsubscribeReply = status;
    const { dialog } = await openUnsubscribeStep();
    await pressUnsubscribe(dialog);
    expect(dialog.querySelector('#wl-title')?.textContent).toMatch(title);
  });

  it('keeps the unsubscribe step with a retry when happier.dev cannot be reached', async () => {
    unsubscribeReply = 'offline';
    const { dialog } = await openUnsubscribeStep();
    await pressUnsubscribe(dialog);
    expect(dialog.querySelector('[role="alert"]')?.textContent).toMatch(/Couldn’t reach happier.dev/);
    expect(dialog.querySelector('.wl-primary')?.textContent).toMatch(/Unsubscribe/);
  });
});
