import { describe, expect, it } from 'vitest';

import { assertSupporterCheckoutLinks } from './vite.config';
import { productionSupporterCheckoutProblem } from './src/r11/engines/supporterCheckout';

const LIVE = 'https://buy.polar.sh/fixture-once';
const LIVE_MONTHLY = 'https://buy.polar.sh/fixture-monthly';
const SANDBOX_ONCE = 'https://sandbox-api.polar.sh/v1/checkout-links/fixture-once/redirect';
const SANDBOX_MONTHLY = 'https://sandbox-api.polar.sh/v1/checkout-links/fixture-monthly/redirect';

// The page refuses a pair it can't use and quietly shows the web app offer, so production refuses the same pairs at build time.
describe('production Supporter checkout links', () => {
    it.each([
        [LIVE, LIVE_MONTHLY, false],
        [`${LIVE}?amount=500`, LIVE_MONTHLY, false],
        [undefined, undefined, false],
        [SANDBOX_ONCE, LIVE_MONTHLY, true],
        [LIVE, SANDBOX_MONTHLY, true],
        [SANDBOX_ONCE, SANDBOX_MONTHLY, true],
        [LIVE, undefined, true],
        [undefined, LIVE_MONTHLY, true],
        [LIVE, LIVE, true],
        ['https://buy.polar.sh/a/b', LIVE_MONTHLY, true],
    ])('%s + %s refused: %s', (once, monthly, refused) => {
        expect(productionSupporterCheckoutProblem(once, monthly) !== null).toBe(refused);
    });

    it('fails a production build on a pair the page would refuse, and leaves other targets alone', () => {
        const env = { VITE_POLAR_SUPPORTER_ONCE_CHECKOUT_URL: LIVE, VITE_POLAR_SUPPORTER_MONTHLY_CHECKOUT_URL: undefined };
        expect(() => assertSupporterCheckoutLinks({ ...env, WEBSITE_TARGET: 'production' }).config()).toThrow();
        expect(() => assertSupporterCheckoutLinks({ ...env, WEBSITE_TARGET: 'preview' }).config()).not.toThrow();
    });
});
