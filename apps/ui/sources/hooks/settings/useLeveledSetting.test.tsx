import { afterEach, expect, it } from 'vitest';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1, ProjectAccountRowMutationRequestV1Schema } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { act, renderHook, standardCleanup } from '@/dev/testkit';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { useLeveledSetting } = await import('./useLeveledSetting');
const { retainAccountSettingsRawSnapshot } = await import('@/sync/engine/settings/accountSettingsRawSnapshot');
const id = 'coordinationHelperQuietReport';

afterEach(async () => {
    standardCleanup();
    await homes.reset();
});

it('keeps Me and the Project distinct and preserves the choice when a reset is refused', async () => {
    const accountId = 'account-settings';
    const serverUrl = 'https://leveled-settings.test';
    const serverId = await homes.addHome({ name: 'Work Home', serverUrl, accountId,
        currentAccount: true, accountEncryptionMode: 'plain' });
    const projectRef = { serverId, projectKey: 'project-app' };
    const key = { kind: 'project-session-defaults', ...projectRef };
    const defaults = { settings: { [id]: { afterMinutes: 9 } }, preferredLocalCheckout: 'own_worktree' };
    const readPath = `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read`;
    const mutatePath = `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/mutate`;
    homes.answer(serverId, `POST ${readPath}`, {
        body: { status: 'present', row: { key, revision: 24, content: { t: 'plain', v: { key, value: defaults } } } },
    });
    homes.answer(serverId, 'GET /v2/account/settings', {
        body: { version: 1, content: { t: 'plain', v: { [id]: { afterMinutes: 4 } } } },
    });
    homes.answer(serverId, 'POST /v1/home/governance/get', { body: { homeDefaults: null } });
    const connection = await restoreServerAccountForTest({ serverUrl, accountId,
        credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }) }, request: homes.request });
    try {
        retainAccountSettingsRawSnapshot({ serverId, accountId }, 1, { [id]: { afterMinutes: 4 } });
        const place = { kind: 'project', scope: 'personal', projectRef, serverId } as const;
        const hook = await renderHook(() => ({
            me: useLeveledSetting(id, { kind: 'me' }),
            project: useLeveledSetting(id, place),
            anotherProjectRow: useLeveledSetting(id, place),
        }));
        await waitForHomeGovernance(() => expect(hook.getCurrent().me.status).toBe('ready'));
        await waitForHomeGovernance(() => expect(hook.getCurrent().project.status).toBe('ready'));
        expect(hook.getCurrent().me.counts).toMatchObject({ source: 'member', value: { afterMinutes: 4 } });
        expect(hook.getCurrent().project.own).toEqual({ state: 'chosen', value: { afterMinutes: 9 } });
        expect(hook.getCurrent().project.counts).toMatchObject({ source: 'personal-project', value: { afterMinutes: 9 } });
        expect(hook.getCurrent().project.candidates.map(candidate => candidate.source)).toEqual(['personal-project', 'member', 'default']);
        expect(hook.getCurrent().project.next).toMatchObject({ source: 'member', value: { afterMinutes: 4 } });
        expect(hook.getCurrent().anotherProjectRow.own).toEqual(hook.getCurrent().project.own);
        expect(homes.requestsFor(readPath)).toHaveLength(1);
        homes.answer(serverId, `POST ${mutatePath}`, { body: { status: 'conflict', key, revision: 25 } });
        await act(async () => { await hook.getCurrent().project.reset(); });
        expect(hook.getCurrent().project.failure).toMatchObject({ errorCode: 'project_organization_conflict' });
        expect(hook.getCurrent().project.own).toEqual({ state: 'chosen', value: { afterMinutes: 9 } });
        let retriedMutation: unknown;
        homes.answer(serverId, `POST ${mutatePath}`, { select: input => {
            const [mutation] = ProjectAccountRowMutationRequestV1Schema.parse(input).mutations;
            retriedMutation = mutation;
            return { body: { status: 'updated', rows: [{ key, revision: 25, content: mutation?.content }], cursor: 25 } };
        } });
        await act(async () => { await hook.getCurrent().project.retry(); });
        expect(retriedMutation).toMatchObject({ key, expectedRevision: 24,
            content: { t: 'plain', v: { value: { preferredLocalCheckout: 'own_worktree', settings: {} } } } });
        expect(hook.getCurrent().project.failure).toBeNull();
        expect(hook.getCurrent().project.own).toEqual({ state: 'unset' });
        expect(hook.getCurrent().anotherProjectRow.own).toEqual({ state: 'unset' });
        expect(hook.getCurrent().project.counts).toMatchObject({ source: 'member', value: { afterMinutes: 4 } });
        const writes = homes.requestsFor(mutatePath).length;
        await act(async () => { await hook.getCurrent().project.reset(); });
        expect(homes.requestsFor(mutatePath)).toHaveLength(writes);

        await act(async () => {
            retainAccountSettingsRawSnapshot({ serverId, accountId }, 2, {});
        });
        expect(hook.getCurrent().project.counts).toMatchObject({ source: 'default' });

        await act(async () => {
            retainAccountSettingsRawSnapshot({ serverId, accountId }, 3, { [id]: { afterMinutes: 'unknown' } });
        });
        expect(hook.getCurrent().me.own).toEqual({ state: 'unreadable' });
        const candidate = hook.getCurrent().project.candidates.find(entry => entry.source === 'member');
        expect(candidate).toMatchObject({ unreadable: true });
        expect(candidate).not.toHaveProperty('value');
        await hook.unmount();
    } finally {
        await connection.dispose();
    }
});
