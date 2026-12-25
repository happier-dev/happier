import { describe, expect, it } from 'vitest';

import { ROUTES } from '../../routes';
import { DOT_ICONS } from './doticon.js';
import { INTEGRATION_GROUPS } from './integrations';
import { MARKS } from './marks-r11.js';

describe('the /integrations directory', () => {
    const items = INTEGRATION_GROUPS.flatMap((group) => group.items.map((item) => ({ ...item, group })));

    it('keeps the anchors other pages link to', () => {
        expect(INTEGRATION_GROUPS.map((g) => g.id)).toEqual(
            expect.arrayContaining(['agents', 'models', 'computers', 'sandboxes', 'chat', 'code', 'deploys', 'data', 'assistants', 'access', 'monitoring']),
        );
    });

    it('draws every entry with a mark or an icon the painter knows', () => {
        const unknown = items.filter((i) => !(i.mark ? i.mark in MARKS : (i.icon ?? i.group.icon) in DOT_ICONS));
        expect(unknown.map((i) => i.id)).toEqual([]);
    });

    it('links every entry to a page that exists', () => {
        const paths = new Set(ROUTES.map((r) => r.path));
        const dead = [...items.map((i) => i.href), ...INTEGRATION_GROUPS.map((g) => g.more.href)].filter((href) => !paths.has(href.split('#')[0]));
        expect(dead).toEqual([]);
    });
});
