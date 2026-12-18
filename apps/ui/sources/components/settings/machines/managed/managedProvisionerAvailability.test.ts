import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ActionApprovalRegistration } from '@/components/approvals/actionApprovalContinuation';
import { renderHook, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';

const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { resetScopedHomeActionExecutorsForTests } = await import('@/sync/ops/actions/scopedHomeActionExecutor');
await import('@/sync/ops/actions/defaultActionExecutor');
beforeEach(async () => { await harness.reset(); resetScopedHomeActionExecutorsForTests(); });
afterEach(async () => { vi.restoreAllMocks(); await harness.reset(); await standardCleanup(); });

it('retires every grouped availability key and one approval transport when its final reader leaves', async () => {
    const homeId = 'srv_grouped_approval_retirement';
    const serverId = await harness.addHome({ name: 'Build', serverUrl: 'https://grouped-approval.example',
        serverIdentityId: homeId, accountId: 'owner', currentAccount: true });
    const { useServerCredentialAccountScopeBinding } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
    const bindingHook = await renderHook(() => useServerCredentialAccountScopeBinding(serverId));
    await waitForHomeGovernance(() => expect(bindingHook.getCurrent().binding).not.toBeNull());
    const binding = bindingHook.getCurrent().binding!;
    const controller = { machineId: 'controller', installationId: 'installation' };
    const contributions = [{ pluginId: 'custom.compute', localId: 'first' }, { pluginId: 'custom.compute', localId: 'second' }];
    let requireApproval = true;
    const transportAborts = vi.fn();
    await answerExternalActionAccountForHome(harness, serverId, { ...controller,
        actionId: 'machines.provisioners.check', tokenEpoch: 0, execute: () => {
            if (requireApproval) return { kind: 'approval_request_created', artifactId: 'grouped-approval', actionId: 'machines.provisioners.check' };
            return { checks: contributions.map(() => ({ ok: true, result: { available: true } })) };
        } });
    const { createManagedProvisionerClient } = await import('./managedProvisionerClient');
    const { readManagedProvisionerAvailabilities } = await import('./managedProvisionerAvailability');
    const client = createManagedProvisionerClient(binding.scope, homeId);
    const checks = contributions.map(contribution => ({ occurrenceId: contribution.localId, nativeInput: { homeId, controller, contribution } }));
    const first = new AbortController();
    const last = new AbortController();
    const approvals: ActionApprovalRegistration[] = [];
    const read = (signal: AbortSignal) => readManagedProvisionerAvailabilities({ binding, client, signal,
        onApprovalPending: approval => { approvals.push(approval); } }, checks);
    try {
        const initial = read(first.signal);
        await waitForHomeGovernance(() => expect(approvals).toHaveLength(1));
        const approval = approvals[0]!;
        if (typeof approval === 'string' || !approval.signal) throw new Error('Expected cancellable grouped approval');
        approval.signal.addEventListener('abort', transportAborts, { once: true });
        const shared = read(last.signal);
        expect(harness.requestsFor('/v1/actions/machines.provisioners.check')).toHaveLength(1);
        first.abort();
        expect(await Promise.all(initial)).toEqual(checks.map(() => ({ kind: 'failed', code: 'aborted' })));
        expect(transportAborts).toHaveBeenCalledTimes(0);
        last.abort();
        expect(await Promise.all(shared)).toEqual(checks.map(() => ({ kind: 'failed', code: 'aborted' })));
        expect(transportAborts).toHaveBeenCalledTimes(1);
        requireApproval = false;
        const retried = read(new AbortController().signal);
        await waitForHomeGovernance(() => expect(harness.requestsFor('/v1/actions/machines.provisioners.check')).toHaveLength(2));
        expect(await Promise.all(retried)).toEqual(checks.map(() => ({ kind: 'succeeded', value: { available: true } })));
    } finally { first.abort(); last.abort(); await bindingHook.unmount(); }
});
