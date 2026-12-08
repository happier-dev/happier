import type { ReactNode } from 'react';
import { Island } from '../../islands';
import { LITE_PRICE } from '../data/cloudPlans';
import { R11Nav } from './R11Nav';
import { R11Footer } from './R11Footer';
import { R11World } from './R11World';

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
    return (
        <div className={`r11-shell${className ? ` ${className}` : ''}`}>
            <Island name="r11-world" component={R11World} props={{ mood, pattern }} />
            <Island name="r11-nav" component={R11Nav} props={{ activeSlug, litePrice: LITE_PRICE }} />
            <main>{children}</main>
            <Island name="r11-footer" component={R11Footer} />
        </div>
    );
}
