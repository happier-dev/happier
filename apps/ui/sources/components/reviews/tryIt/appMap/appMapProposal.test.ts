import { describe, expect, it, vi } from 'vitest';

import { parseAppFeaturePageV1, writeAppFeaturePageV1, type AppFeaturePageV1 } from '@happier-dev/protocol/qa/appFeaturePageV1';

import { createDeferred } from '@/dev/testkit';

import { readAppMapDraft, writeAppMapDraft, type AppFeaturePictureChoice, type AppMapEdit } from './appMapDraft';
import { readExistingAppFeaturePages } from './readExistingAppFeaturePages';

const filesystem = vi.hoisted(() => ({ stat: vi.fn(), list: vi.fn(), read: vi.fn() }));
vi.mock('@/sync/ops/workspaceFileSystem', () => ({
    workspaceStatFile: filesystem.stat, workspaceListDirectory: filesystem.list, workspaceReadFile: filesystem.read,
}));
import { createAppMapProposal, groupAppFeatures } from './appMapProposal';

const sale = { name: 'sale', title: 'Sale', way: ['Open Sale'], tests: [{ title: 'Sale', path: 'sale.yaml' }],
    picture: { file: 'sale.png' } } satisfies AppFeaturePageV1;
const find = { name: 'find', title: 'Find', way: ['Enter an amount'], tests: [{ title: 'Find', path: 'find.yaml' }],
    picture: { file: 'find.png' } } satisfies AppFeaturePageV1;
const existing = [sale, find];
const cover = { kind: 'moment', recordingId: 'film', chapterId: 'chapter', atMs: 200,
    crop: { x: 1, y: 1, width: 801, height: 500 } } satisfies AppFeaturePictureChoice;
const proposal = (edits: readonly AppMapEdit[] = [], discoveries: { page: AppFeaturePageV1; cover?: AppFeaturePictureChoice }[] = []) =>
    createAppMapProposal({ existing: existing.map(page => ({ page, text: writeAppFeaturePageV1(page) })), discoveries, edits });

describe('keeping an app map', () => {
    it('does not write or remove old pages on an empty, unchanged or unreached observation', () => {
        expect(proposal()).toMatchObject({ pagesToWrite: [], unchangedPages: existing, filesToRemove: [] });
        expect(proposal([], [{ page: sale }, { page: { ...find, notReached: 'Offline', way: [], tests: [] } }]))
            .toMatchObject({ pagesToWrite: [], unchangedPages: existing, filesToRemove: [] });
    });

    it('keeps unknown page content while writing an edited feature with the page writer', () => {
        const text = '---\nowner: operations\n---\n# Sale\n\n## Notes\nKeep this.\n';
        const changed = createAppMapProposal({
            existing: [{ page: parseAppFeaturePageV1('sale', text)!, text }],
            discoveries: [], edits: [{ kind: 'rename', name: 'sale', title: 'Deals' }],
        });
        expect(changed.pagesToWrite[0]).toMatchObject({
            page: { title: 'Deals' },
            text: expect.stringContaining('owner: operations'),
        });
        expect(changed.pagesToWrite[0]).toHaveProperty('text', expect.stringContaining('## Notes\nKeep this.'));
    });

    it('retains the latest same-name discovery and leaves older pages alone when the Run ends early', () => {
        const profile = { name: 'profile', title: 'Profile', way: ['Open Profile'], tests: [] };
        expect(proposal([], [{ page: profile }, { page: { ...profile, title: 'Your profile' } }]))
            .toMatchObject({ pagesToWrite: [{ page: { ...profile, title: 'Your profile' } }], unchangedPages: existing, filesToRemove: [] });
        expect(proposal([], [{ page: { ...profile, way: [], notReached: 'Requires admin' } }]).pagesToWrite)
            .toMatchObject([{ page: { notReached: 'Requires admin' } }]);
    });

    it('joins steps and test links, and restores each page and cover on separate or undo', () => {
        const join = { kind: 'join', name: 'sale', from: 'find' } as const;
        expect(proposal([join])).toMatchObject({
            pagesToWrite: [{ page: { ...sale, way: [...sale.way, ...find.way], tests: [...sale.tests, ...find.tests] } }],
            filesToRemove: ['.happier/app/find.md', '.happier/app/find.png'],
        });
        for (const edit of [{ kind: 'separate', name: 'sale' }, { kind: 'undo' }] as const) {
            expect(proposal([join, edit])).toMatchObject({ pagesToWrite: [], unchangedPages: existing, filesToRemove: [] });
        }
    });

    it('takes along what a joined page says beyond its steps and tests, and nothing of it on separate or undo', () => {
        const kept = '---\nowner: operations\n---\n# Sale\n\n## Notes\nKeep this.\n';
        const joined = ['---', 'group: Every day', 'owner: support', '---', '# Find a sale', '', 'You know it works when it is listed.', '', 'Ask Kim first.', '',
            '![Picture](find.png)', '', '## The way in', '1. Enter an amount', '', '## Also try', 'An amount with a comma.', '', '## Known trouble', 'Slow on Mondays.', ''].join('\r\n');
        const saved = [{ page: parseAppFeaturePageV1('sale', kept)!, text: kept }, { page: parseAppFeaturePageV1('find', joined)!, text: joined }];
        const join = { kind: 'join', name: 'sale', from: 'find' } as const;
        const { pagesToWrite: [written], filesToRemove } = createAppMapProposal({ existing: saved, discoveries: [], edits: [join, { kind: 'rename', name: 'sale', title: 'Sales' }] });
        expect(written!.text).toBe(['---', 'owner: operations', '---', '# Sales', '', '## Notes', 'Keep this.', '', '## The way in', '1. Enter an amount', '',
            '## Find a sale', '', '```yaml', 'group: Every day', 'owner: support', '```', '', 'You know it works when it is listed.', '', 'Ask Kim first.', '',
            '## Also try', 'An amount with a comma.', '', '## Known trouble', 'Slow on Mondays.', ''].join('\n'));
        expect(filesToRemove).toContain('.happier/app/find.md');
        for (const back of [{ kind: 'separate', name: 'sale' }, { kind: 'undo' }] as const) {
            expect(createAppMapProposal({ existing: saved, discoveries: [], edits: [join, back] })).toMatchObject({ pagesToWrite: [], filesToRemove: [] });
        }
    });

    it.each([
        ['a header that can\'t be read', ['a: [']],
        ['a comment and a value of the person\'s own under our key', ['# mine', 'order: first']],
    ])('takes along %s as it was written', (_what, header) => {
        const text = ['---', ...header, '---', '# Find', '', '## The way in', '1. Enter an amount', ''].join('\n');
        const { pagesToWrite: [written] } = createAppMapProposal({ existing: [{ page: sale, text: writeAppFeaturePageV1(sale) }, { page: parseAppFeaturePageV1('find', text)!, text }],
            discoveries: [], edits: [{ kind: 'join', name: 'sale', from: 'find' }] });
        expect(written!.text).toContain(['## Find', '', '```yaml', ...header, '```', ''].join('\n'));
    });

    it('joins a page that has neither steps nor tests', () => {
        const text = '# Find\n\n## Also try\nAn amount.\n';
        const { pagesToWrite } = createAppMapProposal({ existing: [{ page: sale, text: writeAppFeaturePageV1(sale) }, { page: parseAppFeaturePageV1('find', text)!, text }],
            discoveries: [], edits: [{ kind: 'join', name: 'sale', from: 'find' }] });
        expect(pagesToWrite).toHaveLength(1);
        expect(pagesToWrite[0]!.text).toContain('## Find\n\n## Also try\nAn amount.\n');
    });

    it('names a chosen picture in the page it is written into, with the day it was taken', () => {
        const { pagesToWrite } = createAppMapProposal({ existing: [], discoveries: [{ page: { name: 'sale', title: 'Sale', way: [], tests: [] }, cover }], edits: [], pictureDate: '2026-12-31' });
        expect(parseAppFeaturePageV1('sale', pagesToWrite[0]!.text)?.picture).toEqual({ file: 'sale.png', date: '2026-12-31' });
    });

    it('stands in its groups in the order of the pages, with what was not reached at the end', () => {
        const item = (name: string, order: number, more: Partial<AppFeaturePageV1> = {}) => ({ page: { name, title: name, way: [], tests: [], order, ...more } });
        const { groups, notReached } = groupAppFeatures([item('late', 3, { group: 'B' }), item('gone', 0, { notReached: 'Offline' }), item('first', 1, { group: 'A' }), item('second', 2, { group: 'B' })]);
        expect(groups.map(({ name, features }) => [name, features.map(({ page }) => page.name)])).toEqual([['A', ['first']], ['B', ['second', 'late']]]);
        expect(notReached.map(({ page }) => page.name)).toEqual(['gone']);
    });

    it('changes title, group, order and cover without moving the page; taking a discovery out restores the saved page', () => {
        const edits = [
            { kind: 'rename', name: 'sale', title: 'Deals' },
            { kind: 'group', name: 'sale', group: 'Every day' },
            { kind: 'order', name: 'sale', order: 2 },
            { kind: 'picture', name: 'sale', cover },
        ] as const;
        const changed = proposal(edits);
        expect(changed.pagesToWrite).toMatchObject([{ page: { name: 'sale', title: 'Deals', group: 'Every day', order: 2 },
            cover }]);
        expect(changed.filesToRemove).toEqual([]);
        expect(proposal([...edits, { kind: 'picture', name: 'sale', cover: null }])).toMatchObject({
            pagesToWrite: [{ page: { name: 'sale', title: 'Deals' } }], filesToRemove: ['.happier/app/sale.png'],
        });
        expect(proposal([...edits, { kind: 'take_out', name: 'sale' }]))
            .toMatchObject({ pagesToWrite: [], unchangedPages: existing, filesToRemove: [] });
    });
});

describe('reading and keeping App Map inputs', () => {
    it('restores only the edits for the same Home, Account and Review', () => {
        const scope = { serverId: 'ledger-home', accountId: 'cashier' };
        const edits: AppMapEdit[] = [{ kind: 'picture', name: 'sale', cover }, { kind: 'rename', name: 'sale', title: 'Deals' }];
        writeAppMapDraft(scope, 'first-review', edits);
        expect(readAppMapDraft(scope, 'first-review')).toEqual(edits);
        expect(readAppMapDraft(scope, 'second-review')).toEqual([]);
        expect(readAppMapDraft({ ...scope, accountId: 'owner' }, 'first-review')).toEqual([]);
        expect(readAppMapDraft({ ...scope, serverId: 'another-home' }, 'first-review')).toEqual([]);
        writeAppMapDraft(scope, 'first-review', []);
        expect(readAppMapDraft(scope, 'first-review')).toEqual([]);
    });

    it('starts sibling reads together and keeps readable pages when another file disappears', async () => {
        const target = { serverId: 'home', machineId: 'machine', rootPath: '/ledger' };
        const text = '# Sale\n';
        const slow = createDeferred<{ success: false; errorCode: string }>();
        filesystem.stat.mockResolvedValue({ success: true, exists: true, kind: 'directory' });
        filesystem.list.mockResolvedValue({ success: true, entries: [{ type: 'file', name: 'gone.md' }, { type: 'file', name: 'sale.md' }] });
        filesystem.read.mockReturnValueOnce(slow.promise).mockResolvedValueOnce({ success: true, content: btoa(text) });
        const reading = readExistingAppFeaturePages(target);
        try {
            await vi.waitFor(() => expect(filesystem.read).toHaveBeenCalledTimes(2));
        } finally {
            slow.resolve({ success: false, errorCode: 'not_found' });
            await reading;
            filesystem.read.mockReset();
        }
        await expect(reading).resolves.toMatchObject({
            state: 'ready', unreadable: 1, unreadableFiles: ['gone.md'], pages: [{ page: { name: 'sale' }, text }],
        });
    });

    it('keeps existing page text and distinguishes a missing folder from a missing checkout or failed read', async () => {
        const target = { serverId: 'home', machineId: 'machine', rootPath: '/ledger' };
        const text = '# Sale\n\n## Notes\nKeep this.\n';
        filesystem.stat.mockResolvedValueOnce({ success: true, exists: false })
            .mockResolvedValueOnce({ success: true, exists: false });
        await expect(readExistingAppFeaturePages(target)).resolves.toEqual({ state: 'unavailable', reason: 'no_checkout' });
        filesystem.stat.mockResolvedValueOnce({ success: true, exists: false })
            .mockResolvedValueOnce({ success: true, exists: true, kind: 'directory' });
        await expect(readExistingAppFeaturePages(target)).resolves.toEqual({ state: 'ready', pages: [] });
        filesystem.stat.mockResolvedValue({ success: true, exists: true, kind: 'directory' });
        filesystem.list.mockResolvedValue({ success: true, entries: [{ type: 'file', name: 'sale.md' }] });
        filesystem.read.mockResolvedValueOnce({ success: true, content: btoa(text) })
            .mockResolvedValueOnce({ success: false, errorCode: 'access_denied' });
        await expect(readExistingAppFeaturePages(target)).resolves.toEqual({
            state: 'ready', pages: [{ page: { name: 'sale', title: 'Sale', way: [], tests: [] }, text }],
        });
        await expect(readExistingAppFeaturePages(target)).resolves.toEqual({
            state: 'unavailable', reason: 'unreadable', code: 'access_denied', unreadable: 1, unreadableFiles: ['sale.md'],
        });
    });
});
