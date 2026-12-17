// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderPlans } from '../pages/html/plans';
import { CATALOG } from '../data/cloudPlans';
import { PLANS_COPY } from '../../data/plansCopy';
import { mountSupporterCheckout, SUPPORTER_CODE_STORAGE_KEY } from './supporterCheckout';

const MONTHLY = 'https://sandbox-api.polar.sh/v1/checkout-links/fixture-monthly/redirect';
const ONCE = 'https://sandbox-api.polar.sh/v1/checkout-links/fixture-once/redirect';

function mountPlans() {
    vi.stubEnv('VITE_POLAR_SUPPORTER_MONTHLY_CHECKOUT_URL', MONTHLY);
    vi.stubEnv('VITE_POLAR_SUPPORTER_ONCE_CHECKOUT_URL', ONCE);
    document.body.innerHTML = renderPlans(CATALOG.analytics);
    const navigate = vi.fn<(url: string) => void>();
    const form = document.querySelector<HTMLFormElement>('[data-supporter-checkout]')!;
    if (form) mountSupporterCheckout(form, navigate);
    return { form, navigate };
}

function choose(form: HTMLFormElement, kind: string) {
    const button = form.querySelector<HTMLButtonElement>(`[value="${kind}"]`)!;
    expect(button.disabled).toBe(false);
    form.dispatchEvent(new SubmitEvent('submit', { cancelable: true, submitter: button }));
}

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    localStorage.clear();
    sessionStorage.clear();
    document.body.replaceChildren();
});

describe('website anonymous Supporter checkout', () => {
    it('saves a fresh code before each choice sends the visitor to its Polar product', () => {
        const { form, navigate } = mountPlans();
        const observed: string[] = [];
        navigate.mockImplementation((destination) => {
            const code = new URL(destination).searchParams.get('reference_id');
            expect(code).toMatch(/^[a-f0-9]{32}$/);
            // Kept in this tab before leaving; earlier unclaimed launches stay beside it.
            expect(sessionStorage.getItem(SUPPORTER_CODE_STORAGE_KEY)?.split(' ')).toContain(code);
            expect(localStorage.getItem(SUPPORTER_CODE_STORAGE_KEY)).toBeNull();
            observed.push(code!);
        });

        choose(form, 'once');
        choose(form, 'monthly');

        expect(navigate.mock.calls.map(([url]) => url.split('?')[0])).toEqual([ONCE, MONTHLY]);
        expect(new Set(observed).size).toBe(2);
        expect(document.querySelector('[data-addon="supporter"] a.btn[href*="offer=supporter"]')).toBeNull();
    });

    it('tells Happier Cloud visitors beside the checkout that their Supporter Pack is in the app', () => {
        // Happier Cloud refuses website checkout codes; only a self-hosted Home can apply one.
        const { form } = mountPlans();

        const inApp = form.querySelector<HTMLAnchorElement>('a[href="https://cloud.happier.dev/settings/plan?offer=supporter"]');
        expect(inApp).not.toBeNull();
        expect(inApp!.textContent).toBe(PLANS_COPY.supporterCheckoutOnCloud);
        expect(form.textContent).toContain(PLANS_COPY.supporterCheckoutSelfHosted);
        expect(form.querySelectorAll('[data-polar-checkout]')).toHaveLength(3);
    });

    it('uses the one-time product with the catalog amount for the Company Pass', () => {
        const { form, navigate } = mountPlans();

        choose(form, 'company');

        const destination = new URL(navigate.mock.calls[0]![0]);
        expect(destination.origin + destination.pathname).toBe(ONCE);
        expect(destination.searchParams.get('amount')).toBe(String(CATALOG.addOns.companySupporterPass.amountMinor));
    });

    it('keeps the visitor on Plans with visible recovery if their browser rejects storage', () => {
        const { form, navigate } = mountPlans();
        vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Storage disabled'); });

        choose(form, 'once');

        expect(navigate).not.toHaveBeenCalled();
        expect(form.querySelector('[role="status"]')?.textContent?.trim()).toBeTruthy();
    });

    it.each([
        ['neither link is set', undefined, undefined],
        ['one link is missing', undefined, MONTHLY],
        ['a link is not a Polar checkout link', 'https://other.invalid/once', MONTHLY],
    ])('keeps the web app offer when %s', (_case, once, monthly) => {
        vi.stubEnv('VITE_POLAR_SUPPORTER_MONTHLY_CHECKOUT_URL', monthly);
        vi.stubEnv('VITE_POLAR_SUPPORTER_ONCE_CHECKOUT_URL', once);
        document.body.innerHTML = renderPlans(CATALOG.analytics);

        expect(document.querySelector('[data-supporter-checkout]')).toBeNull();
        expect(document.querySelector('[data-addon="supporter"] a[href*="offer=supporter"]')).not.toBeNull();
    });
});
