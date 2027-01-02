import { describe, expect, it, vi } from 'vitest';

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});

const { coreSubAgentRunTools } = await import('./subAgentRun');
const { presentExecutionRunResultFailure } = await import('@/components/sessions/presentation/sessionRuntimeIssuePresentation');

// The tool result a failed delegate Run stored on 12-15 (Session cmxocvlvd06n92zm2p6e1u3a3, seq 3): the executor
// writes its error code into `summary`.
function delegateRun(result: Record<string, unknown>, state: 'error' | 'completed') {
    return {
        name: 'SubAgentRun', state, description: null, createdAt: 1, startedAt: 1, completedAt: 2,
        input: { runId: 'run_1', intent: 'delegate', backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, instructions: 'Ask once.' },
        result,
    };
}

function subtitle(tool: ReturnType<typeof delegateRun>): string | null {
    return coreSubAgentRunTools.SubAgentRun.extractSubtitle({ metadata: null, tool: tool as never });
}

describe('SubAgentRun row subtitle', () => {
    it('reads a failed Run in the Run failure sentence, never the executor code in its summary', () => {
        const code = 'connected_account_purpose_catalog_unavailable';
        const tool = delegateRun({ status: 'failed', summary: code, runId: 'run_1', callId: 'call_1', sidechainId: 'call_1',
            intent: 'delegate', error: { code: 'connected_services_default_unavailable', message: code } }, 'error');

        const line = subtitle(tool);
        expect(line).not.toContain(code);
        // The same sentence the open Run view says for this failure (its owner), first line only.
        expect(line).toBe(presentExecutionRunResultFailure(tool.result)?.split('\n')[0]);
    });

    it('keeps a finished Run\'s own summary', () => {
        expect(subtitle(delegateRun({ status: 'succeeded', summary: 'Delegated output.' }, 'completed'))).toBe('Delegated output.');
    });

    it('adds nothing to a stopped Run but a reason that says more', () => {
        const stopped = (summary: string) => subtitle(delegateRun({ status: 'cancelled', summary, runId: 'run_1', intent: 'delegate' }, 'completed'));
        expect(stopped('Cancelled')).toBeNull();
        expect(stopped('Cancelled: the folder was removed.')).toBe('Cancelled: the folder was removed.');
    });
});
