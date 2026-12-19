import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { API_TOKEN_FULL_GRANT_V1, type ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';

import { resolveActionSettingsPlacement } from '@/components/settings/actions/actionSettingsFamily';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { getPreferredLanguage, preloadTranslations, t } from '@/text';
import { commitPreferredLanguage } from '@/text/preferredLanguage';

// One count per drawn row: every row of either list is the shared `Item`.
const drawn = vi.hoisted(() => ({ rows: 0 }));

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@legendapp/list/react-native', async () =>
    (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true, memoizeItems: true }));
vi.mock('@/components/ui/lists/Item', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/components/ui/lists/Item')>();
    return { ...actual, Item: React.memo(function CountedItem(props: React.ComponentProps<typeof actual.Item>) {
        drawn.rows += 1;
        return <actual.Item {...props} />;
    }) };
});

const { ApiTokenGrantEditor } = await import('./ApiTokenGrantEditor');

afterEach(() => { standardCleanup(); });

const PICKER = 'api-token-grant-actions-picker';
const row = (id: string) => `action-picker.action:${id}`;

async function mountPicker(actions: NonNullable<ApiTokenGrantV1['actions']>,
    profile?: Pick<ApiTokenGrantV1, 'approvalProfile' | 'actionPolicy' | 'approvalProfileUnavailable'>) {
    let grant: ApiTokenGrantV1 = { ...API_TOKEN_FULL_GRANT_V1, actions, ...profile };
    const changes: ApiTokenGrantV1[] = [];
    function Host() {
        const [value, setValue] = React.useState(grant);
        return <ApiTokenGrantEditor value={value} picker="actions" onPickerChange={() => {}} label="Zed" expiresAt={null}
            onChange={(next) => { grant = next; changes.push(next); setValue(next); }} />;
    }
    const screen = await renderScreen(<Host />);
    await act(async () => { await Promise.resolve(); });
    return {
        screen, changes,
        actions: () => grant.actions!,
        search: async (text: string) => {
            await act(async () => { screen.findByTestId(`${PICKER}.search`)!.props.onChangeText(text); });
        },
    };
}

describe('choosing a token’s Actions', () => {
    it('replaces stopped Profile rules with only the Action picked by hand', async () => {
        const picker = await mountPicker({ families: [], ids: ['artifact.list'] }, {
            approvalProfile: { profileId: 'profile-1', profileRevision: { headerVersion: 1, bodyVersion: 1 } },
            actionPolicy: { 'artifact.list': { approvalRequiredSurfaces: ['mcp'] } },
            approvalProfileUnavailable: 'deleted',
        });
        await picker.screen.pressByTestIdAsync(row('session.list'));
        expect(picker.changes).toEqual([{ ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['session.list'] } }]);
    });

    it('follows a committed language change in the open token Action picker', async () => {
        await Promise.all([preloadTranslations('en'), preloadTranslations('de')]);
        const original = getPreferredLanguage();
        await act(async () => { commitPreferredLanguage('en'); });
        const picker = await mountPicker({ families: [], ids: [] });
        try {
            await picker.search('session.fork');
            const englishDescription = t('actionPresentation.descriptions.session_fork');
            const englishTitle = t('sessionInfo.forkSession');
            expect(picker.screen.getTextContent()).toContain(englishDescription);
            expect(picker.screen.getTextContent()).toContain(englishTitle);

            await act(async () => { commitPreferredLanguage('de'); });
            const germanDescription = t('actionPresentation.descriptions.session_fork');
            const germanTitle = t('sessionInfo.forkSession');
            expect(germanDescription).not.toBe(englishDescription);
            expect(germanTitle).not.toBe(englishTitle);
            expect(picker.screen.getTextContent()).toContain(germanDescription);
            expect(picker.screen.getTextContent()).toContain(germanTitle);
            expect(picker.screen.getTextContent()).not.toContain(englishDescription);
            expect(picker.screen.getTextContent()).not.toContain(englishTitle);
            expect(picker.changes).toHaveLength(0);
        } finally {
            await picker.screen.unmount();
            commitPreferredLanguage(original);
        }
    });

    it('finds an Action by its id and grants exactly that one', async () => {
        const picker = await mountPicker({ families: [], ids: [] });
        await picker.search('session.list');
        expect(picker.screen.findByTestId(row('artifact.folders.list'))).toBeNull();
        await picker.screen.pressByTestIdAsync(row('session.list'));
        expect(picker.actions()).toEqual({ families: [], ids: ['session.list'] });
        await picker.screen.pressByTestIdAsync(row('session.list'));
        expect(picker.actions()).toEqual({ families: [], ids: [] });
    });

    it('selects only what a search shows in a category, as exact ids in one change, and takes it back with Undo', async () => {
        const picker = await mountPicker({ families: [], ids: ['session.list'] });
        await picker.search('worktree');
        const before = picker.changes.length;
        await picker.screen.pressByTestIdAsync(`${PICKER}.select:scm`);
        expect(picker.changes.length - before).toBe(1);
        const added = picker.actions().ids.filter((id) => id !== 'session.list');
        expect(added).toContain('scm.worktree.remove');
        expect(picker.actions().families).toEqual([]);
        for (const id of added) {
            const spec = getActionSpec(id as never);
            expect(`${spec.id} ${spec.title} ${spec.inputHints?.description ?? spec.description ?? ''}`.toLowerCase()).toContain('worktree');
        }
        await picker.screen.pressByTestIdAsync(`${PICKER}.summary.undo`);
        expect(picker.actions()).toEqual({ families: [], ids: ['session.list'] });
    });

    it('names and clears only the shown Actions when a category is narrowed', async () => {
        const picker = await mountPicker({ families: [], ids: ['session.list'] });
        await picker.search('worktree');
        const sectionAction = `${PICKER}.select:scm`;
        await picker.screen.pressByTestIdAsync(sectionAction);
        expect(picker.actions().ids).toContain('scm.worktree.remove');
        expect(picker.screen.findByTestId(sectionAction)?.props.accessibilityLabel)
            .toBe('Clear, Source control');
        await picker.screen.pressByTestIdAsync(sectionAction);
        expect(picker.actions()).toEqual({ families: [], ids: ['session.list'] });
    });

    it('keeps a stored whole group: its Actions stay with it, and only removing the group takes them away', async () => {
        const family = resolveActionSettingsPlacement('artifact.folders.list').protocolFamily!;
        const picker = await mountPicker({ families: [family], ids: [] });
        expect(picker.screen.findByTestId(row('artifact.folders.list'))?.props.disabled).toBe(true);
        await picker.screen.pressByTestIdAsync(row('session.list'));
        expect(picker.actions()).toEqual({ families: [family], ids: ['session.list'] });
        await picker.screen.pressByTestIdAsync(`${PICKER}.family:${family}`);
        expect(picker.actions()).toEqual({ families: [], ids: ['session.list'] });
    });

    it('shows an Action this app doesn’t list, so it can be removed', async () => {
        const picker = await mountPicker({ families: [], ids: ['acme.tools/actions/ship'] });
        const unlisted = `${PICKER}.unlisted:acme.tools/actions/ship`;
        expect(picker.screen.findByTestId(unlisted)).toBeTruthy();
        await picker.screen.pressByTestIdAsync(unlisted);
        expect(picker.actions()).toEqual({ families: [], ids: [] });
    });
});

describe('cost with the full catalog', () => {
    it('redraws one row for one toggle, and writes one draft change', async () => {
        const picker = await mountPicker({ families: [], ids: [] });
        const total = drawn.rows;
        drawn.rows = 0;
        await act(async () => {
            const target = picker.screen.findByTestId(row('session.list')) ?? picker.screen.findByTestId('api-token-grant-action:session.list');
            target!.props.onPress();
        });
        console.log(`[action-picker] rows drawn: open=${total} toggle=${drawn.rows}`);
        expect(picker.changes).toHaveLength(1);
        expect(drawn.rows).toBeLessThanOrEqual(2);
    });
});
