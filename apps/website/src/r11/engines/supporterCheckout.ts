// Codes of checkouts started in this tab, oldest first and space-separated.
export const SUPPORTER_CODE_STORAGE_KEY = 'happier.supporterCode';
const LEGACY_CHECKOUT_CODE_KEY_PREFIX = `${SUPPORTER_CODE_STORAGE_KEY}:`;

// SupporterCodeV1Schema (packages/protocol/src/plans/supporterV1.ts). SupporterCodeIsland.test.tsx checks the two agree.
export const SUPPORTER_CODE_PATTERN = /^[0-9a-f]{32}$/;

function readPendingCodes(): string[] {
    const stored = window.sessionStorage.getItem(SUPPORTER_CODE_STORAGE_KEY) ?? '';
    return stored.split(' ').filter((code) => SUPPORTER_CODE_PATTERN.test(code));
}

/** Recover tab-local candidates. Only signed Apply determines which checkout was paid. */
export function readSupporterCodeCandidates(): string[] {
    const candidates = new Set(readPendingCodes().reverse());
    const storage = window.sessionStorage;
    for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index);
        if (!key?.startsWith(LEGACY_CHECKOUT_CODE_KEY_PREFIX)) continue;
        const code = storage.getItem(key);
        if (code && SUPPORTER_CODE_PATTERN.test(code)) candidates.add(code);
    }
    return [...candidates];
}

// A Checkout Link is public. Polar credentials and per-visitor codes are never part of site configuration.
function parsePolarCheckoutLink(value: string | undefined): URL | null {
    if (!value) return null;
    try {
        const url = new URL(value);
        if (url.username || url.password) return null;
        if (url.origin === 'https://buy.polar.sh' && /^\/[^/]+\/?$/.test(url.pathname)) return url;
        if (url.origin === 'https://sandbox-api.polar.sh' && /^\/v1\/checkout-links\/[^/]+\/redirect\/?$/.test(url.pathname)) return url;
        return null;
    } catch {
        return null;
    }
}

/** The page's rule for the two configured links: both valid Polar links on one origin, for different products, or none. */
export function resolveSupporterCheckoutLinks(onceValue: string | undefined, monthlyValue: string | undefined) {
    const once = parsePolarCheckoutLink(onceValue);
    const monthly = parsePolarCheckoutLink(monthlyValue);
    if (!once || !monthly || once.origin !== monthly.origin || once.pathname === monthly.pathname) return null;
    return { once: once.href, monthly: monthly.href };
}

export function readSupporterCheckoutLinks() {
    return resolveSupporterCheckoutLinks(
        import.meta.env.VITE_POLAR_SUPPORTER_ONCE_CHECKOUT_URL,
        import.meta.env.VITE_POLAR_SUPPORTER_MONTHLY_CHECKOUT_URL,
    );
}

/**
 * Why a production build must not ship these links, or null. Leaving both unset keeps the web app offer on purpose.
 * Anything the page would refuse, and any sandbox link (it would take test payments from real visitors), fails the build.
 */
export function productionSupporterCheckoutProblem(once: string | undefined, monthly: string | undefined): string | null {
    if (!once && !monthly) return null;
    const links = resolveSupporterCheckoutLinks(once, monthly);
    if (!links) return 'Production Supporter checkout needs two different Polar Checkout Links, or neither.';
    if (new URL(links.once).origin !== 'https://buy.polar.sh') return 'Production Supporter checkout links must be on https://buy.polar.sh.';
    return null;
}

export function mountSupporterCheckout(
    form: HTMLFormElement,
    navigate: (url: string) => void = (url) => window.location.assign(url),
): () => void {
    const status = form.querySelector<HTMLElement>('[role="status"]');
    const submit = (event: SubmitEvent) => {
        event.preventDefault();
        const button = event.submitter;
        if (!(button instanceof HTMLButtonElement) || !button.dataset.polarCheckout) return;

        const destination = new URL(button.dataset.polarCheckout);
        try {
            const bytes = window.crypto.getRandomValues(new Uint8Array(16));
            const code = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
            window.sessionStorage.setItem(SUPPORTER_CODE_STORAGE_KEY, [...readPendingCodes(), code].join(' '));
            destination.searchParams.set('reference_id', code);
        } catch {
            if (status) status.textContent = form.dataset.checkoutError ?? '';
            return;
        }
        if (status) status.textContent = '';
        navigate(destination.href);
    };
    form.addEventListener('submit', submit);
    for (const button of form.querySelectorAll<HTMLButtonElement>('[data-polar-checkout]')) {
        button.disabled = false;
    }
    return () => form.removeEventListener('submit', submit);
}
