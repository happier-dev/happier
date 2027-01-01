import * as React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { buildAskMeApprovalProfileIdV1 } from '@happier-dev/protocol/actions/approvalProfileIdV1';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { SessionMetadataOwnerPatchV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';

import { act, renderScreen, standardCleanup, teamGroupFixture, teamPolicyFixture, teamSummaryFixture } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { applyProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { createPlainSessionCurrentProjectionRecordFixture, createSessionAccessFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { getTeamSnapshot } from '@/sync/store/teams/teamsSnapshots';
import { chooseDropdownMenuItem, dismissDropdownMenu, openDropdownMenu } from '@/dev/testkit/harness/dropdownMenuHarness';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

// Only Home HTTP, credentials and the disconnected socket are replaced: the row, the Action and the Session's own record are real.
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
const { SessionBotSettingsSection } = await import('./SessionBotSettingsSection');
const { getStorage } = await import('@/sync/domains/state/storageStore');
const initialStorage = getStorage().getState();
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;

beforeEach(async () => { await homes.reset(); await loadSyncSingletonForTests(); });
afterEach(async () => { standardCleanup(); await connection?.dispose(); connection = undefined; getStorage().setState(initialStorage, true); await homes.reset(); });

const id = 'coordinationHelperQuietReport';
const row = `session-bot-settings-${id}`;
const sessionId = 'c123456789012345678901234';

/** `source`: the Bot works in a Project somebody shares under this name, which has its own 20 minutes. */
async function renderBot(source?: string, grouped = false) {
    const credentials = { token: createAccountTokenForTests('bot-owner', { currentAccount: true }) };
    const serverUrl = 'https://bot-settings-section.test';
    const serverId = await homes.addHome({ name: 'Bot Home', serverUrl, accountId: 'bot-owner', currentAccount: true, accountEncryptionMode: 'plain', credentials });
    const features = createRootLayoutFeaturesResponse({ features: { bots: { enabled: true } } });
    for (const path of ['/v1/features', '/v1/features/authenticated']) homes.answer(serverId, path, { body: features });
    homes.answer(serverId, '/v1/account/encryption/currentness', {
        body: { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 },
    });
    homes.answer(serverId, 'POST /v1/home/governance/get', { body: { homeDefaults: null } });
    if (source) {
        const shared = { id: 'source-web', revision: 1, name: source, owner: { kind: 'account', accountId: 'bot-owner' }, audience: [], createdByAccountId: 'bot-owner' };
        homes.answer(serverId, '/v1/projects/sources/source-web', { body: { ok: true, source: shared, canManage: true,
            sessionDefaults: { revision: 1, defaults: { settings: { [id]: { afterMinutes: 20 } } } } } });
        homes.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read`, { body: { status: 'absent' } });
    }
    const teamId = 'operations';
    const groupId = 'reviewers';
    if (grouped) {
        homes.answer(serverId, '/v1/teams/get', { body: teamSummaryFixture({
            id: teamId, managedDefaultsGroupIds: [groupId], policy: teamPolicyFixture({
                managedDefaults: { team: {}, groups: { [groupId]: { settings: { automaticFixRounds: { maxRounds: 2 } } } } },
            }),
        }) });
        homes.answer(serverId, '/v1/teams/groups/get', { body: teamGroupFixture({ teamId, id: groupId }) });
    }
    const metadata = { ...(grouped ? { work: { settings: { [id]: { afterMinutes: 10 } } } } : {}), path: '/repo', host: 'host', bot: { kind: 'bot' as const }, ...(source ? { machineId: 'computer' } : {}) };
    let record = createPlainSessionCurrentProjectionRecordFixture({ id: sessionId, metadata, metadataVersion: 4 });
    const home = { refuses: false, writes: 0 };
    for (const suffix of ['', '?accessProjectionVersion=1']) homes.answer(serverId, `GET /v2/sessions/${sessionId}${suffix}`, {
        select: () => ({ body: { session: record } }),
    });
    homes.answer(serverId, `PATCH /v2/sessions/${sessionId}`, { select: input => {
        home.writes += 1;
        if (home.refuses) return { status: 503, body: { error: 'unavailable' } };
        const patch = SessionMetadataOwnerPatchV1Schema.parse(input);
        record = { ...record, metadata: patch.sharedMetadata.ciphertext, metadataVersion: record.metadataVersion + 1,
            ownerMetadata: patch.ownerMetadata, agentState: patch.agentState.ciphertext };
        return { body: { success: true, metadataLayoutVersion: 1,
            sharedMetadata: { version: record.metadataVersion }, agentState: { version: record.agentStateVersion } } };
    } });
    connection = await restoreServerAccountForTest({ serverUrl, accountId: 'bot-owner', credentials, request: homes.request });
    getStorage().getState().activateProfileScope({ serverId, accountId: 'bot-owner' });
    if (source) await act(async () => applyProjectAccountRowsFixture(getStorage(), { workspaceRefs: [{ id: 'checkout', serverId, projectKey: 'web',
        machineId: 'computer', rootPath: '/repo', label: null, createdAtMs: 1, lastOpenedAtMs: null, source: { sourceId: 'source-web', revision: 1 } }] }));
    const session = createSessionFixture({ id: sessionId, serverId, metadata, metadataVersion: 4,
        ...(grouped ? { access: { ...createSessionAccessFixture(), primaryTeamId: teamId } } : {}),
        ...(source ? { projectKey: 'web' } : {}) });
    getStorage().setState({ sessions: { [sessionId]: session }, sessionLocalStateScope: { serverId, accountId: 'bot-owner' } });
    function Info() {
        const current = getStorage()(state => state.sessions[sessionId]);
        return current ? <SessionBotSettingsSection session={current} serverId={serverId} /> : null;
    }
    const stored = () => record.ownerMetadata?.t === 'plain' ? record.ownerMetadata.v.work?.settings : undefined;
    const profile = () => record.ownerMetadata?.t === 'plain' ? record.ownerMetadata.v.runtime?.approvalProfileId : undefined;
    return { screen: await renderScreen(<Info />), reopen: () => renderScreen(<Info />), stored, profile, home, serverId, teamId };
}

it('stores each answer for a Bot at once, nothing before one is chosen, and takes it out again', async () => {
    const { screen, stored, home } = await renderBot();
    expect(screen.findByTestId(row)).toBeNull();

    await chooseDropdownMenuItem(screen, 'session-bot-settings-add', id);
    expect(screen.findByTestId(row)).toBeTruthy();
    await dismissDropdownMenu(screen, row);
    await screen.pressByTestIdAsync(`${row}.takeOut`);
    expect(screen.findByTestId(row)).toBeNull();
    expect(home.writes).toBe(0);

    await chooseDropdownMenuItem(screen, 'session-bot-settings-add', id);
    await chooseDropdownMenuItem(screen, row, '10');
    await act(async () => { await vi.waitFor(() => expect(stored()).toEqual({ [id]: { afterMinutes: 10 } })); });
    expect(home.writes).toBe(1);
    await act(async () => { await vi.waitFor(() => expect(screen.findByTestId(row)?.props.disabled).toBeFalsy()); });

    await chooseDropdownMenuItem(screen, row, 'never');
    await act(async () => { await vi.waitFor(() => expect(stored()).toEqual({ [id]: { afterMinutes: null } })); });

    await act(async () => { await vi.waitFor(() => expect(screen.findByTestId(`${row}.takeOut`)?.props.disabled).toBeFalsy()); });
    await screen.pressByTestIdAsync(`${row}.takeOut`);
    await act(async () => { await vi.waitFor(() => expect(stored() ?? {}).toEqual({})); });
    await act(async () => { await vi.waitFor(() => expect(screen.findByTestId(row)).toBeNull()); });
});

it('keeps how long a Bot collects messages from other sessions after reopening, and takes it out again', async () => {
    const collectId = 'sessionMessageCollect';
    const collectRow = `session-bot-settings-${collectId}`;
    const { screen, reopen, stored } = await renderBot();
    await chooseDropdownMenuItem(screen, 'session-bot-settings-add', collectId);
    await chooseDropdownMenuItem(screen, collectRow, '2');
    await act(async () => { await vi.waitFor(() => expect(stored()).toEqual({ [collectId]: { afterMinutes: 2 } })); });
    await act(async () => { await vi.waitFor(() => expect(screen.findByTestId(collectRow)?.props.disabled).toBeFalsy()); });
    await chooseDropdownMenuItem(screen, collectRow, 'off');
    await act(async () => { await vi.waitFor(() => expect(stored()).toEqual({ [collectId]: { afterMinutes: null } })); });
    await screen.unmount();

    const again = await reopen();
    await act(async () => { await vi.waitFor(() => expect(again.getTextContent(again.findByTestId(collectRow)!)).toContain('Off')); });
    await again.pressByTestIdAsync(`${collectRow}.takeOut`);
    await act(async () => { await vi.waitFor(() => expect(stored() ?? {}).toEqual({})); });
    await act(async () => { await vi.waitFor(() => expect(again.findByTestId(collectRow)).toBeNull()); });
});

it.each([['automaticFixRounds', '0', { maxRounds: 0 }], ['usageLimitRecoveryPreference', 'wait', 'wait'], ['coordinationAutonomousCheckIn', 'never', { afterTurns: null }]])('stores the Bot’s own %s', async (settingId, option, value) => {
    const { screen, stored } = await renderBot();
    await chooseDropdownMenuItem(screen, 'session-bot-settings-add', settingId);
    await chooseDropdownMenuItem(screen, `session-bot-settings-${settingId}`, option);
    await act(async () => { await vi.waitFor(() => expect(stored()).toEqual({ [settingId]: value })); });
});

it('chooses how much a Bot asks in its Session’s own record, where its composer reads it too', async () => {
    const asks = 'session-bot-settings-approvalInvolvement';
    const { screen, stored, profile, home } = await renderBot();
    expect(screen.findByTestId(asks)).toBeNull();
    await chooseDropdownMenuItem(screen, 'session-bot-settings-add', 'approvalInvolvement');
    expect(home.writes).toBe(0);
    await chooseDropdownMenuItem(screen, asks, 'ask');
    await act(async () => { await vi.waitFor(() => expect(profile()).toBe(buildAskMeApprovalProfileIdV1(null))); });
    // It is no stored setting of the Bot: a second copy could say something else than the Session does.
    expect(stored() ?? {}).toEqual({});
    await act(async () => { await vi.waitFor(() => expect(screen.getTextContent(screen.findByTestId(asks)!)).toContain('Ask me')); });
    await screen.pressByTestIdAsync(`${asks}.takeOut`);
    await act(async () => { await vi.waitFor(() => expect(profile() ?? null).toBeNull()); });
    await act(async () => { await vi.waitFor(() => expect(screen.findByTestId(asks)).toBeNull()); });
});

it('calls the Project what its lists do, not what its shared source is called', async () => {
    const { screen, home } = await renderBot('Storefront');
    await chooseDropdownMenuItem(screen, 'session-bot-settings-add', id);
    await act(async () => { await vi.waitFor(() => expect(screen.getTextContent()).toContain('Use the project’s 20 minutes')); });
    expect(home.writes).toBe(0);
    await chooseDropdownMenuItem(screen, row, '20');
    await act(async () => { await vi.waitFor(() => expect(screen.findByTestId(`${row}.source`)).not.toBeNull()); });
    await screen.pressByTestIdAsync(`${row}.source`);
    const layOut = () => screen.findByTestId(`${row}.sheets`)?.props.onLayout?.({ nativeEvent: { layout: { width: 664, height: 150, x: 0, y: 0 } } });
    await vi.waitFor(async () => { await act(async () => layOut()); expect(screen.findByTestId(`${row}.sheets.project`)).not.toBeNull(); }, { timeout: 10_000 });
    expect(screen.getTextContent()).toContain('repo');
    expect(screen.getTextContent()).not.toContain('Storefront');
});

it('keeps an added setting whose answer wasn’t stored, says so, and stores it with Retry', async () => {
    const { screen, stored, home } = await renderBot();
    home.refuses = true;
    await chooseDropdownMenuItem(screen, 'session-bot-settings-add', id);
    await chooseDropdownMenuItem(screen, row, '10');
    await act(async () => { await vi.waitFor(() => expect(screen.findByTestId(`${row}.failure`)).toBeTruthy(), { timeout: 20_000 }); });
    expect(stored()).toBeUndefined();

    home.refuses = false;
    await screen.pressByTestIdAsync(`${row}.failure-action`);
    await act(async () => { await vi.waitFor(() => expect(stored()).toEqual({ [id]: { afterMinutes: 10 } })); });
    await act(async () => { await vi.waitFor(() => expect(screen.findByTestId(row)).toBeTruthy()); });
    expect(screen.findByTestId(`${row}.failure`)).toBeNull();
}, 40_000);

it('goes back to what is stored when the Home refuses a change, and says so', async () => {
    const { screen, stored, home } = await renderBot();
    await chooseDropdownMenuItem(screen, 'session-bot-settings-add', id);
    await chooseDropdownMenuItem(screen, row, '10');
    await act(async () => { await vi.waitFor(() => expect(stored()).toEqual({ [id]: { afterMinutes: 10 } })); });
    await act(async () => { await vi.waitFor(() => expect(screen.findByTestId(row)?.props.disabled).toBeFalsy()); });
    home.refuses = true;
    await chooseDropdownMenuItem(screen, row, 'never');
    await act(async () => { await vi.waitFor(() => expect(screen.findByTestId(`${row}.failure`)).toBeTruthy(), { timeout: 20_000 }); });
    expect(stored()).toEqual({ [id]: { afterMinutes: 10 } });
}, 40_000);


it('loads a Group for an eligible setting only when the picker is opened', async () => {
    const { screen, serverId, teamId } = await renderBot(undefined, true);
    const scope = { serverId, accountId: 'bot-owner' };
    const groupReads = () => homes.requestsFor('/v1/teams/groups/get');
    await waitForHomeGovernance(() => expect(getTeamSnapshot(scope, { serverId, teamId })?.data).toBeTruthy());
    expect(screen.findByTestId(row)).toBeTruthy();
    expect(screen.findByTestId('session-bot-settings-automaticFixRounds')).toBeNull();
    expect(groupReads()).toHaveLength(0);

    await openDropdownMenu(screen, 'session-bot-settings-add');
    await waitForHomeGovernance(() => expect(groupReads()).toHaveLength(1));
    expect(screen.findByTestId('session-bot-settings-automaticFixRounds')).toBeNull();
    await chooseDropdownMenuItem(screen, 'session-bot-settings-add', 'automaticFixRounds');
    expect(screen.findByTestId('session-bot-settings-automaticFixRounds')).toBeTruthy();
});
