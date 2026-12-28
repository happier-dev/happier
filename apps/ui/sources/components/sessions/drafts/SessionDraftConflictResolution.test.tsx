import 'fake-indexeddb/auto';
import React from 'react';
import { act, type ReactTestInstance } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { installBrowserClipboardBoundary, renderScreen, standardCleanup } from '@/dev/testkit';
import { lightTheme } from '@/theme';
import type { SessionDraftConflictField } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { ComposerBannerCollapseProvider, useComposerBannerCollapse } from '@/components/sessions/composerBanners/ComposerBannerCollapseProvider';

const repositoryMocks = vi.hoisted(() => ({
    resolve: vi.fn<typeof import('@/sync/ops/sessionDrafts/sessionDraftRepository')['resolveSessionDraftConflict']>(async () => undefined),
}));
const clipboardMocks = vi.hoisted(() => ({ copy: vi.fn(async (_text: string) => true) }));
const viewport = vi.hoisted(() => ({ width: 1440, height: 900, scale: 1, fontScale: 1 }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    useWindowDimensions: () => viewport,
}));
beforeEach(() => installBrowserClipboardBoundary(async text => { await clipboardMocks.copy(text); }));

function readText(node: ReactTestInstance): string {
    return node.children.map((child) => typeof child === 'string' ? child : readText(child)).join('');
}

function flattenStyle(style: unknown): Record<string, unknown> {
    if (Array.isArray(style)) return Object.assign({}, ...style.map((entry) => flattenStyle(entry)));
    return typeof style === 'object' && style !== null ? style as Record<string, unknown> : {};
}

vi.mock('@/sync/ops/sessionDrafts/sessionDraftRepository', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/sync/ops/sessionDrafts/sessionDraftRepository')>()),
    resolveSessionDraftConflict: repositoryMocks.resolve,
}));
vi.mock('expo-clipboard', () => ({ setStringAsync: clipboardMocks.copy }));
vi.mock('@/text', () => ({ t: (key: string) => key }));
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

describe('SessionDraftConflictResolution', () => {
    afterEach(() => {
        standardCleanup();
        Object.assign(viewport, { width: 1440, height: 900 });
        repositoryMocks.resolve.mockClear();
        clipboardMocks.copy.mockClear();
    });

    it('delegates semantic resolution while copy mine remains non-mutating', async () => {
        const { SessionDraftConflictResolution } = await import('./SessionDraftConflictResolution');
        const scope = { serverId: 'server-a', accountId: 'account-a' };
        const address = { kind: 'session' as const, sessionId: 'session-a' };
        const screen = await renderScreen(
            <SessionDraftConflictResolution
                scope={scope}
                address={address}
                conflict={{
                    fields: [{
                        fieldId: 'composer.text',
                        path: { kind: 'composer', field: 'text' },
                        mine: 'Keep my local prompt',
                        synced: 'Use the remote prompt',
                    }],
                }}
            />,
        );

        expect(screen.findByTestId('session-draft-conflict:composer.text')).toBeTruthy();
        expect(screen.findByTestId('session-draft-conflict:composer.text')?.props).toMatchObject({
            role: 'alert',
            accessibilityLiveRegion: 'assertive',
        });
        expect(screen.root.findAll((node) => Boolean(node.props.accessibilityLiveRegion))).toHaveLength(1);

        const mineLabel = screen.root.findAll((node) => node.props.children === 'sessionDrafts.conflict.mine')[0];
        const syncedLabel = screen.root.findAll((node) => node.props.children === 'sessionDrafts.conflict.synced')[0];
        expect(flattenStyle(mineLabel?.props.style)).toMatchObject({ color: lightTheme.colors.state.warning.textForeground });
        expect(flattenStyle(syncedLabel?.props.style)).toMatchObject({ color: lightTheme.colors.state.warning.textForeground });

        const useSynced = screen.findByTestId('session-draft-conflict-action:composer.text:use-synced');
        const keepDevice = screen.findByTestId('session-draft-conflict-action:composer.text:keep-device');
        const copyMine = screen.findByTestId('session-draft-conflict-action:composer.text:copy-mine');
        expect(flattenStyle(useSynced?.props.style({ pressed: false }))).toMatchObject({
            backgroundColor: lightTheme.colors.button.primary.background,
        });
        expect(flattenStyle(keepDevice?.props.style({ pressed: false }))).toMatchObject({
            backgroundColor: lightTheme.colors.button.secondary.background,
        });
        expect(flattenStyle(copyMine?.findByType('Text' as React.ElementType).props.style)).toMatchObject({
            color: lightTheme.colors.text.secondary,
        });

        await act(async () => useSynced?.props.onPress());
        expect(repositoryMocks.resolve).toHaveBeenCalledWith({
            scope,
            address,
            fieldId: 'composer.text',
            action: 'useSynced',
        });

        await act(async () => screen.findByTestId('session-draft-conflict-action:composer.text:keep-device')?.props.onPress());
        expect(repositoryMocks.resolve).toHaveBeenLastCalledWith({
            scope,
            address,
            fieldId: 'composer.text',
            action: 'keepDevice',
        });

        repositoryMocks.resolve.mockClear();
        await act(async () => screen.findByTestId('session-draft-conflict-action:composer.text:copy-mine')?.props.onPress());
        expect(clipboardMocks.copy).toHaveBeenCalledWith('Keep my local prompt');
        expect(repositoryMocks.resolve).not.toHaveBeenCalled();
    });

    it.each(['keep-device', 'use-synced'] as const)('compares computers from their own Homes and applies %s', async (action) => {
        const { SessionDraftConflictResolution } = await import('./SessionDraftConflictResolution');
        const drafts = await vi.importActual<typeof import('@/sync/ops/sessionDrafts/sessionDraftRepository')>('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const { createSessionDraftCipher } = await import('@/sync/encryption/sessionDraftEncryption');
        const { createSessionDraftAccountStorageFixture } = await import('@/dev/testkit/fixtures/sessionDraftFixtures');
        const { createMachineFixture, createMachineMetadataFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { storage } = await import('@/sync/domains/state/storage');
        const scope = { serverId: 'desk-home', accountId: 'account-a' };
        const address = { kind: 'newSession' as const,
            draftId: action === 'keep-device' ? 'a0cc9e5e-5982-4c35-906f-11842c54e68f' : '815c1f96-ffba-4064-861f-6a1e5c95cdd0' };
        const machineId = 'shared-machine-id';
        const machineTarget = (serverId: string) => ({ kind: 'machine' as const, target: { serverId, machineId } });
        const mine = machineTarget(scope.serverId);
        const synced = machineTarget('studio-home');
        const patch = (executionTarget: typeof mine) => ({
            scope, draftId: address.draftId, materializationIntent: 'userEdit' as const,
            patch: { text: 'Plan the next release', authoring: { executionTarget } },
        });
        const cipher = createSessionDraftCipher({ accountStorage: createSessionDraftAccountStorageFixture('plain'),
            getSessionContext: () => ({ mode: 'plain' }), randomBytes: length => new Uint8Array(length) });
        const data = new Map<string, string>();
        const remoteAuthor = drafts.createSessionDraftRepository({ cipher, syncEnabled: false,
            storage: { getString: key => data.get(key), getAllKeys: () => [...data.keys()],
                set: (key, value) => data.set(key, value), delete: key => data.delete(key) } });
        const seal = async () => {
            const document = remoteAuthor.getSessionDraftSnapshot(scope, address)?.document;
            if (!document) throw new Error('Expected a draft from the other device');
            return cipher.seal(address, document);
        };
        remoteAuthor.writeNewSessionDraft(patch(machineTarget('original-home')));
        const initialContent = await seal();
        let record = { address, content: initialContent, revision: 1, createdAt: 1, updatedAt: 1 };
        const before = storage.getState();
        drafts.resetSessionDraftRepositoryForTests();
        try {
            drafts.configureSessionDraftRepository({ scope, cipher, syncEnabled: true, transport: {
                list: async () => ({ items: [] }),
                read: async () => ({ status: 'present', record }),
                mutate: async ({ content }) => ({
                    status: 'updated', record: { ...record, content, revision: record.revision + 1 },
                }),
            } });
            await drafts.materializeExactSessionDraft(scope, address);
            drafts.writeNewSessionDraft(patch(mine));
            remoteAuthor.writeNewSessionDraft(patch(synced));
            record = { ...record, revision: 2, updatedAt: 2, content: await seal() };
            await drafts.materializeExactSessionDraft(scope, address);
            const conflict = drafts.getSessionDraftSnapshot(scope, address)?.conflict;
            if (!conflict) throw new Error('Expected different computer choices to conflict');

            const computer = (displayName: string) => createMachineFixture({
                id: machineId, metadata: createMachineMetadataFixture({ displayName }),
            });
            storage.setState({
                machineListByServerId: { [mine.target.serverId]: [computer('Desk computer')], [synced.target.serverId]: [computer('Studio computer')] },
                machineListStatusByServerId: { [mine.target.serverId]: 'idle', [synced.target.serverId]: 'idle' },
            });
            const screen = await renderScreen(<SessionDraftConflictResolution scope={scope} address={address} conflict={conflict} />);
            const text = screen.getTextContent();
            expect(text).toContain('common.machine');
            expect(text).toContain('Desk computer');
            expect(text).toContain('Studio computer');

            repositoryMocks.resolve.mockImplementationOnce(drafts.resolveSessionDraftConflict);
            await act(async () => screen.findByTestId(`session-draft-conflict-action:${conflict.fields[0]!.fieldId}:${action}`)?.props.onPress());
            const { readNewSessionDraftProjectionFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
            const reopened = readNewSessionDraftProjectionFromRepository({ scope, draftId: address.draftId });
            expect(reopened?.conflict).toBeNull();
            expect(reopened?.draft.executionTarget).toEqual(action === 'keep-device' ? mine : synced);
            await screen.unmount();
        } finally {
            drafts.resetSessionDraftRepositoryForTests();
            storage.setState({ machineListByServerId: before.machineListByServerId,
                machineListStatusByServerId: before.machineListStatusByServerId });
        }
    });

    it('reads both versions of every kind of field in words, never as data', async () => {
        const { SessionDraftConflictResolution } = await import('./SessionDraftConflictResolution');
        const ref = 'attachment:00000000-0000-4000-8000-000000000001';
        const token = `[note.txt](happier-ref:${ref})`;
        const modelRef = { v: 1, updatedAt: 1, ref: { agentTargetKey: 'agent:claude', providerConnectionId: null, modelId: 'claude-haiku-4-5' } };
        const shown = async (path: SessionDraftConflictField['path'], mine: SessionDraftConflictField['mine'], synced: SessionDraftConflictField['synced']) => {
            const screen = await renderScreen(<SessionDraftConflictResolution
                scope={{ serverId: 'server-a', accountId: 'account-a' }} address={{ kind: 'session', sessionId: 'session-a' }}
                conflict={{ fields: [{ fieldId: 'field', path, mine, synced }] }} />);
            const text = screen.getTextContent();
            await screen.unmount();
            return text;
        };

        const files = await shown({ kind: 'composer', field: 'mentions' },
            [{ kind: 'happier.attachment', ref, label: 'note.txt', tokenText: token, start: 0, end: token.length }], []);
        expect(files).toContain('sessionDrafts.conflict.field.mentions');
        expect(files).toContain('composerReferences.kindFile · note.txt');
        expect(files).toContain('sessionDrafts.conflict.empty');
        expect(files).not.toMatch(/[[{]|attachment:/);

        const message = await shown({ kind: 'composer', field: 'text' }, `Read ${token} please`, '  ');
        expect(message).toContain('note.txt');
        expect(message).toContain('please');
        expect(message).not.toContain('happier-ref');
        expect(message).toContain('sessionDrafts.conflict.empty');

        expect(await shown({ kind: 'authoring', fieldId: 'permissionMode' }, 'yolo', 'default'))
            .toContain('agentInput.permissionMode.yolo');
        const model = await shown({ kind: 'authoring', fieldId: 'modelSelection' }, modelRef, null);
        expect(model).toContain('agentInput.model.sectionTitle');
        expect(model).toContain('Haiku 4.5');

        const unknown = await shown({ kind: 'extension', pluginId: 'acme', fieldId: 'board' }, { rows: [1] }, null);
        expect(unknown).toContain('sessionDrafts.conflict.unreadable');
        expect(unknown).not.toContain('rows');
    });

    it.each([
        { where: 'late in one long paragraph', shared: 'The same words again and again. '.repeat(30) },
        { where: 'after many lines', shared: 'A line both versions have\n'.repeat(12) },
        { where: 'after a chip', shared: `${'The same words again. '.repeat(20)}[note.txt](happier-ref:attachment:00000000-0000-4000-8000-000000000001) ` },
        { where: 'at the start', shared: '' },
    ])('brings the first difference into the lines each version shows: $where', async ({ shared }) => {
        const { SessionDraftConflictResolution } = await import('./SessionDraftConflictResolution');
        const mine = `${shared}ends on Friday`;
        const screen = await renderScreen(<SessionDraftConflictResolution
            scope={{ serverId: 'server-a', accountId: 'account-a' }} address={{ kind: 'session', sessionId: 'session-a' }}
            conflict={{ fields: [{ fieldId: 'composer.text', path: { kind: 'composer', field: 'text' }, mine, synced: `${shared}starts on Monday` }] }} />);
        const [shownMine, shownSynced] = screen.root.findAll((node) => String(node.type) === 'Text' && node.props.numberOfLines === 4)
            .map((node) => readText(node));
        for (const [shown, own] of [[shownMine!, 'ends on Friday'], [shownSynced!, 'starts on Monday']] as const) {
            expect(shown).toContain(own);
            const lead = shown.slice(0, shown.indexOf(own));
            // Two lines of the narrowest column at most, so the difference stands above the cut.
            expect(lead.length).toBeLessThanOrEqual(50);
            expect(lead.split('\n').length).toBeLessThanOrEqual(2);
            expect(shown).not.toContain('happier-ref');
        }
        await act(async () => screen.findByTestId('session-draft-conflict-action:composer.text:copy-mine')?.props.onPress());
        expect(clipboardMocks.copy).toHaveBeenLastCalledWith(mine);
        await screen.unmount();
    });

    it('keeps only the selected version open when switching long drafts on a phone', async () => {
        Object.assign(viewport, { width: 390, height: 844 });
        const { SessionDraftConflictResolution } = await import('./SessionDraftConflictResolution');
        const shared = 'Unser Frühlingsgarten\n' + 'Eine Reihe Salbei am Brunnen.\n'.repeat(12);
        const screen = await renderScreen(<SessionDraftConflictResolution
            scope={{ serverId: 'server-a', accountId: 'account-a' }} address={{ kind: 'session', sessionId: 'session-a' }}
            conflict={{ fields: [{ fieldId: 'composer.text', path: { kind: 'composer', field: 'text' },
                mine: shared + 'Sonntag', synced: shared + 'Samstag' }] }} />);
        const toggle = (side: string) => screen.findByTestId(`draft-comparison-${side}`)!;
        for (const [open, closed] of [['draft', 'other'], ['other', 'draft'], ['draft', 'other']] as const) {
            await act(async () => toggle(open).props.onPress());
            expect(readText(toggle(open))).toContain(shared);
            expect(toggle(closed).props.accessibilityState).toMatchObject({ expanded: false });
        }
        await screen.unmount();
    });

    it('opens both clipped drafts from the beginning independently and leaves a fitting version as text', async () => {
        const { SessionDraftConflictResolution, SessionDraftConflictComparison } = await import('./SessionDraftConflictResolution');
        const shared = 'Opening paragraph\n' + 'Shared line\n'.repeat(12);
        const mine = shared + 'Friday';
        const synced = shared + 'Monday';
        const screen = await renderScreen(<SessionDraftConflictResolution
            scope={{ serverId: 'server-a', accountId: 'account-a' }} address={{ kind: 'session', sessionId: 'session-a' }}
            conflict={{ fields: [{ fieldId: 'composer.text', path: { kind: 'composer', field: 'text' }, mine, synced }] }} />);
        const toggle = (side: string) => screen.findByTestId(`draft-comparison-${side}`);
        expect(toggle('draft')?.props.accessibilityState).toMatchObject({ expanded: false });
        await act(async () => toggle('draft')!.props.onPress());
        expect(readText(toggle('draft')!)).toContain(mine);
        expect(readText(toggle('other')!)).not.toContain(shared);
        await act(async () => toggle('other')!.props.onPress());
        await act(async () => toggle('draft')!.props.onPress());
        expect(readText(toggle('draft')!)).not.toContain(shared);
        expect(readText(toggle('other')!)).toContain(synced);

        await screen.update(<SessionDraftConflictComparison draftLabel="Draft" draftText="Short" otherLabel="Link" otherText={mine} />);
        const layout = (height: number) => ({ nativeEvent: { layout: { height } } });
        await act(async () => {
            for (const side of ['draft', 'other']) {
                screen.findByTestId(`draft-comparison-${side}-preview`)!.props.onLayout(layout(side === 'draft' ? 20 : 80));
                screen.findByTestId(`draft-comparison-${side}-measure`)!.props.onLayout(layout(side === 'draft' ? 20 : 280));
            }
        });
        expect(toggle('draft')).toBeNull();
        expect(toggle('other')?.props.accessibilityState).toMatchObject({ expanded: false });
        await screen.unmount();
    });

    it('collapses only its own composer banner and resets for a materially new conflict', async () => {
        const { useSessionDraftConflictComposerBanner } = await import('./SessionDraftConflictResolution');
        const first = {
            fields: [{
                fieldId: 'composer.text',
                path: { kind: 'composer' as const, field: 'text' as const },
                mine: 'mine',
                synced: 'synced',
            }],
        };
        let conflict = first;

        function Harness() {
            const presentation = useSessionDraftConflictComposerBanner(conflict);
            const otherBanner = useComposerBannerCollapse('usageLimitRecovery');
            return React.createElement('ConflictState', {
                testID: 'conflict-state',
                collapsed: presentation.collapsed,
                hasBadge: presentation.statusBadge !== null,
                expanded: presentation.statusBadge?.accessibilityState?.expanded,
                onClick: presentation.hide,
                onBadgePress: () => presentation.statusBadge?.onPress?.(),
                onDoubleClick: otherBanner.toggle,
            });
        }

        const screen = await renderScreen(
            <ComposerBannerCollapseProvider><Harness /></ComposerBannerCollapseProvider>,
        );
        const state = () => screen.findByTestId('conflict-state');
        expect(state()?.props.collapsed).toBe(false);
        // The expanded conflict speaks alone; its badge appears only once it is hidden.
        expect(state()?.props.hasBadge).toBe(false);

        act(() => state()?.props.onDoubleClick());
        expect(state()?.props.collapsed).toBe(false);

        act(() => state()?.props.onClick());
        expect(state()?.props.collapsed).toBe(true);
        expect(state()?.props.hasBadge).toBe(true);
        expect(state()?.props.expanded).toBe(false);

        act(() => state()?.props.onBadgePress());
        expect(state()?.props.collapsed).toBe(false);
        expect(state()?.props.hasBadge).toBe(false);

        act(() => state()?.props.onClick());
        expect(state()?.props.collapsed).toBe(true);

        conflict = {
            fields: [{ ...first.fields[0], synced: 'new synced value' }],
        };
        await act(async () => screen.tree.update(
            <ComposerBannerCollapseProvider><Harness /></ComposerBannerCollapseProvider>,
        ));
        expect(state()?.props.collapsed).toBe(false);
    });
});
