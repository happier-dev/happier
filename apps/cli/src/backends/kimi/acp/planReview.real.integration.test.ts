import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { AcpBackend } from '@/agent/acp/AcpBackend';
import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/ProviderEnforcedPermissionHandler';
import { FakePermissionSession } from '@/testkit/backends/permissionHandler';
import { withTempDir } from '@/testkit/fs/tempDir';

import { createKimiBackend } from './backend';
import { createKimiLoopbackEnvironment, createKimiLoopbackModel } from './kimiLoopbackModel.testkit';

const executable = process.env.HAPPIER_TEST_KIMI_PLAN_PATH?.trim();

describe.skipIf(!executable || process.platform === 'win32')('Kimi plan review with the official CLI', () => {
    it.each([
        { optionId: 'plan_approve', approved: true, mode: 'default' },
        { optionId: 'plan_revise', approved: false, mode: 'plan' },
        { optionId: 'plan_reject_and_exit', approved: false, mode: 'default' },
    ])('honors $optionId and remains in $mode after review', async ({ optionId, approved, mode }) => {
        await withTempDir('happier-kimi-plan-review-', async directory => {
            const model = await createKimiLoopbackModel(directory, { planReview: true });
            const session = new FakePermissionSession();
            const permissionHandler = new ProviderEnforcedPermissionHandler(session.asApiSessionClient(), {
                logPrefix: '[Kimi plan fixture]',
            });
            const backend = createKimiBackend({
                cwd: model.workspace,
                ...createKimiLoopbackEnvironment(model.home, executable!),
                permissionMode: 'yolo',
                permissionHandler,
            });
            try {
                if (!(backend instanceof AcpBackend)) throw new Error('Expected shared ACP backend');
                const { sessionId } = await backend.startSession();
                expect(backend.getSessionModeState()?.currentModeId).toBe('default');
                await backend.setSessionMode(sessionId, 'plan');
                await backend.sendPrompt(sessionId, 'Prepare a plan using only the isolated fixture.');
                const readReview = () => Object.entries(session.snapshot().requests ?? {})
                    .find(([, request]) => request.tool === 'ExitPlanMode');
                await expect.poll(readReview, { timeout: 10_000 }).toEqual([
                    expect.stringContaining(':call_plan_2'),
                    expect.objectContaining({
                        arguments: {
                            plan: expect.stringContaining('# Fixture plan'),
                            choices: expect.arrayContaining([expect.objectContaining({ id: optionId, approved })]),
                        },
                    }),
                ]);
                const [id, request] = readReview()!;
                await session.rpcHandlerManager.dispatchPermission({ id, occurrenceId: request.occurrenceId, approved, optionId });
                await backend.waitForResponseComplete();
                expect(backend.getSessionModeState()?.currentModeId).toBe(mode);
            } finally {
                await backend.dispose();
                permissionHandler.reset();
                await model.close();
            }
        });
    }, 30_000);

    it('updates model-scoped thinking choices through the existing ACP config owner', async () => {
        await withTempDir('happier-kimi-model-options-', async directory => {
            const model = await createKimiLoopbackModel(directory, { plain: true });
            const configPath = join(model.home, 'config.toml');
            const config = await readFile(configPath, 'utf8');
            const thinkingModel = config.slice(config.indexOf('[models.fixture]'))
                .replace('[models.fixture]', '[models.reasoning]').replace('name = "fixture"', 'name = "reasoning"');
            await writeFile(configPath, `${config}\n${thinkingModel}capabilities = ["thinking"]\nsupportEfforts = ["low", "high"]\n`);
            const backend = createKimiBackend({
                cwd: model.workspace,
                ...createKimiLoopbackEnvironment(model.home, executable!),
            });
            try {
                if (!(backend instanceof AcpBackend)) throw new Error('Expected shared ACP backend');
                const { sessionId } = await backend.startSession();
                const options = () => backend.getSessionConfigOptionsState() ?? [];
                expect(options().map((option) => option.id)).toEqual(['model']);
                await backend.setSessionConfigOption(sessionId, 'model', 'reasoning');
                expect(options()).toContainEqual(expect.objectContaining({
                    id: 'thinking', options: expect.arrayContaining([expect.objectContaining({ value: 'high' })]),
                }));
                await backend.setSessionConfigOption(sessionId, 'thinking', 'high');
                expect(options()).toContainEqual(expect.objectContaining({ id: 'thinking', currentValue: 'high' }));
                await backend.setSessionConfigOption(sessionId, 'model', 'fixture');
                expect(options().map((option) => option.id)).toEqual(['model']);
            } finally {
                await backend.dispose();
                await model.close();
            }
        });
    }, 30_000);
});
