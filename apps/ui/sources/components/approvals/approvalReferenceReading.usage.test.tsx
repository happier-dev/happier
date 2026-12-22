import { afterEach, describe, expect, it, vi } from 'vitest';
import * as React from 'react';
import { installApprovalCommonModuleMocks } from './approvalsTestHelpers';
import { describeApprovalActionFields, describeApprovalRequestFields } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import { settleApprovalRequestActionArgs } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import { renderScreen } from '@/dev/testkit';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';

// The Machine's answer is a transport boundary; the Action port, its result check and the Account stay real.
const machineRpc = vi.hoisted(() => vi.fn());
installApprovalCommonModuleMocks({ text: () => vi.importActual<typeof import('@/text')>('@/text') });
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({ machineRpcWithServerScope: machineRpc }));
const { createQualifiedQuotaTestHarness, quotaTestSnapshot, quotaTestResponse } = await import('@/hooks/server/connectedServices/qualifiedConnectedAccountQuotaTestHarness');
const { ActionApprovalFieldsCard } = await import('./ActionApprovalFieldsCard');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');

const ref = { service: { pluginId: 'happier.agent.claude', localId: 'claude-subscription' }, accountId: 'work' };
const meter = (meterId: string, label: string) => ({ meterId, label, used: 100, limit: 100, unit: 'count' as const, utilizationPct: 100, resetsAt: null, status: 'ok' as const });
const usage = (clears: readonly string[]) => ({ ...quotaTestSnapshot, ref, meters: [meter('seven_day_opus', 'Weekly Opus')],
    recoveryCredits: { availableCount: 1, credits: [{ id: 'credit-1', kind: 'quota_reset' as const, status: 'available' as const }] },
    recoveryCreditDetails: { 'credit-1': { remainingCount: 1, appliesToProviderLimitIds: [...clears] } } });
const reset = { machineId: 'machine-first', serviceId: 'claude-subscription', profileId: 'work', providerCreditId: 'credit-1' };
const UNREADABLE = 'The account’s usage couldn’t be read, so the limits can’t be shown';

let harness: Awaited<ReturnType<typeof createQualifiedQuotaTestHarness>> | undefined;
afterEach(async () => { machineRpc.mockReset(); standardCleanup(); await harness?.dispose(); harness = undefined; });

const settled = (check: () => void) => vi.waitFor(check, { timeout: 10_000, interval: 50 });
async function renderReview(actionId: string, actionArgs: unknown, status: 'open' | 'executed' = 'open') {
    const stored = status === 'open' ? actionArgs : settleApprovalRequestActionArgs({ v: 1, status: 'open', actionId, actionArgs } as never);
    return await renderScreen(<ActionApprovalFieldsCard serverId={getActiveServerSnapshot().serverId}
        presentation={describeApprovalActionFields({ actionId, actionArgs: stored, status })} />);
}

describe('usage approvals', () => {
    it.each(['open', 'executed'] as const)('lists every limit the named reset clears in the account page’s words (%s)', async status => {
        harness = await createQualifiedQuotaTestHarness({ snapshot: usage(['five_hour', 'seven_day', 'seven_day_opus']) });
        const card = await renderReview('connectedServices.quota.reset', reset, status);
        await settled(() => expect(card.getTextContent()).toContain('5-hour limit · Weekly limit · Weekly Opus'));
    });

    const USED = 'This reset was used.';
    const GONE = 'No longer listed';
    const ALREADY_USED = 'This reset had already been used. It can’t be used again.';
    const NOT_USED = 'This request didn\'t use a reset credit. The limit had already reset, or a credit was already applied to it.';
    const NOT_LISTED = 'This reset isn’t listed in the account’s usage, so its limits can’t be shown';
    const receipt = (status: string) => ({ ok: true, result: { ok: true, snapshot: null, receipt: { idempotencyKey: 'attempt-1', providerCreditId: 'credit-1', status } } });
    const spent = { ...usage([]), recoveryCredits: { availableCount: 0, credits: [] }, recoveryCreditDetails: {} };
    const renderSettled = async (execution: unknown, status: 'executed' | 'failed' = 'executed') => await renderScreen(
        <ActionApprovalFieldsCard serverId={getActiveServerSnapshot().serverId} presentation={describeApprovalRequestFields({
            actionId: 'connectedServices.quota.reset', status, execution, actionArgs: settleApprovalRequestActionArgs(
                { v: 1, status: 'open', actionId: 'connectedServices.quota.reset', actionArgs: reset } as never) } as never)} />);

    it('says a spent reset was used once the account no longer lists it', async () => {
        harness = await createQualifiedQuotaTestHarness({ snapshot: spent });
        const card = await renderSettled(receipt('consumed'));
        await settled(() => expect(card.getTextContent()).toContain(GONE));
        expect(card.getTextContent()).toContain(USED);
        expect(card.getTextContent()).not.toContain(UNREADABLE);
    });

    it('keeps the limits of a spent reset the account still lists', async () => {
        harness = await createQualifiedQuotaTestHarness({ snapshot: usage(['seven_day']) });
        const card = await renderSettled(receipt('consumed'));
        await settled(() => expect(card.getTextContent()).toContain('Weekly limit'));
        expect(card.getTextContent()).toContain(USED);
        expect(card.getTextContent()).not.toContain(GONE);
    });

    it('keeps a failed read apart from a spent reset', async () => {
        harness = await createQualifiedQuotaTestHarness({ snapshot: spent });
        harness.read.mockImplementation(async () => new Response('{}', { status: 503 }));
        const card = await renderSettled(receipt('consumed'));
        await settled(() => expect(card.getTextContent()).toContain(UNREADABLE));
    });

    it.each([
        ['already_consumed', 'executed', receipt('already_consumed'), ALREADY_USED, NOT_USED],
        ['nothing_to_reset', 'failed', { ok: false, errorCode: 'connected_service_quota_recovery_credit_nothing_to_reset', error: 'nothing to reset' }, NOT_USED, ALREADY_USED],
    ] as const)('never claims a spend for %s', async (_result, status, execution, text, other) => {
        harness = await createQualifiedQuotaTestHarness({ snapshot: spent });
        const card = await renderSettled(execution, status);
        await settled(() => expect(card.getTextContent()).toContain(text));
        for (const claim of [USED, other, 'It cannot be returned']) expect(card.getTextContent()).not.toContain(claim);
    });

    it('never says an unspent reset was used', async () => {
        harness = await createQualifiedQuotaTestHarness({ snapshot: spent });
        const card = await renderSettled({ ok: false, errorCode: 'connected_service_quota_recovery_credit_not_available', error: 'not available' }, 'failed');
        await settled(() => expect(card.getTextContent()).toContain(NOT_LISTED));
        expect(card.getTextContent()).not.toContain(USED);
    });

    it('says the usage could not be read instead of blaming the provider', async () => {
        harness = await createQualifiedQuotaTestHarness({ snapshot: usage(['five_hour']) });
        harness.read.mockImplementation(async () => new Response('{}', { status: 503 }));
        const card = await renderReview('connectedServices.quota.reset', reset);
        await settled(() => expect(card.getTextContent()).toContain(UNREADABLE));
        expect(card.getTextContent()).not.toContain('doesn’t say which limits');
    });

    it('says the provider is silent only when a read credit lists no limit', async () => {
        harness = await createQualifiedQuotaTestHarness({ snapshot: usage([]) });
        const card = await renderReview('connectedServices.quota.reset', reset);
        await settled(() => expect(card.getTextContent()).toContain('The provider doesn’t say which limits this resets'));
    });

    it('names the source a deletion empties by its Agent and folder, without storing the folder', async () => {
        harness = await createQualifiedQuotaTestHarness();
        const { serverId } = getActiveServerSnapshot();
        const input = { serverId, machineId: 'machine-first', sourceId: 'source-1' };
        machineRpc.mockResolvedValue({ sources: [{ ...input, agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
            root: { kind: 'default', path: '/srv/usage/.codex' }, consent: 'enabled', status: 'ready', coverage: 'complete', pendingCount: 0, asOfMs: 1 }] });
        const card = await renderReview('usage.sources.history.delete', input);
        await settled(() => expect(card.getTextContent()).toContain('Codex · /srv/usage/.codex'));
        expect(card.getTextContent()).toContain('Everything collected from this source');
        expect(card.getTextContent()).toContain('Stops until you allow it again');
        expect(JSON.stringify(settleApprovalRequestActionArgs({ v: 1, status: 'open', actionId: 'usage.sources.history.delete', actionArgs: input } as never)))
            .not.toContain('/srv/usage');
    });
});
