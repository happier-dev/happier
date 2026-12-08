import { describe, expect, it } from 'vitest';

import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/ProviderEnforcedPermissionHandler';
import { FakePermissionSession } from '@/testkit/backends/permissionHandler';
import { withTempDir } from '@/testkit/fs/tempDir';

import { createKimiBackend } from './backend';
import { createKimiLoopbackEnvironment, createKimiLoopbackModel, KIMI_FIXTURE_QUESTIONS } from './kimiLoopbackModel.testkit';

const executable = process.env.HAPPIER_TEST_KIMI_PATH?.trim();

describe.skipIf(!executable || process.platform === 'win32')('Kimi structured questions with the official CLI', () => {
    it('sends both accepted answers back to the model', async () => {
        await withTempDir('happier-kimi-elicitation-', async directory => {
            const model = await createKimiLoopbackModel(directory, { askUserQuestion: true });
            const session = new FakePermissionSession();
            const permissionHandler = new ProviderEnforcedPermissionHandler(session.asApiSessionClient(), {
                logPrefix: '[Kimi elicitation fixture]',
            });
            const backend = createKimiBackend({
                cwd: model.workspace,
                ...createKimiLoopbackEnvironment(model.home, executable!),
                permissionMode: 'default',
                permissionHandler,
            });
            try {
                const { sessionId } = await backend.startSession();
                await backend.sendPrompt(sessionId, 'Ask the two isolated fixture questions.');
                const pendingQuestion = () => Object.entries(session.snapshot().requests ?? {})
                    .find(([, request]) => request.tool === 'AskUserQuestion');
                await expect.poll(pendingQuestion, { timeout: 10_000 }).toEqual([
                    expect.stringContaining(':call_question_fixture'),
                    expect.objectContaining({
                        arguments: {
                            questions: KIMI_FIXTURE_QUESTIONS.map((question, index) => ({
                                id: `q${index}`,
                                header: question.header,
                                question: question.question,
                                multiSelect: 'multi_select' in question,
                                options: question.options,
                            })),
                        },
                    }),
                ]);
                await session.rpcHandlerManager.dispatchPermission({
                    id: pendingQuestion()![0],
                    approved: true,
                    structuredAnswersV1: { q0: ['Tests'], q1: ['CLI', 'Web'] },
                });
                await backend.waitForResponseComplete?.();
                expect(model.getRequestCount()).toBe(2);
                expect(model.getToolResponses()).toContain(JSON.stringify({ answers: {
                    [KIMI_FIXTURE_QUESTIONS[0].question]: 'Tests',
                    [KIMI_FIXTURE_QUESTIONS[1].question]: 'CLI, Web',
                } }));
            } finally {
                await backend.dispose();
                permissionHandler.reset();
                await model.close();
            }
        });
    }, 30_000);
});
