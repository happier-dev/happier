import type { ReactNode } from 'react';
import { useSiteData } from '../../i18n/siteData';
import { Island } from '../../islands';
import { PLUS_PRICE } from '../data/cloudPlans';
import { STORE_KINDS, storeKindHint, storeKindHref } from '../storeKinds';
import { USE_CASES } from '../useCases';
import { R11Nav } from './R11Nav';
import { R11Footer } from './R11Footer';
import { R11World, R11WorldCanvases } from './R11World';

// The nav hydrates from these links without importing the article or registry catalogs.
const useCaseLinks = USE_CASES.map(({ slug, icon, label, hint, featured }) => ({
    slug,
    icon,
    label,
    hint,
    featured: featured === true,
}));

const storeLinks = STORE_KINDS.map((kind) => ({
    id: kind.id,
    href: storeKindHref(kind.id),
    icon: kind.icon,
    label: kind.label,
    hint: storeKindHint(kind),
}));

export type R11LayoutProps = {
    activeSlug?: string;
    mood?: string;
    pattern?: string;
    className?: string;
    children: ReactNode;
};

/**
 * Canonical R11 page shell: ambient sky & dot field, floating pill nav with
 * 6-group mega-menu, page content, and shared footer.
 */
export function R11Layout({ activeSlug = '', mood = 'daybreak', pattern = 'horizon', className = '', children }: R11LayoutProps) {
    const { pageProse: { PAGE_PROSE } } = useSiteData();
    return (
        <div className={`r11-shell${className ? ` ${className}` : ''}`}>
            {activeSlug === 'home' || activeSlug === 'store' || activeSlug === 'changelog'
                ? <R11WorldCanvases />
                : <Island name="r11-world" component={R11World} props={{ mood, pattern }} />}
            <Island name="r11-nav" component={R11Nav} props={{ activeSlug, plusPrice: PLUS_PRICE, useCases: useCaseLinks, storeLinks }} />
            <main>{children}</main>
            <Island name="r11-footer" component={R11Footer} props={{ year: new Date().getFullYear(), analyticsDetails: PAGE_PROSE.analyticsNotice.p0 }} />
        </div>
    );
}
