import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { AGENT_ROSTER } from './agentRoster';
import { homeTreeHTML, treeMarksSVG, WORKS_WITH } from './engines/home-tree-html.js';
import { DOT_ICONS } from './engines/doticon.js';
import { MARKS } from './engines/marks-r11.js';
import { TREE_MARKS_URL } from './engines/tree-mark.js';
import { FEATURE_TREE } from './featureTree';
import { FEATURE_GROUPS } from './navigation';

const features = FEATURE_TREE.flatMap((verb) => verb.items);
const linked = [...features.map((f) => f.href), ...WORKS_WITH.map((w) => w.href)];

describe('the home tree', () => {
    it('leaves no feature page out', () => {
        const pages = new Set(linked.map((href) => href.split('#')[0]));
        expect(FEATURE_GROUPS.flatMap((g) => g.items.map((i) => i.href)).filter((href) => !pages.has(href))).toEqual([]);
    });

    it('links to sections that exist on their page', async () => {
        const missing: string[] = [];
        for (const href of linked.filter((x) => x.startsWith('/features/') && x.includes('#'))) {
            const [page, id] = href.slice('/features/'.length).split('#');
            const { default: data } = await import(`./data/${page}.js`);
            const ids = data.sections.flatMap((s: { id?: string; items?: { id?: string }[] }) => [s.id, ...(s.items ?? []).map((i) => i.id)]);
            if (!ids.includes(id)) missing.push(href);
        }
        expect(missing).toEqual([]);
    }, 60_000); // reads the pages' own data modules

    it('prerenders every feature link and every row, with art the painters know', () => {
        const html = homeTreeHTML();
        expect(features.filter((f) => !html.includes(`href="${f.href}"`) || !(f.icon in DOT_ICONS)).map((f) => f.name)).toEqual([]);
        expect(WORKS_WITH.flatMap((w) => w.items).filter((x) => !(x.mark in MARKS)).map((x) => x.name)).toEqual([]);
        for (const agent of AGENT_ROSTER) expect(html).toContain(agent.name);
    });

    it('ships the sprite its logos point into (pnpm run generate:tree-marks)', () => {
        expect(readFileSync(path.join(import.meta.dirname, '../../public', TREE_MARKS_URL), 'utf8')).toBe(treeMarksSVG());
    });
});
