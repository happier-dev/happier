import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, createTestSessionTranscriptSource, renderWithSessionTranscriptSource, standardCleanup } from '@/dev/testkit';
import { installPermissionShellCommonModuleMocks } from './permissionShellTestHelpers';

installPermissionShellCommonModuleMocks({
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({ translate: (key) => key });
    },
    storage: importOriginal => importOriginal(),
});

const { PermissionFooter } = await import('./PermissionFooter');

afterEach(standardCleanup);

describe('PermissionFooter cost contract', () => {
    it('does not re-render historical settled PermissionFooters when unrelated agentState requests arrive or settle', async () => {
        const source = createTestSessionTranscriptSource({
            sessionId: 's1',
            serverId: 'srv-1',
            agentState: { requests: {} },
            metadata: { flavor: 'claude' } as any,
        });

        let renderCount = 0;
        const originalUseAgentState = source.useAgentState;
        const originalUseAgentStateSelection = source.useAgentStateSelection;
        const originalUsePendingRequests = source.usePendingRequests;
        const trackedSource = {
            ...source,
            useAgentState: () => originalUseAgentState(),
            useAgentStateSelection: <T,>(select: (state: any) => T) => originalUseAgentStateSelection(select),
            usePendingRequests: () => originalUsePendingRequests(),
        };

        const settledPermission = {
            id: 'perm-historical-1',
            status: 'approved' as const,
            decision: 'approved' as const,
        };
        const toolInput = { command: 'echo ok' };
        const metadata = { flavor: 'claude' };

        function Probe() {
            return (
                <React.Profiler id="settled-footer" onRender={() => { renderCount += 1; }}>
                    <PermissionFooter
                        permission={settledPermission}
                        sessionId="s1"
                        serverId="srv-1"
                        toolName="Bash"
                        toolInput={toolInput}
                        metadata={metadata}
                    />
                </React.Profiler>
            );
        }

        const screen = await renderWithSessionTranscriptSource(<Probe />, trackedSource);
        const initialRenders = renderCount;
        expect(initialRenders).toBeGreaterThanOrEqual(1);

        // Simulate 10 unrelated permission requests arriving and settling on the session
        for (let i = 0; i < 10; i += 1) {
            await act(async () => {
                source.update({
                    messages: [],
                    reducerState: null,
                    metadata: { flavor: 'claude' } as any,
                    agentState: {
                        requests: {
                            [`unrelated-${i}`]: {
                                tool: 'Bash',
                                arguments: { command: `cmd-${i}` },
                                createdAt: 1000 + i,
                            },
                        },
                    },
                });
            });
        }

        // Historical settled PermissionFooter must have 0 extra renders on unrelated agentState/pending request churn.
        expect(renderCount - initialRenders).toBe(0);
        await screen.unmount();
    });
});
