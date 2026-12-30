import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createSessionDraftPrivatePayloadV2, type SessionDraftRecordV2 } from '@happier-dev/protocol/drafts/sessionDraftsV2';
import { createBrowserRecordStorageModuleMock } from '@/dev/testkit/mocks/browserRecordStorage';
import { createSessionDraftPersistenceStorage } from './sessionDraftPersistenceStorage';
import { createSessionDraftRepository, type SessionDraftRepositoryCipher, type SessionDraftRepositoryTransport } from './sessionDraftRepository';

vi.mock('@/sync/domains/state/browserRecordStorage', async () =>
    (await import('@/dev/testkit/mocks/browserRecordStorage')).createBrowserRecordStorageModuleMock());

const scope = { serverId: 'home', accountId: 'account' };
const cipher: SessionDraftRepositoryCipher = {
    seal: async (address, document) => ({ t: 'plain', v: createSessionDraftPrivatePayloadV2(address, document) }),
    open: async (_address, content) => content.t === 'plain' ? content.v.document : null,
};
const records = createBrowserRecordStorageModuleMock();

async function openTab(transport?: SessionDraftRepositoryTransport) {
    const storage = createSessionDraftPersistenceStorage({
        legacy: { getAllKeys: () => [], getString: () => undefined, delete: () => {} },
        records: {
            list: () => records.listBrowserRecords('session-drafts-repository-v1:'),
            read: records.readBrowserRecord,
            updateMany: records.updateBrowserRecords,
        },
    });
    await storage.prepare();
    const repository = createSessionDraftRepository({ storage, cipher, scope, ...(transport ? { transport, syncEnabled: true } : { syncEnabled: false }) });
    return { repository, storage };
}

describe('Sessions sharing browser draft storage', () => {
    beforeEach(async () => { await records.clearBrowserRecords(); });

    async function storedRecords(): Promise<Map<string, string>> {
        return records.listBrowserRecords('');
    }

    /** Bytes and records that changed in the IndexedDB boundary while one keystroke autosaved. */
    async function measureKeystrokes(draftCount: number) {
        await records.clearBrowserRecords();
        const seed = await openTab();
        for (let index = 0; index < draftCount; index++) {
            seed.repository.writeExistingSessionDraft({ scope, sessionId: `held-${index}`, patch: { text: `Held draft ${index} `.repeat(20) } });
        }
        await seed.repository.flushSessionDraftLocally({ scope });
        const tab = await openTab();
        const perKey: Array<{ records: number; bytes: number }> = [];
        let text = '';
        for (const key of 'hello') {
            text += key;
            const before = await storedRecords();
            tab.repository.writeExistingSessionDraft({ scope, sessionId: 'typed', patch: { text } });
            await tab.repository.flushSessionDraftLocally({ scope });
            const after = await storedRecords();
            let changed = 0;
            let bytes = 0;
            for (const [key, value] of after) {
                if (before.get(key) === value) continue;
                changed++;
                bytes += value.length;
            }
            for (const key of before.keys()) if (!after.has(key)) changed++;
            perKey.push({ records: changed, bytes });
        }
        return perKey;
    }

    it('autosaves a keystroke as one draft record whose size does not depend on how many drafts the Account holds', async () => {
        const one = await measureKeystrokes(1);
        const many = await measureKeystrokes(500);
        // The first key creates the draft; later keys rewrite only that draft.
        expect(many.map((entry) => entry.records)).toEqual([1, 1, 1, 1, 1]);
        expect(many).toEqual(one);
    });

    it.each([false, true])('keeps two Sessions independent when hydration supplies older replica defaults: %s', async (olderReplica) => {
        const seed = await openTab();
        seed.repository.writeExistingSessionDraft({ scope, sessionId: 'main', patch: { text: 'Main before' } });
        seed.repository.writeExistingSessionDraft({ scope, sessionId: 'other', patch: { text: 'Other before' } });
        await seed.repository.flushSessionDraftLocally({ scope });
        if (olderReplica) {
            // The existing reader accepts replicas predating these optional local fields.
            for (const [key, raw] of await records.listBrowserRecords('session-drafts-repository-v1:')) {
                const replica: Record<string, unknown> = JSON.parse(raw);
                delete replica.documentRevision;
                delete replica.deleteWhenEmpty;
                delete replica.localSupplement;
                await records.writeBrowserRecord(key, JSON.stringify(replica));
            }
        }
        const main = await openTab();
        const other = await openTab();
        // Both repositories hydrate the same Account envelope before either tab types.
        main.repository.getSessionDraftSnapshot(scope, { kind: 'session', sessionId: 'main' });
        other.repository.getSessionDraftSnapshot(scope, { kind: 'session', sessionId: 'other' });
        for (let edit = 1; edit <= 2; edit++) {
            main.repository.writeExistingSessionDraft({ scope, sessionId: 'main', patch: { text: `Main ${edit}` } });
            await main.repository.flushSessionDraftLocally({ scope });
            other.repository.writeExistingSessionDraft({ scope, sessionId: 'other', patch: { text: `Other ${edit}` } });
            await other.repository.flushSessionDraftLocally({ scope });
        }
        const reopened = (await openTab()).repository;
        expect(reopened.getSessionComposerDraftSnapshot(scope, { kind: 'session', sessionId: 'main' })?.composer.text.value).toBe('Main 2');
        expect(reopened.getSessionComposerDraftSnapshot(scope, { kind: 'session', sessionId: 'other' })?.composer.text.value).toBe('Other 2');
    });

    it('preserves both texts and publishes an error for a genuine concurrent edit of one Session', async () => {
        const seed = await openTab();
        seed.repository.writeExistingSessionDraft({ scope, sessionId: 'main', patch: { text: 'Before' } });
        await seed.repository.flushSessionDraftLocally({ scope });
        const main = await openTab();
        const other = await openTab();
        const address = { kind: 'session', sessionId: 'main' } as const;
        main.repository.getSessionDraftSnapshot(scope, address);
        other.repository.getSessionDraftSnapshot(scope, address);
        other.repository.writeExistingSessionDraft({ scope, sessionId: 'main', patch: { text: 'Other tab' } });
        await other.repository.flushSessionDraftLocally({ scope });
        main.repository.writeExistingSessionDraft({ scope, sessionId: 'main', patch: { text: 'My unsent text' } });
        await expect(main.repository.flushSessionDraftLocally({ scope })).rejects.toThrow();
        expect(main.repository.getSessionComposerDraftSnapshot(scope, address)?.composer.text.value).toBe('My unsent text');
        expect(main.repository.getSessionDraftSnapshot(scope, address)?.status).toBe('error');
        const reopened = (await openTab()).repository;
        expect(reopened.getSessionComposerDraftSnapshot(scope, address)?.composer.text.value).toBe('Other tab');
    });

    it('reports a local-only edit that another tab prevented the browser from saving', async () => {
        const address = { kind: 'newSession', draftId: '00000000-0000-4000-8000-000000000001' } as const;
        const home: SessionDraftRepositoryTransport = {
            read: async () => ({ status: 'absent' }),
            list: async () => ({ items: [] }),
            mutate: async ({ address, content }) => ({ status: 'updated',
                record: { address, content, createdAt: 1, updatedAt: 1, revision: 1 } }),
        };
        const seed = await openTab(home);
        seed.repository.writeNewSessionDraft({ scope, draftId: address.draftId, patch: { text: 'Start here' },
            materializationIntent: 'userEdit' });
        await seed.repository.flushSessionDraft({ scope, address });

        const edit = (tab: Awaited<ReturnType<typeof openTab>>, markdown: string) => {
            tab.repository.writeSessionDraftLocalSupplement({ scope, address, patch: {
                newSessionLocalState: { selectedSecretId: null, instructionsDraft: { title: 'Context', markdown } },
            } });
        };
        const instructions = (tab: Awaited<ReturnType<typeof openTab>>) =>
            tab.repository.getSessionDraftSnapshot(scope, address)?.localSupplement.newSessionLocalState?.instructionsDraft?.markdown;
        const first = await openTab(home);
        const second = await openTab(home);
        expect(instructions(first)).toBeUndefined();
        expect(instructions(second)).toBeUndefined();
        edit(first, 'Saved context');
        await first.repository.flushSessionDraftLocally({ scope });
        expect(first.repository.getSessionDraftSnapshot(scope, address)?.status).toBe('clean');
        edit(second, 'Context in this tab');
        await expect(second.repository.flushSessionDraftLocally({ scope })).rejects.toThrow();
        expect(instructions(second)).toBe('Context in this tab');
        expect(instructions(await openTab())).toBe('Saved context');
        expect(second.repository.getSessionDraftSnapshot(scope, address)).toMatchObject({
            status: 'error', errorReason: 'storage',
        });
    });

    it.each(['this device only', 'with the Home'] as const)('keeps what was typed in another Session after a conflict when the page is reloaded (saving %s)', async saving => {
        const atHome: string[] = [];
        const home: SessionDraftRepositoryTransport = {
            read: async () => ({ status: 'absent' }),
            list: async () => ({ items: [] }),
            mutate: async ({ address, content }) => {
                atHome.push(address.kind === 'session' ? address.sessionId : address.kind);
                return { status: 'updated', record: { address, content, createdAt: 1, updatedAt: 1, revision: 1 } };
            },
        };
        const seed = await openTab();
        seed.repository.writeExistingSessionDraft({ scope, sessionId: 'a', patch: { text: 'Before' } });
        await seed.repository.flushSessionDraftLocally({ scope });
        const tab = await openTab(saving === 'with the Home' ? home : undefined);
        const other = await openTab();
        const a = { kind: 'session', sessionId: 'a' } as const;
        const b = { kind: 'session', sessionId: 'b' } as const;
        tab.repository.getSessionDraftSnapshot(scope, a);
        other.repository.getSessionDraftSnapshot(scope, a);
        other.repository.writeExistingSessionDraft({ scope, sessionId: 'a', patch: { text: 'Other tab' } });
        await other.repository.flushSessionDraftLocally({ scope });
        tab.repository.writeExistingSessionDraft({ scope, sessionId: 'a', patch: { text: 'My unsent text' } });
        await vi.waitFor(() => expect(tab.repository.getSessionDraftSnapshot(scope, a)?.status).toBe('error'));

        tab.repository.writeExistingSessionDraft({ scope, sessionId: 'b', patch: { text: 'Typed after the conflict' } });
        await tab.repository.flushSessionDraft({ scope, address: b }).catch(() => undefined);

        const reloaded = (await openTab()).repository;
        expect(reloaded.getSessionComposerDraftSnapshot(scope, b)?.composer.text.value).toBe('Typed after the conflict');
        expect(reloaded.getSessionComposerDraftSnapshot(scope, a)?.composer.text.value).toBe('Other tab');
        // Only the withheld draft reads as unsaved, and only it stays away from the Home.
        expect(tab.repository.getSessionDraftSnapshot(scope, b)?.status).toBe('clean');
        expect(tab.repository.getSessionDraftSnapshot(scope, a)?.status).toBe('error');
        expect(atHome).toEqual(saving === 'with the Home' ? ['b'] : []);
    });

    it('keeps both texts and the choice when a page is reloaded before the person decided', async () => {
        let held: SessionDraftRecordV2 | null = null;
        const home: SessionDraftRepositoryTransport = {
            read: async () => held ? { status: 'present', record: held } : { status: 'absent' },
            list: async () => ({ items: held ? [held] : [] }),
            mutate: async ({ address, content, expectedRevision }) => {
                if (expectedRevision !== (held?.revision ?? 'absent')) return { status: 'conflict', current: held ?? { status: 'absent' } };
                held = { address, content, createdAt: 1, updatedAt: 1, revision: (held?.revision ?? 0) + 1 };
                return { status: 'updated', record: held };
            },
        };
        const address = { kind: 'session', sessionId: 'main' } as const;
        type Tab = Awaited<ReturnType<typeof openTab>>;
        const type = async (tab: Tab, text: string) => {
            tab.repository.writeExistingSessionDraft({ scope, sessionId: 'main', patch: { text } });
            await tab.repository.flushSessionDraft({ scope, address });
        };
        const shown = (tab: Tab) => {
            const draft = tab.repository.getSessionDraftSnapshot(scope, address);
            return { status: draft?.status, choice: draft?.conflict?.fields.map(({ mine, synced }) => ({ mine, synced })) };
        };
        const reload = async () => {
            const tab = await openTab(home);
            await tab.repository.materializeExact(scope, address);
            return tab;
        };
        const first = await openTab(home);
        await type(first, 'Shared');
        const second = await reload();
        await type(second, 'Typed in the second tab');
        await type(first, 'Typed in the first tab');
        const undecided = { status: 'conflict', choice: [{ mine: 'Typed in the first tab', synced: 'Typed in the second tab' }] };
        expect(shown(first)).toEqual(undecided);

        expect(shown(await reload())).toEqual(undecided);

        // The second tab keeps saving meanwhile; reloading it loses neither its newest text nor the undecided one.
        await type(second, 'Typed later in the second tab');
        expect(shown(second)).toEqual({ status: 'clean', choice: undefined });
        const reloaded = await reload();
        expect(shown(reloaded)).toEqual({ status: 'conflict',
            choice: [{ mine: 'Typed in the first tab', synced: 'Typed later in the second tab' }] });

        const [field] = reloaded.repository.getSessionDraftSnapshot(scope, address)!.conflict!.fields;
        await reloaded.repository.resolveSessionDraftConflict({ scope, address, fieldId: field!.fieldId, action: 'keepDevice' });
        const decided = await reload();
        expect(shown(decided)).toEqual({ status: 'clean', choice: undefined });
        expect(decided.repository.getSessionComposerDraftSnapshot(scope, address)?.composer.text.value).toBe('Typed in the first tab');
    });

    it('removes exactly the deleted draft record and restores the rest after reload', async () => {
        const tab = await openTab();
        tab.repository.writeExistingSessionDraft({ scope, sessionId: 'kept', patch: { text: 'Keep me' } });
        tab.repository.writeExistingSessionDraft({ scope, sessionId: 'removed', patch: { text: 'Delete me' } });
        await tab.repository.flushSessionDraftLocally({ scope });
        const before = await storedRecords();
        expect(await tab.repository.deleteSessionDraft({ scope, address: { kind: 'session', sessionId: 'removed' } })).toBe(true);
        const after = await storedRecords();
        expect([...before.keys()].filter((key) => !after.has(key))).toEqual([[...before.keys()].find((key) => key.endsWith('removed'))]);
        for (const [key, value] of after) expect(before.get(key)).toBe(value);
        const reopened = (await openTab()).repository;
        expect(reopened.getSessionComposerDraftSnapshot(scope, { kind: 'session', sessionId: 'kept' })?.composer.text.value).toBe('Keep me');
        expect(reopened.getSessionDraftSnapshot(scope, { kind: 'session', sessionId: 'removed' })).toBeNull();
    });

    it('opens a 0.2 whole-scope record in two tabs at once and keeps both tabs\' edits to different drafts', async () => {
        const seed = await openTab();
        seed.repository.writeExistingSessionDraft({ scope, sessionId: 'main', patch: { text: 'Main from 0.2' } });
        seed.repository.writeExistingSessionDraft({ scope, sessionId: 'other', patch: { text: 'Other from 0.2' } });
        await seed.repository.flushSessionDraftLocally({ scope });
        // Rebuild the 0.2 layout (one `v: 2` record holding every replica) from the stored drafts.
        const rows = await storedRecords();
        const recordKey = [...rows.keys()][0]!.split('/')[0]!;
        const replicas = Object.fromEntries([...rows].map(([key, raw]) => [key.slice(recordKey.length + 1), JSON.parse(raw)]));
        await records.clearBrowserRecords();
        await records.writeBrowserRecord(recordKey, JSON.stringify({ v: 2, ordinaryEntryDraftId: null, replicas }));

        const [main, other] = await Promise.all([openTab(), openTab()]);
        main.repository.writeExistingSessionDraft({ scope, sessionId: 'main', patch: { text: 'Main in 0.3' } });
        await main.repository.flushSessionDraftLocally({ scope });
        other.repository.writeExistingSessionDraft({ scope, sessionId: 'other', patch: { text: 'Other in 0.3' } });
        await other.repository.flushSessionDraftLocally({ scope });
        const reopened = (await openTab()).repository;
        expect(reopened.getSessionComposerDraftSnapshot(scope, { kind: 'session', sessionId: 'main' })?.composer.text.value).toBe('Main in 0.3');
        expect(reopened.getSessionComposerDraftSnapshot(scope, { kind: 'session', sessionId: 'other' })?.composer.text.value).toBe('Other in 0.3');
        expect(JSON.parse((await storedRecords()).get(recordKey)!)).toEqual({ ordinaryEntryDraftId: null, v: 3 });
    });
});
