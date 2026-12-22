import { afterEach, describe, expect, it, vi } from 'vitest';
import * as React from 'react';
import { installApprovalCommonModuleMocks } from './approvalsTestHelpers';
import { describeApprovalActionFields } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import { settleApprovalRequestActionArgs } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import { renderScreen } from '@/dev/testkit';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';

// The Machine's answer is a transport boundary; the Action port, its result check and the Account stay real.
const machineRpc = vi.hoisted(() => vi.fn());
installApprovalCommonModuleMocks({ text: () => vi.importActual<typeof import('@/text')>('@/text') });
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({ machineRpcWithServerScope: machineRpc }));
const { createQualifiedQuotaTestHarness } = await import('@/hooks/server/connectedServices/qualifiedConnectedAccountQuotaTestHarness');
const { ActionApprovalFieldsCard } = await import('./ActionApprovalFieldsCard');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');


let harness: Awaited<ReturnType<typeof createQualifiedQuotaTestHarness>> | undefined;
afterEach(async () => { machineRpc.mockReset(); standardCleanup(); await harness?.dispose(); harness = undefined; });

const settled = (check: () => void) => vi.waitFor(check, { timeout: 10_000, interval: 50 });
async function renderReview(actionId: string, actionArgs: unknown, status: 'open' | 'executed' = 'open') {
    const stored = status === 'open' ? actionArgs : settleApprovalRequestActionArgs({ v: 1, status: 'open', actionId, actionArgs } as never);
    return await renderScreen(<ActionApprovalFieldsCard serverId={getActiveServerSnapshot().serverId}
        presentation={describeApprovalActionFields({ actionId, actionArgs: stored, status })} />);
}

describe('usage approvals', () => {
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
