import { AccountSettingsV2UpdateRequestSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1 } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { afterEach, expect, it } from 'vitest';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { chooseDropdownMenuItem } from '@/dev/testkit/harness/dropdownMenuHarness';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { t } from '@/text';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { CoordinationSettingsView } = await import('./CoordinationSettingsView');
const { readRetainedAccountSettingsRaw, retainAccountSettingsRawSnapshot } = await import('@/sync/engine/settings/accountSettingsRawSnapshot');

const quietRow = 'settings-coordination-helper-quiet';
const collectRow = 'settings-coordination-collect-messages';

afterEach(async () => {
    standardCleanup();
    await homes.reset();
});

async function openPage(name: string, options: Readonly<{ stored: Record<string, unknown>; homeSettings?: Record<string, unknown> }>) {
    const accountId = `account-${name}`;
    const serverUrl = `https://${name}.test`;
    const serverId = await homes.addHome({ name: 'Home', serverUrl, accountId, currentAccount: true, accountEncryptionMode: 'plain' });
    let saved: Record<string, unknown> = options.stored;
    let version = 1;
    homes.answer(serverId, 'GET /v2/account/settings', { select: () => ({ body: { version, content: { t: 'plain', v: saved } } }) });
    homes.answer(serverId, 'POST /v1/home/governance/get', { body: { homeDefaults: options.homeSettings ? { settings: options.homeSettings } : null } });
    const roleChanges = { revision: 1, content: { t: 'plain', v: { key: 'role-overrides', value: { v: 1, overrides: {} } } } };
    homes.answer(serverId, PROMPT_LIBRARY_ROWS_ROUTE_V1, { body: { status: 'listed', rows: [{ key: 'role-overrides', ...roleChanges }] } });
    homes.answer(serverId, `${PROMPT_LIBRARY_ROWS_ROUTE_V1}/role-overrides`, { body: { status: 'present', ...roleChanges } });
    const writes: unknown[] = [];
    let held: Promise<void> | null = null;
    homes.answer(serverId, 'POST /v2/account/settings', { select: async input => {
        await held;
        const update = AccountSettingsV2UpdateRequestSchema.parse(input);
        if (update.content?.t !== 'plain') throw new Error('Expected plain settings');
        saved = update.content.v as Record<string, unknown>;
        writes.push(saved);
        return { body: { success: true, version: ++version } };
    } });
    const connection = await restoreServerAccountForTest({ serverUrl, accountId,
        credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }) }, request: homes.request });
    await act(async () => { retainAccountSettingsRawSnapshot({ serverId, accountId }, 1, options.stored); });
    const screen = await renderScreen(<CoordinationSettingsView />);
    const holdSaves = () => { let release = () => {}; held = new Promise<void>(resolve => { release = resolve; }); return () => { held = null; release(); }; };
    return { screen, writes, holdSaves, saved: () => saved, row: (id: string) => screen.getTextContent(screen.findByTestId(`settings-coordination-${id}`)!),
        dispose: async () => { await screen.unmount(); await connection.dispose(); } };
}

it('shows what the Home suggests for a check-in on the stepper, keeps Never as my own choice, and gives it back', async () => {
    const page = await openPage('check-in-levels', { stored: {}, homeSettings: { coordinationAutonomousCheckIn: { afterTurns: 7 } } });
    const turns = () => page.screen.findAll(node => node.props.testID === 'settings-coordination-pause-after-input' && node.props.onChangeText)[0]?.props.value;
    const flipNever = async (next: boolean) => act(async () => { page.screen.findAll(node => node.props.accessibilityLabel === t('settingsCoordination.neverPause')
        && typeof node.props.onValueChange === 'function')[0]!.props.onValueChange(next); });
    const stored = () => page.saved()?.coordinationAutonomousCheckIn;
    try {
        await waitForHomeGovernance(() => expect(turns()).toBe('7'));
        expect(page.row('pause-after.source')).toBe('From Home');
        expect(page.screen.findByTestId('settings-coordination-check-in-preview')).toBeTruthy();

        await flipNever(true);
        await waitForHomeGovernance(() => expect(stored()).toEqual({ afterTurns: null }));
        expect(page.writes).toHaveLength(1);
        await waitForHomeGovernance(() => expect(page.row('pause-after.source')).toBe('Yours'));
        expect(page.row('never-pause')).toContain(t('settingsCoordination.neverPauseWarning'));
        expect(page.screen.findByTestId('settings-coordination-check-in-preview')).toBeNull();
        // The stepper keeps the last count, and turning Never off brings it back.
        expect(turns()).toBe('7');
        await flipNever(false);
        await waitForHomeGovernance(() => expect(stored()).toEqual({ afterTurns: 7 }));

        // Two quick presses: the second one isn't lost while the first is still saving.
        await waitForHomeGovernance(() => expect(page.screen.findByTestId('settings-coordination-check-in-preview')).toBeTruthy());
        const save = page.holdSaves();
        const more = () => act(async () => { page.screen.findAll(node => node.props.testID === 'settings-coordination-pause-after-input.increment'
            && typeof node.props.onPress === 'function')[0]!.props.onPress(); });
        await more();
        await more();
        expect(turns()).toBe('9');
        await act(async () => { save(); });
        await waitForHomeGovernance(() => expect(stored()).toEqual({ afterTurns: 9 }));
        expect(turns()).toBe('9');

        await page.screen.pressByTestIdAsync('settings-coordination-pause-after.source');
        await page.screen.pressByTestIdAsync('settings-coordination-pause-after.back');
        await waitForHomeGovernance(() => expect(turns()).toBe('7'));
        expect(page.saved()).not.toHaveProperty('coordinationAutonomousCheckIn');
    } finally {
        await page.dispose();
    }
});

it('stores one choice per press of a tile, and says a choice a newer release saved can’t be read instead of guessing a switch', async () => {
    const page = await openPage('coordinator-controls', { stored: { coordinationCoordinatorSuggestHomeRule: 'when_the_moon_is_full' } });
    try {
        await waitForHomeGovernance(() => expect(page.row('suggest-home-rule')).toContain('Can’t be read here'));
        await page.screen.pressByTestIdAsync('settings-coordination-keep:none');
        await waitForHomeGovernance(() => expect(page.saved()).toMatchObject({ coordinationCoordinatorKeep: 'none', coordinationCoordinatorSuggestHomeRule: 'when_the_moon_is_full' }));
        await waitForHomeGovernance(() => expect(page.row('keep.source')).toBe('Yours'));
        expect(page.writes).toHaveLength(1);
    } finally {
        await page.dispose();
    }
});

it('says a coordinator’s Role by its name, a gone one as gone, and rounds a newer release saved as unreadable', async () => {
    const page = await openPage('coordinator-levels', { stored: { automaticFixRounds: { maxRounds: 'a few' } }, homeSettings: { coordinationCoordinatorRoleId: 'kiln-chief' } });
    try {
        await waitForHomeGovernance(() => expect(page.row('role')).toContain('This role no longer exists'));
        expect(page.screen.getTextContent()).not.toContain('kiln-chief');
        expect(page.row('role.source')).toBe('From Home');
        expect(page.row('fix-rounds')).toContain('Can’t be read here');
        expect(page.row('keep')).toContain('Top of your list');

        await chooseDropdownMenuItem(page.screen, 'settings-coordination-role', 'orchestrator');
        await waitForHomeGovernance(() => expect(page.row('role')).toContain(t('roles.builtInNames.orchestrator')));
        await chooseDropdownMenuItem(page.screen, 'settings-coordination-fix-rounds', '1');
        await waitForHomeGovernance(() => expect(page.row('fix-rounds')).toContain('One round'));
        await waitForHomeGovernance(() => expect(page.saved()).toMatchObject({ coordinationCoordinatorRoleId: 'orchestrator', automaticFixRounds: { maxRounds: 1 } }));
        expect(page.writes).toHaveLength(2);
    } finally {
        await page.dispose();
    }
});

it('says what happens at an account’s limit right below the quiet helper, and gives the older saved way back', async () => {
    const page = await openPage('account-limit', { stored: { usageLimitRecoverySettingsV1: { mode: 'auto_wait' } }, homeSettings: { usageLimitRecoveryPreference: 'switch_then_wait' } });
    try {
        // What an older Happier saved for you is still yours.
        await waitForHomeGovernance(() => expect(page.row('account-limit')).toContain('Wait for the reset'));
        const said = page.screen.getTextContent();
        const at = ['Tell the lead if a helper goes quiet', 'If an account reaches its limit', 'Helpers at the same time'].map(title => said.indexOf(title));
        expect(at[0]).toBeGreaterThan(-1);
        expect([...at].sort((left, right) => left - right)).toEqual(at);
        await chooseDropdownMenuItem(page.screen, 'settings-coordination-account-limit', 'wait');
        await waitForHomeGovernance(() => expect(page.saved()).toMatchObject({
            usageLimitRecoveryPreference: 'wait', usageLimitRecoverySettingsV1: { mode: 'auto_wait' },
        }));
        await chooseDropdownMenuItem(page.screen, 'settings-coordination-account-limit', 'ask');
        await waitForHomeGovernance(() => expect(page.saved()).toMatchObject({ usageLimitRecoveryPreference: 'ask' }));
        await waitForHomeGovernance(() => expect(page.row('account-limit')).toContain('Ask me'));
        await page.screen.pressByTestIdAsync('settings-coordination-account-limit.source');
        await page.screen.pressByTestIdAsync('settings-coordination-account-limit.back');
        await waitForHomeGovernance(() => expect(page.row('account-limit')).toContain('Use another account'));
        expect(page.saved()).not.toHaveProperty('usageLimitRecoveryPreference');
    } finally {
        await page.dispose();
    }
});

it('says how many helpers work at the same time below the quiet helper, and stores a number', async () => {
    const page = await openPage('helpers-at-once', { stored: {} });
    try {
        await waitForHomeGovernance(() => expect(page.row('work-at-once')).toContain('No limit'));
        const said = page.screen.getTextContent();
        expect(said.indexOf('Helpers at the same time')).toBeGreaterThan(said.indexOf('Tell the lead if a helper goes quiet'));
        await chooseDropdownMenuItem(page.screen, 'settings-coordination-work-at-once', '4');
        await waitForHomeGovernance(() => expect(page.saved()).toMatchObject({ coordinationWorkAtOnce: { limit: 4 } }));
        expect(page.row('work-at-once')).toContain('Four');
    } finally {
        await page.dispose();
    }
});

it('offers to collect messages from other sessions right below the quiet helper, and stores Off as a choice', async () => {
    const accountId = 'account-me-page';
    const serverUrl = 'https://me-page.test';
    const serverId = await homes.addHome({ name: 'Home', serverUrl, accountId, currentAccount: true, accountEncryptionMode: 'plain' });
    homes.answer(serverId, 'GET /v2/account/settings', { body: { version: 1, content: { t: 'plain', v: { sessionMessageCollect: { afterMinutes: 7 } } } } });
    homes.answer(serverId, 'POST /v1/home/governance/get', { body: { homeDefaults: null } });
    homes.answer(serverId, 'POST /v2/account/settings', { select: () => ({ body: { success: true, version: 2 } }) });
    const connection = await restoreServerAccountForTest({ serverUrl, accountId,
        credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }) }, request: homes.request });
    try {
        const scope = { serverId, accountId };
        await act(async () => { retainAccountSettingsRawSnapshot(scope, 1, { sessionMessageCollect: { afterMinutes: 7 } }); });
        const screen = await renderScreen(<CoordinationSettingsView />);
        // Seven minutes isn't in the list; it is said as it is.
        await waitForHomeGovernance(() => expect(screen.getTextContent(screen.findByTestId(collectRow)!)).toContain('For 7 minutes'));
        const page = screen.getTextContent();
        expect(page.indexOf('Tell the lead if a helper goes quiet')).toBeGreaterThan(-1);
        expect(page.indexOf('Collect messages from other sessions')).toBeGreaterThan(page.indexOf('Tell the lead if a helper goes quiet'));
        expect(screen.findByTestId(quietRow)).toBeTruthy();

        await chooseDropdownMenuItem(screen, collectRow, 'off');
        await waitForHomeGovernance(() => expect(readRetainedAccountSettingsRaw(scope)).toMatchObject({ sessionMessageCollect: { afterMinutes: null } }));
        expect(screen.getTextContent(screen.findByTestId(collectRow)!)).toContain('Off');
        await screen.unmount();
    } finally {
        await connection.dispose();
    }
});

it('offers how work starts right below, says what isn’t readable, and stores each choice beside what stands there', async () => {
    const accountId = 'account-work-start';
    const serverUrl = 'https://work-start.test';
    const serverId = await homes.addHome({ name: 'Home', serverUrl, accountId, currentAccount: true, accountEncryptionMode: 'plain' });
    // A newer release saved the second one.
    const stored = { sessionMessageCollect: { afterMinutes: 5 }, coordinationSaveAsTasks: 'when_the_moon_is_full' };
    let saved: unknown = stored;
    let version = 1;
    homes.answer(serverId, 'GET /v2/account/settings', { select: () => ({ body: { version, content: { t: 'plain', v: saved } } }) });
    homes.answer(serverId, 'POST /v1/home/governance/get', { body: { homeDefaults: null } });
    homes.answer(serverId, 'POST /v2/account/settings', { select: input => {
        const update = AccountSettingsV2UpdateRequestSchema.parse(input);
        if (update.content?.t !== 'plain') throw new Error('Expected plain settings');
        saved = update.content.v;
        return { body: { success: true, version: ++version } };
    } });
    const connection = await restoreServerAccountForTest({ serverUrl, accountId,
        credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }) }, request: homes.request });
    try {
        const scope = { serverId, accountId };
        await act(async () => { retainAccountSettingsRawSnapshot(scope, 1, stored); });
        const screen = await renderScreen(<CoordinationSettingsView />);
        const row = (id: string) => screen.getTextContent(screen.findByTestId(id)!);
        await waitForHomeGovernance(() => expect(row('settings-coordination-big-work')).toContain('Start right away'));
        const page = screen.getTextContent();
        const places = ['While agents work', 'Tell the lead if a helper goes quiet', 'Collect messages from other sessions', 'If an account reaches its limit',
            'Helpers at the same time', 'Rounds of repair', 'How work starts', 'Big work', 'Save as tasks'].map(words => page.indexOf(words));
        expect(places[0]).toBeGreaterThan(-1);
        expect(places).toEqual([...places].sort((left, right) => left - right));
        expect(row('settings-coordination-save-as-tasks')).toContain('Can’t be read here');
        expect(page).not.toContain('when_the_moon_is_full');

        await chooseDropdownMenuItem(screen, 'settings-coordination-big-work', 'show_plan_first');
        await waitForHomeGovernance(() => expect(row('settings-coordination-big-work')).toContain('Show me the plan first'));
        await chooseDropdownMenuItem(screen, 'settings-coordination-save-as-tasks', 'only_when_i_ask');
        await waitForHomeGovernance(() => expect(row('settings-coordination-save-as-tasks')).toContain('Only when I ask'));
        await waitForHomeGovernance(() => expect(saved).toMatchObject({ sessionMessageCollect: { afterMinutes: 5 },
            coordinationBigWork: 'show_plan_first', coordinationSaveAsTasks: 'only_when_i_ask' }));
        // The way back names what counts then.
        expect(t('leveledSettings.back.happier', { value: 'When it helps' })).toBe('Use Happier’s: When it helps');
        expect(t('leveledSettings.back.happier', { value: '10 minutes' })).toBe('Use Happier’s 10 minutes');
        await screen.unmount();
    } finally {
        await connection.dispose();
    }
});
