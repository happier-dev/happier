// @vitest-environment jsdom

import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { LocaleProvider } from '../i18n';
import { PlansPage } from '../pages/PlansPage';
import { WEB_APP_URL } from './downloads';
import { mountSupporterCheckout, SUPPORTER_CODE_STORAGE_KEY } from './supporterCheckout';

const MONTHLY = 'https://sandbox-api.polar.sh/v1/checkout-links/fixture-monthly/redirect';
const ONCE = 'https://sandbox-api.polar.sh/v1/checkout-links/fixture-once/redirect';
const APP_OFFER = `${new URL('settings/plan', WEB_APP_URL).toString()}?offer=supporter`;

let root: Root | null = null;

/** The real Plans page, with the checkout's only outside effect (leaving the site) observed. */
async function mountPlans(links: { once?: string; monthly?: string } = { once: ONCE, monthly: MONTHLY }) {
    vi.stubEnv('VITE_POLAR_SUPPORTER_ONCE_CHECKOUT_URL', links.once);
    vi.stubEnv('VITE_POLAR_SUPPORTER_MONTHLY_CHECKOUT_URL', links.monthly);
    const container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () => root!.render(<LocaleProvider locale="en" path="/plans"><PlansPage /></LocaleProvider>));
    const navigate = vi.fn<(url: string) => void>();
    const form = container.querySelector<HTMLFormElement>('[data-supporter-checkout]');
    if (form) {
        // Replace the island's own handler so the test sees the destination instead of leaving the page.
        const observed = form.cloneNode(true) as HTMLFormElement;
        form.replaceWith(observed);
        mountSupporterCheckout(observed, navigate);
        return { container, form: observed, navigate };
    }
    return { container, form, navigate };
}

function choose(form: HTMLFormElement, kind: string) {
    const button = form.querySelector<HTMLButtonElement>(`[value="${kind}"]`)!;
    expect(button.disabled).toBe(false);
    form.dispatchEvent(new SubmitEvent('submit', { cancelable: true, submitter: button }));
}

afterEach(async () => {
    await act(async () => root?.unmount());
    root = null;
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    localStorage.clear();
    sessionStorage.clear();
    document.body.replaceChildren();
});

describe('website anonymous Supporter checkout', () => {
    it('saves a fresh code before each choice sends the visitor to its Polar product', async () => {
        const { form, navigate } = await mountPlans();
        const observed: string[] = [];
        navigate.mockImplementation((destination) => {
            const code = new URL(destination).searchParams.get('reference_id');
            expect(code).toMatch(/^[a-f0-9]{32}$/);
            expect(code).toBe(sessionStorage.getItem(SUPPORTER_CODE_STORAGE_KEY));
            expect(localStorage.getItem(SUPPORTER_CODE_STORAGE_KEY)).toBeNull();
            observed.push(code!);
        });

        choose(form!, 'once');
        choose(form!, 'monthly');

        expect(navigate.mock.calls.map(([url]) => url.split('?')[0])).toEqual([ONCE, MONTHLY]);
        expect(new Set(observed).size).toBe(2);
    });

    it('keeps the visitor on Plans with visible recovery if their browser rejects storage', async () => {
        const { form, navigate } = await mountPlans();
        vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Storage disabled'); });

        choose(form!, 'once');

        expect(navigate).not.toHaveBeenCalled();
        expect(form!.querySelector('[role="status"]')?.textContent?.trim()).toBeTruthy();
    });

    it.each([
        ['neither link is set', {}],
        ['one link is missing', { monthly: MONTHLY }],
        ['a link is not a Polar checkout link', { once: 'https://other.invalid/once', monthly: MONTHLY }],
    ])('keeps the web app offer when %s', async (_case, links) => {
        const { container, form } = await mountPlans(links);

        expect(form).toBeNull();
        expect(container.querySelector(`#plan-supporter a[href="${APP_OFFER}"]`)).not.toBeNull();
    });
});
