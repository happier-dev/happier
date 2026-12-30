import * as React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SessionMetadataOwnerPatchV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainSessionCurrentProjectionRecordFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { chooseDropdownMenuItem } from '@/dev/testkit/harness/dropdownMenuHarness';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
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

async function renderBot() {
    const credentials = { token: createAccountTokenForTests('bot-owner', { currentAccount: true }) };
    const serverUrl = 'https://bot-settings-section.test';
    const serverId = await homes.addHome({ name: 'Bot Home', serverUrl, accountId: 'bot-owner', currentAccount: true, accountEncryptionMode: 'plain', credentials });
    const features = createRootLayoutFeaturesResponse({ features: { bots: { enabled: true } } });
    for (const path of ['/v1/features', '/v1/features/authenticated']) homes.answer(serverId, path, { body: features });
    homes.answer(serverId, '/v1/account/encryption/currentness', {
        body: { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 },
    });
    homes.answer(serverId, 'POST /v1/home/governance/get', { body: { homeDefaults: null } });
    const metadata = { path: '/repo', host: 'host', bot: { kind: 'bot' as const } };
    let record = createPlainSessionCurrentProjectionRecordFixture({ id: sessionId, metadata, metadataVersion: 4 });
    const home = { refuses: false };
    for (const suffix of ['', '?accessProjectionVersion=1']) homes.answer(serverId, `GET /v2/sessions/${sessionId}${suffix}`, {
        select: () => ({ body: { session: record } }),
    });
    homes.answer(serverId, `PATCH /v2/sessions/${sessionId}`, { select: input => {
        if (home.refuses) return { status: 503, body: { error: 'unavailable' } };
        const patch = SessionMetadataOwnerPatchV1Schema.parse(input);
        record = { ...record, metadata: patch.sharedMetadata.ciphertext, metadataVersion: record.metadataVersion + 1,
            ownerMetadata: patch.ownerMetadata, agentState: patch.agentState.ciphertext };
        return { body: { success: true, metadataLayoutVersion: 1,
            sharedMetadata: { version: record.metadataVersion }, agentState: { version: record.agentStateVersion } } };
    } });
    connection = await restoreServerAccountForTest({ serverUrl, accountId: 'bot-owner', credentials, request: homes.request });
    getStorage().getState().activateProfileScope({ serverId, accountId: 'bot-owner' });
    const session = createSessionFixture({ id: sessionId, serverId, metadata, metadataVersion: 4 });
    getStorage().setState({ sessions: { [sessionId]: session }, sessionLocalStateScope: { serverId, accountId: 'bot-owner' } });
    function Info() {
        const current = getStorage()(state => state.sessions[sessionId]);
        return current ? <SessionBotSettingsSection session={current} serverId={serverId} /> : null;
    }
    const stored = () => record.ownerMetadata?.t === 'plain' ? record.ownerMetadata.v.work?.settings : undefined;
    return { screen: await renderScreen(<Info />), stored, home };
}

it('stores each setting of a Bot at once, and takes it out again', async () => {
    const { screen, stored } = await renderBot();
    expect(screen.findByTestId(row)).toBeNull();

    await chooseDropdownMenuItem(screen, 'session-bot-settings-add', id);
    await act(async () => { await vi.waitFor(() => expect(stored()).toEqual({ [id]: { afterMinutes: 10 } })); });
    await act(async () => { await vi.waitFor(() => expect(screen.findByTestId(row)?.props.disabled).toBeFalsy()); });

    await chooseDropdownMenuItem(screen, row, 'never');
    await act(async () => { await vi.waitFor(() => expect(stored()).toEqual({ [id]: { afterMinutes: null } })); });

    await act(async () => { await vi.waitFor(() => expect(screen.findByTestId(`${row}.takeOut`)?.props.disabled).toBeFalsy()); });
    await screen.pressByTestIdAsync(`${row}.takeOut`);
    await act(async () => { await vi.waitFor(() => expect(stored() ?? {}).toEqual({})); });
    await act(async () => { await vi.waitFor(() => expect(screen.findByTestId(row)).toBeNull()); });
});

it('goes back to what is stored when the Home refuses a change, and says so', async () => {
    const { screen, stored, home } = await renderBot();
    await chooseDropdownMenuItem(screen, 'session-bot-settings-add', id);
    await act(async () => { await vi.waitFor(() => expect(stored()).toEqual({ [id]: { afterMinutes: 10 } })); });
    await act(async () => { await vi.waitFor(() => expect(screen.findByTestId(row)?.props.disabled).toBeFalsy()); });
    home.refuses = true;
    await chooseDropdownMenuItem(screen, row, 'never');
    await act(async () => { await vi.waitFor(() => expect(screen.findByTestId(`${row}.failure`)).toBeTruthy(), { timeout: 20_000 }); });
    expect(stored()).toEqual({ [id]: { afterMinutes: 10 } });
}, 40_000);
