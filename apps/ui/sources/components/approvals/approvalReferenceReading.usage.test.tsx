import { afterEach, describe, expect, it, vi } from 'vitest';
import * as React from 'react';
import { installApprovalCommonModuleMocks } from './approvalsTestHelpers';
import { describeApprovalActionFields, describeApprovalRequestFields } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import { settleApprovalRequestActionArgs } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { normalizeUsageQuery } from '@happier-dev/protocol/inputs/usageQuery';

// The Machine's answer is a transport boundary; the Action port, its result check and the Account stay real.
const machineRpc = vi.hoisted(() => vi.fn());
installApprovalCommonModuleMocks({ text: () => vi.importActual<typeof import('@/text')>('@/text') });
// After the line above: the test kit reads the App's texts while it loads.
const { renderHook, renderScreen, standardCleanup } = await import('@/dev/testkit');
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({ machineRpcWithServerScope: machineRpc }));
const { createQualifiedQuotaTestHarness, quotaTestSnapshot, quotaTestResponse } = await import('@/hooks/server/connectedServices/qualifiedConnectedAccountQuotaTestHarness');
const { ActionApprovalFieldsCard } = await import('./ActionApprovalFieldsCard');
const { useActionApprovalReview, readApprovalCannotRunReason } = await import('./actionApprovalReview');
const { presentActionApproval } = await import('./actionApprovalPresentation');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');

const ref = { service: { pluginId: 'happier.agent.claude', localId: 'claude-subscription' }, accountId: 'work' };
const meter = (meterId: string, label: string) => ({ meterId, label, used: 100, limit: 100, unit: 'count' as const, utilizationPct: 100, resetsAt: null, status: 'ok' as const, details: {} });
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

    it('shows the receipt’s cleared limits even after the spent credit leaves the inventory', async () => {
        harness = await createQualifiedQuotaTestHarness({ snapshot: spent });
        const execution = receipt('consumed');
        const card = await renderSettled({ ...execution, result: { ...execution.result, receipt: {
            ...execution.result.receipt, clearedProviderLimitIds: ['five_hour', 'seven_day_opus'],
        } } });
        await settled(() => expect(card.getTextContent()).toContain('5-hour limit · Weekly Opus'));
        expect(card.getTextContent()).toContain(USED);
        expect(card.getTextContent()).not.toContain(GONE);
    });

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

    const askAbout = (input: Readonly<{ serverId: string }>, actionId = 'usage.sources.history.delete') => ApprovalRequestV2Schema.parse({ v: 2, status: 'open',
        createdAtMs: 1, updatedAtMs: 1, requestedSurface: 'agent', createdBy: { surface: 'agent', sessionId: 's1' },
        executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent', caller: { kind: 'session', sessionId: 's1', starterDepth: 0, turnDepth: 0 },
            accountId: 'person', serverId: input.serverId, machineId: 'machine-first', sessionId: 's1', actionId, requestId: 'ask-1' },
        actionId, actionArgs: input, summary: 'Usage source' });
    const sourceAnswer = (input: object) => ({ sources: [{ ...input, agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
        root: { kind: 'default', path: '/srv/usage/.codex' }, consent: 'enabled', status: 'ready', coverage: 'complete', pendingCount: 0, asOfMs: 1 }] });
    const SOURCE_UNREADABLE = 'This source’s name couldn’t be read. Its Machine may be offline, or the source may be gone.';

    it.each([
        ['names the source', (input: object) => sourceAnswer(input), 'Codex · /srv/usage/.codex'],
        ['says why it could not', () => { throw new Error('Machine offline'); }, SOURCE_UNREADABLE],
    ] as const)('holds Approve while the page looks up what a deletion empties, until it %s', async (_name, answer, shown) => {
        harness = await createQualifiedQuotaTestHarness();
        const { serverId } = getActiveServerSnapshot();
        const input = { serverId, machineId: 'machine-first', sourceId: 'source-1' };
        let release: () => void = () => {};
        const held = new Promise<void>(resolve => { release = resolve; });
        machineRpc.mockImplementation(async () => { await held; return answer(input); });
        const request = askAbout(input);
        const card = await renderReview('usage.sources.history.delete', input);
        const review = await renderHook(() => useActionApprovalReview(request, serverId));
        await settled(() => expect(machineRpc).toHaveBeenCalled());
        expect(card.getTextContent()).not.toContain(shown);
        expect(review.getCurrent().admission?.status).toBe('unavailable');
        // Waiting for a name is not a request that can't run, and it doesn't move where the request is decided.
        expect(readApprovalCannotRunReason(review.getCurrent().admission)).toBeNull();
        const decidedInPlace = review.getCurrent().simple;
        release();
        await settled(() => expect(review.getCurrent().admission?.status).toBe('available'));
        await settled(() => expect(card.getTextContent()).toContain(shown));
        expect(review.getCurrent().simple).toBe(decidedInPlace);
        // The page's row and its Approve wait for the same read.
        expect(machineRpc).toHaveBeenCalledTimes(1);
    });

    it('titles allowing and stopping collection differently and names what stays', async () => {
        harness = await createQualifiedQuotaTestHarness();
        const { serverId } = getActiveServerSnapshot();
        const input = { serverId, machineId: 'machine-first', sourceId: 'source-1' };
        machineRpc.mockResolvedValue(sourceAnswer(input));
        const consent = 'usage.sources.consent.set';
        const settledArgs = (enabled: boolean) => settleApprovalRequestActionArgs(
            { v: 1, status: 'open', actionId: consent, actionArgs: { ...input, enabled } } as never);
        for (const [enabled, title] of [[true, 'Allow usage collection'], [false, 'Stop collecting usage']] as const) {
            for (const actionArgs of [{ ...input, enabled }, settledArgs(enabled)]) {
                expect(presentActionApproval({ actionId: consent, actionArgs, kind: 'confirmation' }))
                    .toMatchObject({ title, confirmLabel: title });
            }
        }
        const allow = await renderReview(consent, { ...input, enabled: true });
        await settled(() => expect(allow.getTextContent()).toContain('Codex · /srv/usage/.codex'));
        expect(allow.getTextContent()).toContain('Usage records already there that Happier hasn’t read yet, and new ones as they appear');
        const stop = await renderReview(consent, { ...input, enabled: false });
        await settled(() => expect(stop.getTextContent()).toContain('Stops. Usage already collected stays.'));
        expect(stop.getTextContent()).not.toContain('already there');
    });

    it('names a server a person set up by its address', async () => {
        harness = await createQualifiedQuotaTestHarness();
        const input = { serverId: getActiveServerSnapshot().serverId, machineId: 'machine-first', sourceId: 'source-1' };
        const answer = sourceAnswer(input);
        machineRpc.mockResolvedValue({ sources: [{ ...answer.sources[0], agent: { pluginId: 'happier.agent.opencode', localId: 'opencode' },
            root: { kind: 'default', path: null }, externalSessionSource: { kind: 'opencodeServer', baseUrl: 'http://127.0.0.1:4096' } }] });
        const card = await renderReview('usage.sources.consent.set', { ...input, enabled: true });
        await settled(() => expect(card.getTextContent()).toContain('OpenCode · http://127.0.0.1:4096'));
    });

    it('titles a Coach fix and its Undo with what they change, open or settled', () => {
        const query = normalizeUsageQuery({ period: { startMs: 100, endMs: 200 } });
        const reference = { query, evidenceKey: 'finding-1' };
        const target = { t: 'allMachines' as const };
        const title = (actionId: string, actionArgs: unknown, preview?: unknown) => {
            const settled = settleApprovalRequestActionArgs({ v: 1, status: 'open', actionId, actionArgs, preview } as never);
            const [open, after] = [[actionArgs, preview], [settled, undefined]].map(([args, facts]) =>
                presentActionApproval({ actionId, actionArgs: args, preview: facts, kind: 'request' } as never).title);
            expect(after).toBe(open);
            return open;
        };
        const mcp = (enabled: boolean) => ({ usageCoachRemedy: { kind: 'mcp_binding', bindingId: 'binding', serverId: 'docs', target, enabled, expectedRevision: 1 } });
        expect(title('usage.coach.apply', reference, mcp(false))).toBe('Turn off MCP server');
        expect(title('usage.coach.apply', reference, mcp(true))).toBe('Turn on MCP server');
        expect(title('usage.coach.apply', reference, { usageCoachRemedy: { kind: 'model', sessionId: 'session', modelId: 'small' } })).toBe('Switch model');
        // Undo keeps the rules it put back.
        const restored = { ...reference, serverId: 'docs', where: { kind: 'replace', rules: [{ target, enabled: true }] } };
        expect(presentActionApproval({ actionId: 'usage.coach.undo', actionArgs: restored, kind: 'request' } as never).title).toBe('Turn on MCP server');
        // Without the recorded fix there is no change to name.
        expect(title('usage.coach.apply', reference)).toBe('Apply a Coach remedy');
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
        expect(card.getTextContent()).toContain('Usage from Happier sessions isn\'t affected.');
        expect(JSON.stringify(settleApprovalRequestActionArgs({ v: 1, status: 'open', actionId: 'usage.sources.history.delete', actionArgs: input } as never)))
            .not.toContain('/srv/usage');
    });
});
