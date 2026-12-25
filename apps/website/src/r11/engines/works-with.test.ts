import { describe, expect, it } from 'vitest';

import { FEATURE_GROUPS } from '../navigation';
import { USE_CASES } from '../useCases';
import { DOT_ICONS } from './doticon.js';
import { MARKS } from './marks-r11.js';
import * as rosters from './works-with.js';

type Service = { id: string; name: string; mark?: string; icon?: string; does: string; href: string };
const services = Object.values(rosters).flatMap((v) => (Array.isArray(v) ? v : typeof v === 'object' ? [v] : [])) as Service[];
const pages = new Set([...FEATURE_GROUPS.flatMap((g) => g.items.map((i) => i.href)), ...USE_CASES.map((u) => `/use-cases/${u.slug}`)]);

describe('the services Happier works with', () => {
    it('each has a mark or an icon the painter knows, and links to a page that exists', () => {
        expect(services.length).toBeGreaterThan(60);
        const broken = services.filter(
            (s) => !(s.mark ? s.mark in MARKS : s.icon && s.icon in DOT_ICONS) || !pages.has(s.href.split('#')[0]),
        );
        expect(broken.map((s) => s.id)).toEqual([]);
    });
});
