import { describe, expect, it, vi } from 'vitest';
import type { AgentMessage } from '@/agent/core/AgentMessage';
import type { AgentRuntime } from '@happier-dev/plugin-sdk/agents/runtime';

import { createNativeAgentExecutionRunHostRuntime } from './nativeAgentExecutionRun';

describe('saved Review import through the finite Run host', () => {
    it.each(['valid', 'invalid', 'unsupported'] as const)('uses only the vendor decoder for a %s import', async scenario => {
        const open = vi.fn(async (): Promise<never> => {
            throw new Error('A saved Review import attempted a fresh vendor run');
        });
        const savedReviewDocument = '{"native_summary":"A previously completed review"}';
        const executionRuns = {
            open,
            ...(scenario !== 'unsupported' ? { readSavedReview(document: string) {
                if (scenario === 'invalid' || document !== savedReviewDocument) throw new Error('Unparseable native content');
                return { summary: 'A previously completed review', reviewOutcome: 'complete' as const, findings: [] };
            } } : {}),
        };
        const runtime: AgentRuntime = { executionRuns };
        const host = createNativeAgentExecutionRunHostRuntime({
            runtime,
            lease: { pluginId: 'acme.review', pluginVersion: '1.0.0', agentId: 'acme.review/agents/default',
                localAgentId: 'default', occurrenceId: 'review-import', isCurrent: () => true },
            options: { cwd: '/repo', runId: 'review-import', scope: 'detached', backendId: 'acme.review/agents/default',
                permissionMode: 'read_only', start: { intent: 'review', intentInput: { savedReviewDocument } } },
            supportsResume: false,
        });
        const messages: AgentMessage[] = [];
        host.subscribeMessages(message => messages.push(message));
        try {
            if (scenario !== 'valid') {
                await expect(host.provisionRuntime({ initialPrompt: 'Import Review' }))
                    .rejects.toMatchObject({ code: `review_import_${scenario}` });
                expect(open).not.toHaveBeenCalled();
                return;
            }
            await host.provisionRuntime({ initialPrompt: 'Import Review' });
            await host.waitForTurnCompletion!();
            expect(messages.filter(message => message.type === 'model-output').map(message => message.textDelta).join(''))
                .toContain('A previously completed review');
            expect(open).not.toHaveBeenCalled();
        } finally {
            await host.dispose();
        }
    });
});
