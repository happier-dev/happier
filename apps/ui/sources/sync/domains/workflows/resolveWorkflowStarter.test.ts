import { afterEach, describe, expect, it, vi } from 'vitest';
import { getWorkflowStarterExamplesV1, materializeWorkflowStarterExample } from '@happier-dev/protocol/workflows/builtins/examples';
import { preloadTranslationsForSettings, setPreferredLanguageFromSettings } from '@/text';

import type { WorkflowActionExecute } from './callWorkflowAction';
import { listWorkflowStarters, resolveWorkflowStarter } from './resolveWorkflowStarter';

function createExecuteStub(
    handler: (actionId: string, input: unknown) => Promise<{ ok: true; result: unknown }>,
): WorkflowActionExecute {
    const fn = vi.fn(handler) as unknown as WorkflowActionExecute;
    (fn as unknown as { confirmed: WorkflowActionExecute }).confirmed = fn;
    return fn;
}

describe('resolveWorkflowStarter', () => {
    afterEach(() => setPreferredLanguageFromSettings('en'));

    it('opens a new German draft with localized step names and the original workflow references', async () => {
        await preloadTranslationsForSettings('de');
        setPreferredLanguageFromSettings('de');
        const starter = getWorkflowStarterExamplesV1().find(example => example.key === 'ask-once')!;
        const execute = createExecuteStub(async () => ({ ok: true, result: materializeWorkflowStarterExample(starter) }));
        const result = await resolveWorkflowStarter({ key: starter.key, timezone: null }, { execute });

        expect(result).toMatchObject({
            status: 'ready',
            example: { definition: {
                blocks: [{ ...starter.definition.blocks[0], name: 'Anfrage beantworten' }],
                finalOutput: starter.definition.finalOutput,
            } },
        });
    });
});

describe('listWorkflowStarters pagination safety', () => {
    it('terminates cleanly when a transport returns a non-advancing cursor instead of looping forever', async () => {
        const [first] = getWorkflowStarterExamplesV1();
        const execute = createExecuteStub(async (_actionId, input) => {
            const cursor = (input as { cursor?: number }).cursor ?? 0;
            // First page advances to cursor=1, second page repeats cursor=1 (non-advancing).
            return {
                ok: true,
                result: {
                    examples: [first],
                    totalCount: 99,
                    hasMore: true,
                    nextCursor: cursor === 0 ? 1 : 1,
                    definitionsIncluded: true,
                },
            };
        });

        const controller = new AbortController();
        const result = await listWorkflowStarters(undefined, controller.signal, { execute });

        expect(execute).toHaveBeenCalledTimes(2);
        expect(result.examples).toHaveLength(2);
        expect(result.hasMore).toBe(false);
        expect(result.nextCursor).toBeUndefined();
    });

    it('terminates cleanly when a transport returns an empty page with hasMore=true', async () => {
        const execute = createExecuteStub(async () => ({
            ok: true,
            result: {
                examples: [],
                totalCount: 10,
                hasMore: true,
                nextCursor: 5,
                definitionsIncluded: true,
            },
        }));

        const controller = new AbortController();
        const result = await listWorkflowStarters(undefined, controller.signal, { execute });

        expect(execute).toHaveBeenCalledTimes(1);
        expect(result.examples).toEqual([]);
        expect(result.hasMore).toBe(false);
        expect(result.nextCursor).toBeUndefined();
    });
});
