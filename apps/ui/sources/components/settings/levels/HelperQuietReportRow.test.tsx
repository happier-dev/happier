import { afterEach, expect, it } from 'vitest';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1, ProjectAccountRowMutationRequestV1Schema } from '@happier-dev/protocol/projects/projectAccountRowsV1';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { HelperQuietReportRow } = await import('./HelperQuietReportRow');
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
        const screen = await renderScreen(<HelperQuietReportRow testID="quiet" place={place} />);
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
