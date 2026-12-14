import { useEffect, useRef } from 'react';
import { mountSupporterCheckout, readSupporterCheckoutLinks } from '../data/supporterCheckout';
import { useSiteData } from '../i18n/siteData';

export function SupporterCheckout() {
    const { plans: { SUPPORTER_CHECKOUT } } = useSiteData();
    const form = useRef<HTMLFormElement>(null);
    useEffect(() => {
        if (form.current) return mountSupporterCheckout(form.current);
    }, []);

    const links = readSupporterCheckoutLinks();
    if (!links) return null;

    return (
        <form ref={form} className="grid gap-2" data-supporter-checkout
            data-checkout-error={SUPPORTER_CHECKOUT.storageError}>
            <button type="submit" value="once" data-polar-checkout={links.once} className="plan-pill w-full" disabled>{SUPPORTER_CHECKOUT.once}</button>
            <button type="submit" value="monthly" data-polar-checkout={links.monthly} className="plan-pill w-full" disabled>{SUPPORTER_CHECKOUT.monthly}</button>
            <p role="status" />
        </form>
    );
}
