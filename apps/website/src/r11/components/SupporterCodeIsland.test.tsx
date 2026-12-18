// @vitest-environment jsdom

import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';

import { SupporterCodeV1Schema } from '../../../../../packages/protocol/src/plans/supporterV1';
import { mountSupporterCheckout, SUPPORTER_CODE_STORAGE_KEY } from '../engines/supporterCheckout';
import {
  SUPPORTER_CODE_PATTERN,
  SupporterCodeIsland,
} from './SupporterCodeIsland';

const VALID = '0123456789abcdef0123456789abcdef';
const CHECKOUT_ID = 'c6260ca3-e2f4-4d02-9d09-66e36196db10';

async function mountWith(stored: string | null | undefined, search = `?checkout_id=${CHECKOUT_ID}`) {
  window.history.replaceState(null, '', `/thanks${search}`);
  if (stored === null)
    window.sessionStorage.removeItem(SUPPORTER_CODE_STORAGE_KEY);
  else if (stored !== undefined) window.sessionStorage.setItem(SUPPORTER_CODE_STORAGE_KEY, stored);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(<SupporterCodeIsland />));
  return { container, unmount: () => act(() => root.unmount()) };
}

afterEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  document.body.innerHTML = '';
});

describe('/thanks supporter code', () => {
  it('accepts exactly what the protocol schema accepts', () => {
    for (const candidate of [
      VALID,
      VALID.toUpperCase(),
      VALID.slice(1),
      `${VALID}0`,
      'hs_7Kq2xR9mVb3tLpW8',
      '',
    ]) {
      expect(SUPPORTER_CODE_PATTERN.test(candidate), candidate).toBe(
        SupporterCodeV1Schema.safeParse(candidate).success,
      );
    }
  });

  it('shows the stored code and hands it to the app only through the happier:// link', async () => {
    const { container, unmount } = await mountWith(VALID);
    expect(container.querySelector('code')?.textContent).toBe(VALID);
    const links = [...container.querySelectorAll('a[href^="happier:"]')].map(
      (a) => a.getAttribute('href') ?? '',
    );
    expect(links).toEqual([`happier://settings/plan?supporterCode=${VALID}`]);
    await unmount();
  });

  it.each(['', '?checkout_id=cancelled', `?checkout_id=${CHECKOUT_ID}&checkout_id=${CHECKOUT_ID}`])(
    'does not hand off a code without one valid checkout identifier (%s)',
    async (search) => {
      const { container, unmount } = await mountWith(VALID, search);
      expect(container.querySelector('code')).toBeNull();
      expect(container.querySelector('a[href^="happier:"]')).toBeNull();
      await unmount();
    },
  );

  it('ignores a legacy code shared across tabs even on a Polar return', async () => {
    window.localStorage.setItem(SUPPORTER_CODE_STORAGE_KEY, VALID);
    const { container, unmount } = await mountWith(null);
    expect(container.querySelector('code')).toBeNull();
    expect(container.querySelector('a[href^="happier:"]')).toBeNull();
    await unmount();
  });

  it('keeps the tab-owned code available after reading an uncorrelated checkout return', async () => {
    const form = document.createElement('form');
    form.innerHTML = '<button type="submit" data-polar-checkout="https://buy.polar.sh/fixture-once">Buy</button>';
    document.body.append(form);
    const destinations: string[] = [];
    const unbind = mountSupporterCheckout(form, (url) => destinations.push(url));
    form.dispatchEvent(new SubmitEvent('submit', { cancelable: true, submitter: form.querySelector('button') }));
    unbind();
    const code = new URL(destinations[0]!).searchParams.get('reference_id');
    expect(code).toMatch(SUPPORTER_CODE_PATTERN);

    const thanks = await mountWith(undefined);
    expect(thanks.container.querySelector('code')?.textContent).toBe(code);
    await thanks.unmount();
    // Rendering a candidate cannot consume the tab's recovery state. Happier verifies the purchase on Apply.
    expect(window.sessionStorage.getItem(SUPPORTER_CODE_STORAGE_KEY)).toBe(code);
    expect(window.sessionStorage.length).toBe(1);

    const realReturn = await mountWith(undefined, '?checkout_id=7d1e0f52-3a4b-4c5d-8e9f-0a1b2c3d4e5f');
    expect(realReturn.container.querySelector('code')?.textContent).toBe(code);
    await realReturn.unmount();
  });

  it('recovers legacy tab codes independently of the return ID', async () => {
    const newerCode = '11111111111111111111111111111111';
    const actualReturn = '?checkout_id=7d1e0f52-3a4b-4c5d-8e9f-0a1b2c3d4e5f';
    window.sessionStorage.setItem(`${SUPPORTER_CODE_STORAGE_KEY}:${CHECKOUT_ID}`, VALID);
    window.sessionStorage.setItem(`${SUPPORTER_CODE_STORAGE_KEY}:duplicate`, newerCode);
    window.sessionStorage.setItem(`${SUPPORTER_CODE_STORAGE_KEY}:invalid`, 'invalid');

    for (const search of [actualReturn, `?checkout_id=${CHECKOUT_ID}`]) {
      const page = await mountWith(newerCode, search);
      expect([...page.container.querySelectorAll('code')].map((code) => code.textContent)).toEqual([newerCode, VALID]);
      await page.unmount();
    }
  });

  it.each([
    ['first checkout returns first', 0],
    ['second checkout returns first', 1],
  ])('keeps both codes when two checkouts start before either returns (%s)', async (_case, firstReturn) => {
    const form = document.createElement('form');
    form.innerHTML = '<button type="submit" data-polar-checkout="https://buy.polar.sh/fixture-once">Buy</button>';
    document.body.append(form);
    const destinations: string[] = [];
    mountSupporterCheckout(form, (url) => destinations.push(url));
    const launch = () => form.dispatchEvent(new SubmitEvent('submit', { cancelable: true, submitter: form.querySelector('button') }));
    launch();
    launch();
    const codes = destinations.map((url) => new URL(url).searchParams.get('reference_id')!);
    expect(new Set(codes).size).toBe(2);

    // Polar's return carries only the checkout ID, so the page can't tell which launch it was.
    // Every code this tab started stays reachable, newest first, each with its own app handoff.
    const checkoutIds = [CHECKOUT_ID, '7d1e0f52-3a4b-4c5d-8e9f-0a1b2c3d4e5f'];
    for (const checkoutId of [checkoutIds[firstReturn]!, checkoutIds[1 - firstReturn]!]) {
      const page = await mountWith(undefined, `?checkout_id=${checkoutId}`);
      expect([...page.container.querySelectorAll('code')].map((code) => code.textContent)).toEqual([codes[1], codes[0]]);
      expect([...page.container.querySelectorAll('a[href^="happier:"]')].map((a) => a.getAttribute('href'))).toEqual(
        [codes[1]!, codes[0]!].map((code) => `happier://settings/plan?supporterCode=${code}`),
      );
      await page.unmount();
    }
  });

  it('never shows a stored value the app would reject, and offers the support inbox instead of an app link', async () => {
    const { container, unmount } = await mountWith('not-a-supporter-code');
    expect(container.querySelector('code')).toBeNull();
    const links = [...container.querySelectorAll('a')].map((a) => a.getAttribute('href'));
    expect(links).toEqual(['mailto:hello@happier.dev']);
    await unmount();
  });
});
