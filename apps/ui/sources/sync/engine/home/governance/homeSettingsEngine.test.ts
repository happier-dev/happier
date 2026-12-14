import { afterEach, beforeEach, expect, it } from 'vitest';

import { homeSettingEntryFixture, homeSettingsProjectionFixture } from '@/dev/testkit/fixtures/homeGovernanceFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createDeferred } from '@/dev/testkit';
import { getHomeSettingsSnapshot, resetHomeSettingsSnapshotsForTests } from '@/sync/store/home/governance/homeSettingsSnapshots';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);

import { observeHomeSettings, refreshHomeSettings, resetHomeSettingsEngineForTests } from './homeSettingsEngine';

const SETTINGS_GET = '/v1/home/settings/get';
const projection = (revision: number) => homeSettingsProjectionFixture({ revision, entries: [homeSettingEntryFixture('METRICS_PORT', { value: 9090 + revision })] });
const revisionOf = (scope: { serverId: string; accountId: string }) => getHomeSettingsSnapshot(scope)?.settings?.revision;

beforeEach(async () => { resetHomeSettingsSnapshotsForTests(); resetHomeSettingsEngineForTests(); await homes.reset(); });
afterEach(() => { resetHomeSettingsEngineForTests(); });

async function observedHome() {
    const serverId = await homes.addHome({ serverUrl: 'https://settings-home.example', name: 'Settings Home', accountId: 'account' });
    return { serverId, scope: { serverId, accountId: 'account' } };
}

it('an explicit refresh issued during an older read trails it with one more read that the observer receives', async () => {
    const { serverId, scope } = await observedHome();
    const gate = createDeferred<void>();
    homes.answer(serverId, SETTINGS_GET, { body: projection(1), respondAfter: gate.promise });
    const release = observeHomeSettings(scope);
    await waitForHomeGovernance(() => expect(homes.requestsFor(SETTINGS_GET)).toHaveLength(1));
    homes.answer(serverId, SETTINGS_GET, { body: projection(2) });
    const refreshed = refreshHomeSettings(scope);
    gate.resolve();
    await refreshed;
    expect(homes.requestsFor(SETTINGS_GET)).toHaveLength(2);
    expect(revisionOf(scope)).toBe(2);
    release();
});

it('a reconnect refresh joins the in-flight wake read instead of issuing a second one', async () => {
    const { serverId, scope } = await observedHome();
    homes.answer(serverId, SETTINGS_GET, { body: projection(1) });
    const release = observeHomeSettings(scope);
    await waitForHomeGovernance(() => expect(revisionOf(scope)).toBe(1));
    const gate = createDeferred<void>();
    homes.answer(serverId, SETTINGS_GET, { body: projection(2), respondAfter: gate.promise });
    const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
    publishHomeAccountChange(serverId, undefined, { source: 'connected' });
    const joined = refreshHomeSettings(scope, 'reconnected');
    await waitForHomeGovernance(() => expect(homes.requestsFor(SETTINGS_GET)).toHaveLength(2));
    gate.resolve();
    await joined;
    expect(homes.requestsFor(SETTINGS_GET)).toHaveLength(2);
    expect(revisionOf(scope)).toBe(2);
    release();
});
