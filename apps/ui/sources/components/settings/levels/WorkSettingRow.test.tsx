import { afterEach, expect, it, vi } from 'vitest';
import type { LeveledSettingValueV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';
import { resolveLeveledSettingV1 } from '@happier-dev/protocol/teams/managedDefaults';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1, ProjectAccountRowMutationRequestV1Schema } from '@happier-dev/protocol/projects/projectAccountRowsV1';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { WorkSettingRow } = await import('./WorkSettingRow');
const { LeveledSettingRow } = await import('./LeveledSettingRow');
const { autonomousCheckInWords, AUTONOMOUS_CHECK_IN_OPTIONS } = await import('./coordinationWords');
const { retainAccountSettingsRawSnapshot } = await import('@/sync/engine/settings/accountSettingsRawSnapshot');
const id = 'coordinationHelperQuietReport';

afterEach(async () => {
    standardCleanup();
    await homes.reset();
});

it('shows whose value counts, explains it, and gives the person’s own value back', async () => {
    const accountId = 'account-levels-row';
    const serverUrl = 'https://levels-row.test';
    const serverId = await homes.addHome({ name: 'Work Home', serverUrl, accountId, currentAccount: true, accountEncryptionMode: 'plain' });
    const projectRef = { serverId, projectKey: 'project-app' };
    const key = { kind: 'project-session-defaults', ...projectRef };
    homes.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read`, {
        body: { status: 'present', row: { key, revision: 24, content: { t: 'plain', v: { key, value: { settings: { [id]: { afterMinutes: 5 } } } } } } },
    });
    homes.answer(serverId, 'GET /v2/account/settings', { body: { version: 1, content: { t: 'plain', v: { [id]: { afterMinutes: null } } } } });
    homes.answer(serverId, 'POST /v1/home/governance/get', { body: { homeDefaults: null } });
    const connection = await restoreServerAccountForTest({ serverUrl, accountId,
        credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }) }, request: homes.request });
    try {
        retainAccountSettingsRawSnapshot({ serverId, accountId }, 1, { [id]: { afterMinutes: null } });
        homes.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/mutate`, { select: input => {
            const [mutation] = ProjectAccountRowMutationRequestV1Schema.parse(input).mutations;
            return { body: { status: 'updated', rows: [{ key, revision: 25, content: mutation?.content }], cursor: 25 } };
        } });
        const place = { kind: 'project', scope: 'personal', projectRef, serverId } as const;
        const screen = await renderScreen(<WorkSettingRow id={id} testID="quiet" place={place} />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('quiet.source')).toBeTruthy());
        const sourceExpanded = () => screen.findByTestId('quiet.source')?.props['aria-expanded'];
        expect(screen.findByTestId('quiet.why')).toBeNull();
        expect(sourceExpanded()).toBe(false);

        await screen.pressByTestIdAsync('quiet.source');
        expect(screen.findByTestId('quiet.why')).toBeTruthy();
        expect(sourceExpanded()).toBe(true);
        await screen.pressByTestIdAsync('quiet.back');

        // Never is a choice: it counts again and is not mistaken for nothing chosen.
        await waitForHomeGovernance(() => expect(screen.findByTestId('quiet.back')).toBeNull());
        expect(screen.findByTestId('quiet.source')).toBeTruthy();
        expect(homes.requestsFor(`${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/mutate`)).toHaveLength(1);
        await screen.unmount();
    } finally {
        await connection.dispose();
    }
});

it('shows a check-in the Team fixed as words, with who fixed it, and nothing to change', async () => {
    const setting = 'coordinationAutonomousCheckIn';
    const context = { primaryTeamId: 'team', teamName: 'Little Kiln', memberDefaults: { settings: { [setting]: { afterTurns: 1 } } },
        teamDefaults: { team: { fixedSettings: { [setting]: { afterTurns: null } } }, groups: {} } };
    const counts = resolveLeveledSettingV1({ ...context, id: setting });
    const choose = vi.fn(async () => {});
    const screen = await renderScreen(<LeveledSettingRow<LeveledSettingValueV1<typeof setting>> testID="check-in" title="Check-in" options={AUTONOMOUS_CHECK_IN_OPTIONS} words={autonomousCheckInWords}
        state={{ status: 'ready', own: { state: 'chosen', value: { afterTurns: 1 } }, counts, next: counts, candidates: [], names: { teamName: 'Little Kiln' },
            lock: counts.lock, canEdit: false, binding: null, saving: false, failure: null, choose, reset: async () => {}, retry: async () => {} }} />);
    expect(screen.getTextContent(screen.findByTestId('check-in')!)).toContain('Never pause');
    expect(screen.getTextContent()).toContain('Fixed by Little Kiln');
    expect(screen.findByTestId('check-in:1')).toBeNull();
    await screen.unmount();
});
