import { describe, expect, it, vi } from 'vitest';

import {
    createClaudePermissionEngine,
    type ClaudePermissionContext,
} from './createClaudePermissionEngine.js';

function createContextWithRequestDecision(
    requestDecision: ReturnType<typeof vi.fn>,
): ClaudePermissionContext {
    return {
        agentRuntime: { modes: { bind: () => ({ dispose() {} }), complete: async () => {} } },
        sessions: {
            current: {
                permissions: {
                    requestDecision,
                    getMode: () => 'default',
                },
            },
        },
    } as ClaudePermissionContext;
}

function createContextFixture(decision: 'approved' | 'denied' | 'abort') {
    const requestDecision = vi.fn(async () => ({
        decision,
        rationale: decision === 'denied' ? 'Denied by policy' : undefined,
    }));
    const ctx = createContextWithRequestDecision(requestDecision);
    return { ctx, requestDecision };
}

describe('createClaudePermissionEngine', () => {
    it('offers the existing aborting Claude stop outcome', async () => {
        const requestDecision = vi.fn(async (request: Parameters<ClaudePermissionContext['sessions']['current']['permissions']['requestDecision']>[0]) => {
            const choices = request.nativeChoices!;
            const stop = choices.choices.find(choice => choice.id === 'stop');
            expect(stop).toMatchObject({ decision: 'abort', scope: 'once' });
            expect(stop?.response).toEqual({ approved: false, decision: 'abort' });
            return { decision: 'abort' as const, nativeChoice: { requirementId: choices.requirementId, choiceId: 'stop' } };
        });
        const result = await createClaudePermissionEngine(createContextWithRequestDecision(requestDecision))
            .canCallTool('Bash', { command: 'pwd' }, { requestId: 'stop-native' });
        expect(result).toEqual({ behavior: 'deny', interrupt: true, message: 'Permission denied' });
    });
    it('offers the existing plan approval modes and request-changes feedback from the producer', async () => {
        const { ctx, requestDecision } = createContextFixture('approved');
        await createClaudePermissionEngine(ctx).canCallTool('ExitPlanMode', { plan: 'Make the change' }, { requestId: 'plan-modes' });
        expect(requestDecision.mock.calls[0]?.[0].nativeChoices.choices).toEqual(expect.arrayContaining([
            ...(['default', 'acceptEdits', 'bypassPermissions'] as const).map(mode => expect.objectContaining({
                id: `approve:${mode}`, scope: 'session', response: { approved: true, decision: 'approved', mode,
                    updatedPermissions: [{ type: 'setMode', mode, destination: 'session' }] },
            })),
            expect.objectContaining({ id: 'deny', decision: 'denied', allowsFeedback: true }),
        ]));
    });
    it.each(['ExitPlanMode', 'exit_plan_mode'])('clears the saved Plan selection when %s is approved', async (toolName) => {
        const { ctx } = createContextFixture('approved');
        let selectedMode: string | null = 'plan';
        const engine = createClaudePermissionEngine({ ...ctx, agentRuntime: { modes: {
            bind: () => ({ dispose() {} }),
            complete: async ({ modeId }) => { if (selectedMode === modeId) selectedMode = null; },
        } } });
        expect((await engine.canCallTool(toolName, { plan: 'Review the change' })).behavior).toBe('allow');
        expect(selectedMode).toBeNull();
    });

    it('maps Claude tool checks to the host session permission surface', async () => {
        const { ctx, requestDecision } = createContextFixture('approved');
        const engine = createClaudePermissionEngine(ctx);

        const result = await engine.canCallTool('Edit', { file_path: 'README.md' }, {
            signal: new AbortController().signal,
            toolUseId: 'toolu_1',
        });

        expect(requestDecision).toHaveBeenCalledWith(expect.objectContaining({
            provider: 'claude',
            requestId: 'toolu_1',
            toolCallId: 'toolu_1',
            toolName: 'Edit',
            input: { file_path: 'README.md' },
        }), expect.objectContaining({
            signal: expect.any(AbortSignal),
        }));
        expect(result).toEqual({
            behavior: 'allow',
            updatedInput: { file_path: 'README.md' },
        });
    });

    it('offers a session grant covering the Claude edit tools', async () => {
        const { ctx, requestDecision } = createContextFixture('approved');
        await createClaudePermissionEngine(ctx).canCallTool('Edit', { file_path: 'README.md' }, { requestId: 'edit-ask' });
        const request = requestDecision.mock.calls[0]?.[0];
        expect(request.nativeChoices).toMatchObject({
            requirementId: 'edit-ask', source: 'claude',
            choices: expect.arrayContaining([
                expect.objectContaining({ id: 'allow_all_edits', decision: 'approved', scope: 'session', response: {
                    approved: true, decision: 'approved', allowedTools: ['Edit', 'MultiEdit', 'Write', 'NotebookEdit'],
                } }),
            ]),
        });
    });

    it('still offers the next modes when Claude requires an answer to a plan', async () => {
        const { ctx, requestDecision } = createContextFixture('approved');
        await createClaudePermissionEngine(ctx).canCallTool('ExitPlanMode', { plan: 'Make the change' }, {
            toolUseId: 'toolu_plan', requireExplicitApproval: true,
        });
        const request = requestDecision.mock.calls[0]?.[0];
        expect(request).toMatchObject({ requestId: 'toolu_plan', requireExplicitApproval: true });
        expect(request.source).not.toBe('native_tool_approval_once');
        expect(request.nativeChoices.choices.map((choice: { id: string }) => choice.id)).toEqual([
            'allow', 'approve:default', 'approve:acceptEdits', 'approve:bypassPermissions', 'deny', 'stop',
        ]);
    });

    it('offers only per-call approval when Claude requires an answer for an MCP tool', async () => {
        const toolName = 'mcp__records__publish';
        const input = { record: 'fixture' };
        const { ctx, requestDecision } = createContextFixture('approved');
        const result = await createClaudePermissionEngine(ctx).canCallTool(toolName, input, {
            requestId: 'native-envelope',
            toolUseId: 'toolu_publish',
            requireExplicitApproval: true,
        });
        const request = requestDecision.mock.calls[0]?.[0];
        expect(request).toMatchObject({
            requestId: 'toolu_publish',
            toolName,
            requireExplicitApproval: true,
            source: 'native_tool_approval_once',
        });
        expect(request.nativeChoices.choices.filter((choice: { response: { approved: boolean } }) => choice.response.approved))
            .toEqual([expect.objectContaining({ id: 'allow', scope: 'once' })]);
        expect(result).toEqual({ behavior: 'allow', updatedInput: input });
    });

    it.each([undefined, 'child'])('projects AskUserQuestion answers and binds only the main tool call (agentId %s)', async (agentId) => {
        const requestDecision = vi.fn<ClaudePermissionContext['sessions']['current']['permissions']['requestDecision']>(async () => ({
            decision: 'approved',
            answers: {
                'Continue with cleanup?': ['Keep the files'],
                checks: ['types', 'unit'],
            },
        }));
        const ctx = createContextWithRequestDecision(requestDecision);
        const engine = createClaudePermissionEngine(ctx);

        const questions = [
            { question: 'Continue with cleanup?' },
            { id: 'checks', question: 'Which checks?', multiSelect: true, options: [
                { id: 'unit', label: 'Unit tests, then integration' }, { id: 'types', label: 'Say \"typecheck\"' },
            ] },
        ];
        const options = { toolUseId: 'toolu_ask_1', agentId };
        const result = await engine.canCallTool('AskUserQuestion', { questions }, options);

        const request = requestDecision.mock.calls[0]?.[0];
        expect(request).toHaveProperty('requestId', 'toolu_ask_1');
        if (agentId) {
            expect(request).not.toHaveProperty('toolCallId');
        } else {
            expect(request).toHaveProperty('toolCallId', 'toolu_ask_1');
        }

        expect(requestDecision).toHaveBeenCalledWith(expect.objectContaining({
            input: {
                questions: questions.map(question => ({ ...question, freeform: {} })),
            },
        }), expect.any(Object));

        expect(result).toEqual({
            behavior: 'allow',
            updatedInput: {
                questions,
                answers: {
                    'Continue with cleanup?': 'Keep the files',
                    'Which checks?': 'Unit tests, then integration, Say \"typecheck\"',
                },
            },
        });
    });

    it('carries structured ask_user_question answers into Claude updated input', async () => {
        const requestDecision = vi.fn(async () => ({
            decision: 'approved' as const,
            answers: { 'Remove scratch files?': ['Keep them'] },
        }));
        const ctx = createContextWithRequestDecision(requestDecision);
        const engine = createClaudePermissionEngine(ctx);

        const result = await engine.canCallTool('ask_user_question', {
            questions: [{ question: 'Remove scratch files?' }],
        }, {
            toolUseId: 'toolu_ask_2',
        });

        expect(result).toEqual({
            behavior: 'allow',
            updatedInput: {
                questions: [{ question: 'Remove scratch files?' }],
                answers: { 'Remove scratch files?': 'Keep them' },
            },
        });
    });

    it('uses host-updated tool input when the permission surface supplies it', async () => {
        const requestDecision = vi.fn(async () => ({
            decision: 'approved' as const,
            updatedInput: { command: 'echo safe' },
        }));
        const ctx = createContextWithRequestDecision(requestDecision);
        const engine = createClaudePermissionEngine(ctx);

        const result = await engine.canCallTool('Bash', { command: 'echo unsafe' }, {
            toolUseId: 'toolu_bash_1',
        });

        expect(result).toEqual({
            behavior: 'allow',
            updatedInput: { command: 'echo safe' },
        });
    });

    it('maps host denial to a refusal the model can answer', async () => {
        const { ctx } = createContextFixture('denied');
        const engine = createClaudePermissionEngine(ctx);

        await expect(engine.canCallTool('Write', { file_path: 'README.md' }, {
            signal: new AbortController().signal,
        })).resolves.toEqual({
            behavior: 'deny',
            message: 'Denied by policy',
        });
    });

    it('preserves host-supplied updatedPermissions through the allow result', async () => {
        const requestDecision = vi.fn(async () => ({
            decision: 'approved' as const,
            updatedPermissions: [{ type: 'addRules', rules: [{ toolName: 'Bash' }] }],
        }));
        const ctx = createContextWithRequestDecision(requestDecision);
        const engine = createClaudePermissionEngine(ctx);

        const result = await engine.canCallTool('Bash', { command: 'ls' }, { toolUseId: 'toolu_rule_1' });

        expect(result).toEqual({
            behavior: 'allow',
            updatedInput: { command: 'ls' },
            updatedPermissions: [{ type: 'addRules', rules: [{ toolName: 'Bash' }] }],
        });
    });

    it('synthesizes a setMode default updatedPermissions when ExitPlanMode is approved', async () => {
        const { ctx } = createContextFixture('approved');
        const engine = createClaudePermissionEngine(ctx);

        const result = await engine.canCallTool('ExitPlanMode', { plan: 'do the thing' }, {
            toolUseId: 'toolu_exit_plan_1',
        });

        expect(result).toEqual({
            behavior: 'allow',
            updatedInput: { plan: 'do the thing' },
            updatedPermissions: [{ type: 'setMode', mode: 'default', destination: 'session' }],
        });
    });

    it('respects host-supplied updatedPermissions on ExitPlanMode instead of synthesizing', async () => {
        const requestDecision = vi.fn(async () => ({
            decision: 'approved' as const,
            updatedPermissions: [{ type: 'setMode', mode: 'acceptEdits' }],
        }));
        const ctx = createContextWithRequestDecision(requestDecision);
        const engine = createClaudePermissionEngine(ctx);

        const result = await engine.canCallTool('exit_plan_mode', { plan: 'x' }, {
            toolUseId: 'toolu_exit_plan_2',
        });

        expect(result).toEqual({
            behavior: 'allow',
            updatedInput: { plan: 'x' },
            updatedPermissions: [{ type: 'setMode', mode: 'acceptEdits' }],
        });
    });
});
