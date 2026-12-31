import { AccountSettingsV2UpdateRequestSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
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
        const places = ['While agents work', 'Collect messages from other sessions', 'How work starts', 'Big work', 'Save as tasks'].map(words => page.indexOf(words));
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
