import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { API_TOKEN_FULL_GRANT_V1, ApiTokenGrantV1Schema, type ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { MANAGED_SESSION_HOOKS_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';

import { resolveActionSettingsPlacement } from '@/components/settings/actions/actionSettingsFamily';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { getPreferredLanguage, preloadTranslations, t } from '@/text';
import { commitPreferredLanguage } from '@/text/preferredLanguage';
// Count the render of an unchanged Account fact through the Text boundary.
const factDraws = vi.hoisted(() => [] as string[]);
vi.mock('@/components/ui/text/Text', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/components/ui/text/Text')>();
    return { ...actual, Text: (props: React.ComponentProps<typeof actual.Text>) => {
        if (typeof props.testID === 'string' && props.testID.startsWith('api-token-grant-action-result:')) {
            factDraws.push(props.testID);
        }
        return <actual.Text {...props} />;
    } };
});

// Count Action items at the shared row boundary. The grant's scope controls are separate.
const drawn = vi.hoisted(() => ({ rows: 0, ids: [] as string[] }));

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@legendapp/list/react-native', async () =>
    (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true, memoizeItems: true }));
vi.mock('@/components/ui/lists/Item', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/components/ui/lists/Item')>();
    return { ...actual, Item: React.memo(function CountedItem(props: React.ComponentProps<typeof actual.Item>) {
        if (typeof props.testID === 'string' && props.testID.startsWith('action-picker.action:')) {
            drawn.rows += 1;
            drawn.ids.push(props.testID);
        }
        return <actual.Item {...props} />;
    }) };
});

const { ApiTokenGrantApproveRow, ApiTokenGrantEditor, ApiTokenGrantPickerBody } = await import('./ApiTokenGrantEditor');

afterEach(() => { standardCleanup(); });

const PICKER = 'api-token-grant-actions-picker';
const row = (id: string) => `action-picker.action:${id}`;

function mountPicker(actions: NonNullable<ApiTokenGrantV1['actions']>,
    profile?: Pick<ApiTokenGrantV1, 'approvalProfile' | 'actionPolicy' | 'approvalProfileUnavailable'>) {
    return mountGrant({ ...API_TOKEN_FULL_GRANT_V1, actions, ...profile });
}

async function mountGrant(initialGrant: ApiTokenGrantV1) {
    let grant = initialGrant;
    const changes: ApiTokenGrantV1[] = [];
    function Host() {
        const [value, setValue] = React.useState(grant);
        return <ApiTokenGrantEditor value={value} picker="actionList" onPickerChange={() => {}} label="Zed" expiresAt={null}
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

it('removes one missing Session without clearing the other saved target', async () => {
    const saved: ApiTokenGrantV1 = {
        ...API_TOKEN_FULL_GRANT_V1,
        targets: { sessions: ['deleted-session', 'other-session'], machines: [] },
    };
    let grant = saved;
    function Host() {
        const [value, setValue] = React.useState(saved);
        return <ApiTokenGrantPickerBody picker="targets" name="Zed" value={value}
            onChange={(next) => { grant = next; setValue(next); }} onPickerChange={() => {}} />;
    }
    const screen = await renderScreen(<Host />);
    expect(screen.getTextContent()).toContain(t('settings.session'));
    await screen.pressByTestIdAsync('api-token-grant-session:deleted-session');
    expect(screen.findByTestId('api-token-grant-session:deleted-session')).toBeNull();
    expect(screen.findByTestId('api-token-grant-session:other-session')).toBeTruthy();
    expect(grant.targets?.sessions).toEqual(['other-session']);
});

describe('choosing a token’s Actions', () => {
    const custom: ApiTokenGrantV1 = { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [] } };
    const oauth = { resource: 'https://home.example.test/mcp', scope: 'mcp' };

    it('offers an unselected MCP-only Action in consent and saved assistant access, with API keys excluded', async () => {
        const id = MANAGED_SESSION_HOOKS_ACTION_ID_V1;
        const consent = await renderScreen(<ApiTokenGrantPickerBody picker="actionList" name="Zed" audience="mcp"
            value={custom} onChange={() => {}} onPickerChange={() => {}} />);
        await act(async () => { consent.findByTestId(`${PICKER}.search`)!.props.onChangeText(id); });
        expect(consent.findByTestId(row(id))).toBeTruthy();
        await consent.unmount();

        const key = await mountGrant(custom);
        await key.search(id);
        expect(key.screen.findByTestId(row(id))).toBeNull();
        await key.screen.unmount();

        const assistant = await mountGrant({ ...custom, oauth });
        await assistant.search(id);
        expect(assistant.screen.findByTestId(row(id))).toBeTruthy();
        await assistant.screen.pressByTestIdAsync(row(id));
        expect(assistant.actions().ids).toEqual([id]);
    });

    it('shows MCP Account Off on a saved assistant when the same Action is available to an API key', async () => {
        const { storage } = await import('@/sync/domains/state/storageStore');
        const before = storage.getState().settings;
        const result = 'api-token-grant-action-result:session.list';
        try {
            await act(async () => { storage.setState({ settings: { ...before, actionsSettingsV1: normalizeActionsSettingsV1({
                v: 1, actions: { 'session.list': { disabledSurfaces: ['mcp'] } },
            }) } }); });
            const key = await mountGrant(custom);
            expect(key.screen.findByTestId(row('session.list'))).toBeTruthy();
            expect(key.screen.findByTestId(result)).toBeNull();
            await key.screen.unmount();

            const assistant = await mountGrant({ ...custom, oauth });
            expect(assistant.screen.findByTestId(result)?.props.children).toBe(t('actionPicker.accountOff'));
        } finally {
            await act(async () => { storage.setState({ settings: before }); });
        }
    });

    it.each([['API key', {}], ['assistant', { oauth }]] as const)('says which Actions don’t work with the computers chosen for an %s', async (_name, connection) => {
        const chosen = await mountGrant({ ...custom, ...connection, targets: { sessions: [], machines: ['computer-1'] } });
        const fact = async (picker: typeof chosen, id: string) => {
            await picker.search(id);
            expect(picker.screen.findByTestId(row(id)), id).toBeTruthy();
            return picker.screen.findByTestId(`api-token-grant-action-result:${id}`)?.props.children;
        };
        for (const id of ['workflow.trigger.remove', 'artifact.list']) expect(await fact(chosen, id), id).toBe(t('actionPicker.outsideLimit'));
        for (const id of ['session.status.get', 'workflow.run.start']) expect(await fact(chosen, id), id).not.toBe(t('actionPicker.outsideLimit'));
        await chosen.screen.unmount();
        const everywhere = await mountGrant({ ...custom, ...connection });
        for (const id of ['workflow.trigger.remove', 'artifact.list']) expect(await fact(everywhere, id), id).not.toBe(t('actionPicker.outsideLimit'));
    });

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
        expect(picker.screen.findByTestId(`${PICKER}.summary.undo`)).toBeTruthy();
        await picker.screen.pressByTestIdAsync(row('scm.worktree.remove'));
        expect(picker.actions().ids).toContain('scm.worktree.remove');
        expect(picker.screen.findByTestId(`${PICKER}.summary.undo`)).toBeNull();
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
    it('counts full-catalog headings for one draft toggle without visiting the displayed options again', async () => {
        const { SelectionList } = await import('@/components/ui/selectionList/SelectionList');
        const picker = await mountPicker({ families: [], ids: [] });
        const sections = picker.screen.findAllByType(SelectionList)[0]!.props.rootStep.sections as readonly {
            id: string;
            filterOptions?: () => readonly unknown[];
        }[];
        const displayedGroups = new Set(sections.flatMap(section => section.filterOptions ? [section.filterOptions()] : []));
        expect([...displayedGroups].reduce((count, options) => count + options.length, 0)).toBeGreaterThan(300);
        const reduce = Array.prototype.reduce;
        let optionVisits = 0;
        const spy = vi.spyOn(Array.prototype, 'reduce').mockImplementation(function (this: unknown[], ...args: unknown[]) {
            if (displayedGroups.has(this)) optionVisits += this.length;
            return Reflect.apply(reduce, this, args);
        });
        try {
            await picker.screen.pressByTestIdAsync(row('session.list'));
        } finally {
            spy.mockRestore();
        }
        expect(picker.actions().ids).toEqual(['session.list']);
        const category = resolveActionSettingsPlacement('session.list').category;
        const total = sections.find((section) => section.id === category)?.filterOptions?.().length ?? 0;
        expect(total).toBeGreaterThan(0);
        expect(picker.screen.getTextContent()).toContain(t('actionPicker.countOf', { count: 1, total }));
        console.log('[action-picker] displayed options revisited for one heading recount', optionVisits);
        expect(optionVisits).toBe(0);
    });

    it('says what the Account answers on the line of facts under the title, in the person’s language', async () => {
        await Promise.all([preloadTranslations('en'), preloadTranslations('de')]);
        const original = getPreferredLanguage();
        const picker = await mountPicker({ families: [], ids: [] });
        try {
            for (const language of ['en', 'de'] as const) {
                await act(async () => { commitPreferredLanguage(language); });
                await picker.search('session.draft.delete');
                expect(picker.screen.findByTestId('api-token-grant-action-result:session.draft.delete')).not.toBeNull();
                expect(picker.screen.getTextContent().replace(/\s+/g, ' ')).toContain(
                    [t('actionPicker.changes'), t('actionPicker.risky'), t('actionPicker.accountAsks')].join(' · '));
            }
        } finally {
            await picker.screen.unmount();
            commitPreferredLanguage(original);
        }
    });

    it('updates the affected Account answer without redrawing an unchanged mounted fact', async () => {
        const { storage } = await import('@/sync/domains/state/storageStore');
        const before = storage.getState().settings;
        try {
            await act(async () => { storage.setState({ settings: { ...before, actionsSettingsV1: normalizeActionsSettingsV1({ v: 1, actions: {
                'session.list': { enabled: false }, 'session.status.get': { enabled: false },
            } }) } }); });
            const picker = await mountPicker({ families: [], ids: [] });
            const result = (id: string) => picker.screen.findByTestId(`api-token-grant-action-result:${id}`);
            expect(result('session.list')?.props.children).toBe(t('actionPicker.accountOff'));
            expect(result('session.status.get')?.props.children).toBe(t('actionPicker.accountOff'));
            factDraws.length = 0;
            await act(async () => { storage.setState({ settings: { ...before, actionsSettingsV1: normalizeActionsSettingsV1({ v: 1, actions: {
                'session.status.get': { enabled: false },
            } }) } }); });
            expect(result('session.list')).toBeNull();
            expect(result('session.status.get')?.props.children).toBe(t('actionPicker.accountOff'));
            const unchanged = factDraws.filter(id => id === 'api-token-grant-action-result:session.status.get').length;
            console.log('[action-picker] renders of the unchanged Account fact after a neighbour policy edit', unchanged);
            expect(unchanged).toBe(0);
        } finally {
            await act(async () => { storage.setState({ settings: before }); });
        }
    });

    it('redraws one row for one toggle, and writes one draft change', async () => {
        const picker = await mountPicker({ families: [], ids: [] });
        const total = drawn.rows;
        drawn.rows = 0;
        drawn.ids.length = 0;
        await act(async () => {
            const target = picker.screen.findByTestId(row('session.list')) ?? picker.screen.findByTestId('api-token-grant-action:session.list');
            target!.props.onPress();
        });
        console.log(`[action-picker] rows drawn: open=${total} toggle=${drawn.rows}`, drawn.ids);
        expect(picker.changes).toHaveLength(1);
        expect(drawn.rows).toBeLessThanOrEqual(2);
    });
});

describe('a large selection', () => {
    it('holds 300 selected Actions: says how many and in how many categories, shows the risky ones on request, and redraws one row per toggle', async () => {
        const { readApiTokenGrantActionCatalog } = await import('./apiTokenGrantCatalog');
        const items = [...readApiTokenGrantActionCatalog().byId.values()].filter((item) => !item.personOnly && !item.category.startsWith('plugin:'));
        const risky = items.find((item) => item.risky)!;
        const ids = [risky.id, ...items.filter((item) => item.id !== risky.id && item.id !== 'session.list').slice(0, 299).map((item) => item.id)];
        const categories = new Set(ids.map((id) => readApiTokenGrantActionCatalog().byId.get(id)!.category)).size;
        const picker = await mountPicker({ families: [], ids });
        const summary = () => String(picker.screen.findByTestId(`${PICKER}.summary`) ? picker.screen.getTextContent() : '');
        expect(summary()).toContain(t('actionPicker.selectedInCategories', { count: 300, categories }));
        drawn.rows = 0;
        await act(async () => { picker.screen.findByTestId(row('session.list'))!.props.onPress(); });
        console.log(`[action-picker] 300 selected, rows drawn for one toggle: ${drawn.rows}`);
        expect(drawn.rows).toBeLessThanOrEqual(2);
        expect(picker.actions().ids).toHaveLength(301);
        await picker.screen.pressByTestIdAsync(`${PICKER}.summary.show-risky`);
        expect(picker.screen.findByTestId(row('session.list'))).toBeNull();
        expect(picker.screen.findByTestId(row(risky.id))).not.toBeNull();
    });
});

describe('a stored Off row', () => {
    it('draws as Off with no Ask first or Allowed, and a tick elsewhere keeps it', async () => {
        let grant: ApiTokenGrantV1 = { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['session.list'] },
            actionPolicy: { 'session.list': { enabled: false } } };
        function Host() {
            const [value, setValue] = React.useState(grant);
            return <ApiTokenGrantEditor value={value} picker="actionList" onPickerChange={() => {}} label="Zed" expiresAt={null}
                onChange={(next) => { grant = next; setValue(next); }} />;
        }
        const screen = await renderScreen(<Host />);
        await act(async () => { await Promise.resolve(); });
        expect(screen.findByTestId('action-picker.mode:session.list:allowed')).toBeNull();
        expect(screen.findByTestId('api-token-grant-action-result:session.list')?.props.children).toBe(t('settingsActions.modes.off'));
        await act(async () => { screen.findByTestId(row('session.status.get'))!.props.onPress(); });
        expect(grant.actionPolicy).toEqual({ 'session.list': { enabled: false } });
    });
});

describe('Ask first on a key’s own Action', () => {
    it('is stored with the key for both ways it calls, read back on reopening, and gone with the Action', async () => {
        const picker = await mountPicker({ families: [], ids: ['session.stop'] });
        await picker.screen.pressByTestIdAsync('action-picker.mode:session.stop:ask_first');
        const asks = picker.changes.at(-1)!;
        expect(asks.actionPolicy).toEqual({ 'session.stop': { approvalRequiredSurfaces: ['api', 'mcp'] } });
        const savedGrant = ApiTokenGrantV1Schema.parse(JSON.parse(JSON.stringify(asks)));
        await act(async () => { picker.screen.tree.unmount(); });

        const reopened = await mountGrant(savedGrant);
        const askFirst = reopened.screen.findByTestId('action-picker.mode:session.stop:ask_first');
        expect(askFirst?.props.accessibilityState?.checked).toBe(true);
        expect(reopened.actions()).toEqual({ families: [], ids: ['session.stop'] });
        await reopened.screen.pressByTestIdAsync('action-picker.mode:session.stop:allowed');
        expect(reopened.changes.at(-1)!.actionPolicy).toBeUndefined();
        expect(reopened.actions()).toEqual({ families: [], ids: ['session.stop'] });
        await reopened.screen.pressByTestIdAsync('action-picker.mode:session.stop:ask_first');
        await reopened.screen.pressByTestIdAsync(row('session.stop'));
        expect(reopened.changes.at(-1)!.actionPolicy).toBeUndefined();
    });

    it('offers no choice on an Action a whole group covers', async () => {
        const family = resolveActionSettingsPlacement('artifact.folders.list').protocolFamily!;
        const picker = await mountPicker({ families: [family], ids: [] });
        expect(picker.screen.findByTestId('action-picker.mode:artifact.folders.list:ask_first')).toBeNull();
    });
});

describe('an Action’s details and the Show only filter', () => {
    const showOnly = async (picker: Awaited<ReturnType<typeof mountPicker>>, id: string) => {
        const { SelectionList } = await import('@/components/ui/selectionList/SelectionList');
        const filters = picker.screen.findAllByType(SelectionList)[0]!.props.filters as readonly { id: string; onChange?: (id: string) => void }[];
        await act(async () => { filters.find((filter) => filter.id === 'show-only')!.onChange!(id); });
    };

    it('opens over the list and comes back to the same search and selection', async () => {
        const picker = await mountPicker({ families: [], ids: ['session.list'] });
        await picker.search('session.list');
        await picker.screen.pressByTestIdAsync('action-picker.details:session.list');
        const details = picker.screen.findByTestId(`${PICKER}.details`)!;
        expect(details).not.toBeNull();
        expect(picker.screen.getTextContent()).toContain(getActionSpec('session.list').title);
        expect(picker.screen.findByTestId('action-picker.details.account')).not.toBeNull();
        expect(picker.changes).toHaveLength(0);
        await picker.screen.pressByTestIdAsync(`${PICKER}.details.back`);
        expect(picker.screen.findByTestId(`${PICKER}.details`)).toBeNull();
        expect(picker.screen.findByTestId(`${PICKER}.search`)!.props.value).toBe('session.list');
        expect(picker.screen.findByTestId(row('artifact.folders.list'))).toBeNull();
    });

    it('shows an Action only the person can run when looked for, and never selects it', async () => {
        const { listActionSpecsForSurface } = await import('@happier-dev/protocol/actions/actionSpecs');
        const { readApiTokenGrantActionCatalog } = await import('./apiTokenGrantCatalog');
        const personOnly = listActionSpecsForSurface('api').find((spec) => readApiTokenGrantActionCatalog().byId.get(spec.id)?.personOnly)!;
        const picker = await mountPicker({ families: [], ids: [] });
        expect(Boolean(picker.screen.findByTestId(row(personOnly.id)))).toBe(false);
        await showOnly(picker, 'person');
        expect(picker.screen.findByTestId(row(personOnly.id))?.props.disabled).toBe(true);
        const { category } = readApiTokenGrantActionCatalog().byId.get(personOnly.id)!;
        expect(picker.screen.findByTestId(`${PICKER}.select:${category}`)).toBeNull();
        await showOnly(picker, 'all');
        await picker.screen.pressByTestIdAsync(`${PICKER}.select:${category}`);
        expect(picker.actions().ids).not.toContain(personOnly.id);
        expect(picker.actions().ids.length).toBeGreaterThan(0);
    });

    it('narrows to risky Actions, and to none when the Account has none off', async () => {
        const picker = await mountPicker({ families: [], ids: [] });
        await showOnly(picker, 'risky');
        const { readApiTokenGrantActionCatalog } = await import('./apiTokenGrantCatalog');
        const catalog = readApiTokenGrantActionCatalog();
        const shown = new Set(picker.screen.findAll((node) => /^action-picker\.action:/.test(String(node.props?.testID ?? ''))).map((node) => String(node.props.testID).slice('action-picker.action:'.length)));
        expect(shown.size).toBeGreaterThan(0);
        for (const id of shown) expect(catalog.byId.get(id)?.risky, id).toBe(true);
        await showOnly(picker, 'off');
        expect(picker.screen.findAll((node) => /^action-picker\.action:/.test(String(node.props?.testID ?? '')))).toHaveLength(0);
    });
});

it.each([
    [true, null, 'onWithBackgroundRuns'],
    [true, ['default'], 'on'],
    [false, null, 'off'],
] as const)('explains where a connected assistant can approve (%s, %j)', async (approve, permissionModes, message) => {
    await preloadTranslations('en');
    const grant: ApiTokenGrantV1 = { ...API_TOKEN_FULL_GRANT_V1, approve,
        permissionModes: permissionModes ? [...permissionModes] : null,
        oauth: { resource: 'https://home.example.test/mcp', scope: 'mcp:tools' } };
    const screen = await renderScreen(<ApiTokenGrantApproveRow value={grant} onChange={() => {}} />);
    expect(screen.getTextContent()).toContain(t(`settingsApiTokens.grant.approve.${message}`));
});

describe('choosing what a limited token may do', () => {
    it('says whose access messages use only while the token can send them', async () => {
        await preloadTranslations('en');
        const sentence = 'The Agent carries out messages sent with this token with your access.';
        const editorFor = async (ids: string[]) => await renderScreen(<ApiTokenGrantEditor picker={null} onPickerChange={() => {}}
            label="Zed" expiresAt={null} onChange={() => {}} value={{ ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids } }} />);
        const sends = await editorFor(['session.message.send']);
        expect(sends.getTextContent()).toContain(sentence);
        await sends.unmount();
        const reads = await editorFor(['session.list']);
        expect(reads.getTextContent()).not.toContain(sentence);
    });
});
