import * as React from 'react';
import { afterEach, expect, it } from 'vitest';
import { ManagedMachineV1Schema, type ManagedMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { describeManagedCreation } from '@/components/settings/machines/managed/managedCreationPresentation';
import { Item } from '@/components/ui/lists/Item';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { invalidateAccountEncryptionModeCache } from '@/sync/api/account/apiAccountEncryptionMode';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { resetRuntimeFetch } from '@/utils/system/runtimeFetch';

installApprovalCommonModuleMocks();

afterEach(async () => {
    await standardCleanup();
    retireActiveServerAccountScopeLifetime();
    resetRuntimeFetch();
    invalidateAccountEncryptionModeCache();
});

it('leads from a failed start to the computer it left, until that computer is deleted', async () => {
    // The helper replaces the router, so both read it after the helper has loaded.
    const { router } = await import('expo-router');
    const { ApprovalLeftMachineRow } = await import('./ApprovalLeftMachineRow');
    const homeId = 'srv_left_machine';
    const row = (over: Partial<ManagedMachineV1>) => ManagedMachineV1Schema.parse({
        id: 'managed-one', homeId, custodianAccountId: 'owner', creationRequestId: 'start-1',
        launch: { provider: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, name: 'Always on', choices: {} },
        allocation: 'bound', resource: { contributionRef: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, value: { id: 'vm-one' } },
        creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 1,
        retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false, ...over });
    let current = row({});
    const homes = await serveAccountHomes({
        homes: [{ key: 'a', serverUrl: 'https://left-machine.test', serverIdentityId: homeId, accountId: 'owner' }],
        route: request => request.path === '/v1/machines/managed/actions/list' ? Response.json({ machines: [current] })
            : request.path === '/v1/machines/managed/actions/get' ? Response.json('managedIds' in (request.body as object)
                ? { items: [{ managedId: current.id, read: current }] } : current)
                : undefined,
    });
    const serverId = homes.homes.a!.id;
    const start = (requestId: string, over: Readonly<Record<string, unknown>> = {}) => ApprovalRequestV2Schema.parse({
        v: 2, status: 'failed', createdAtMs: 1, updatedAtMs: 2, createdBy: { surface: 'agent', sessionId: 'asker' }, requestedSurface: 'agent',
        actionId: 'session.spawn_new', actionArgs: {}, summary: 'Create Session.', decision: { kind: 'approve', decidedAtMs: 2 },
        execution: { executedAtMs: 2, ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' },
        executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent', caller: { kind: 'host' }, serverId, serverIdentityId: homeId,
            accountId: 'owner', actionId: 'session.spawn_new', requestId }, ...over });
    try {
        const screen = await renderScreen(<>
            <ApprovalLeftMachineRow testID="left" request={start('start-1')} serverId={serverId} />
            <ApprovalLeftMachineRow testID="other" request={start('start-2')} serverId={serverId} />
            <ApprovalLeftMachineRow testID="executed" request={start('start-1', { status: 'executed', execution: { executedAtMs: 2, ok: true, result: {} } })}
                serverId={serverId} />
        </>);
        const shown = (testID: string) => screen.findAllByType(Item).find(node => node.props.testID === testID);
        await waitForHomeGovernance(() => expect(shown('left')?.props.subtitle)
            .toBe(joinHappierFacts('Always on', describeManagedCreation(current).word ?? describeManagedCreation(current).line)));
        expect(shown('other')).toBeUndefined();
        expect(shown('executed')).toBeUndefined();
        await act(async () => { shown('left')!.props.onPress(); });
        expect(router.push).toHaveBeenCalledWith(`/settings/machines/managed/managed-one?serverId=${encodeURIComponent(serverId)}`);

        await act(async () => {
            current = row({ creationState: 'canceled', allocation: 'confirmed-absent', resource: undefined });
            publishHomeAccountChange(serverId, [current.id], { changeKinds: ['account'], managedMachineChangedIds: [current.id], managedMachineInventoryAffect: true });
        });
        await waitForHomeGovernance(() => expect(shown('left')).toBeUndefined());
        await screen.unmount();
    } finally { await homes.dispose(); }
});
