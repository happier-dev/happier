import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { expect, it, vi } from 'vitest';
import { AgentModelsProbeObservationSchema } from '@happier-dev/protocol/capabilities';

import { writeExecutableShim } from '@/testkit/fs/executableShim';

it('returns the native Claude picker model list without starting Claude for Speed', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-claude-model-cost-'));
    const starts = join(home, 'starts');
    const script = join(home, 'claude.cjs');
    const standInDelayMs = 1_500;
    await writeFile(starts, '');
    await writeFile(script, `
        const { appendFileSync } = require('node:fs');
        const { createInterface } = require('node:readline');
        appendFileSync(${JSON.stringify(starts)}, '1');
        createInterface({ input: process.stdin }).on('line', line => {
            const request = JSON.parse(line);
            if (request.type !== 'control_request' || request.request.subtype !== 'initialize') process.exit(2);
            setTimeout(() => {
                process.stdout.write(JSON.stringify({ type: 'control_response', response: {
                    request_id: request.request_id, subtype: 'success', response: {
                        models: [{ value: 'claude-fable-5-2', supportsFastMode: true }],
                    },
                } }) + '\\n');
            }, ${standInDelayMs});
        });
    `);
    const shellQuote = (value: string) => "'" + value.replace(/'/g, "'\\''") + "'";
    const executable = await writeExecutableShim({
        dir: home,
        fileName: process.platform === 'win32' ? 'claude-fixture.cmd' : 'claude-fixture',
        contents: process.platform === 'win32'
            ? `@echo off\r\n"${process.execPath}" "${script}"\r\n`
            : `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(script)}\n`,
    });
    vi.stubEnv('HAPPIER_HOME_DIR', home);
    vi.stubEnv('HAPPIER_CLAUDE_PATH', executable);
    vi.stubEnv('CLAUDE_CONFIG_DIR', home);
    vi.stubEnv('ANTHROPIC_BASE_URL', undefined);
    vi.stubEnv('ANTHROPIC_API_KEY', undefined);
    vi.stubEnv('ANTHROPIC_AUTH_TOKEN', undefined);
    vi.stubEnv('ANTHROPIC_OAUTH_TOKEN', undefined);
    vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', undefined);
    vi.resetModules();

    try {
        const { pluginReloadController } = await import('@/plugins/runtime/reload/singleton');
        const { createAdmittedPluginRuntimeFixture } = await import('@/plugins/testkit/admittedRuntime');
        const { createCliCapabilitiesService } = await import('@/rpc/handlers/capabilities');
        const runtime = await createAdmittedPluginRuntimeFixture({
            happyHomeDir: home, controller: pluginReloadController,
            runtimeOptions: { pluginIds: ['happier.agent.claude'] },
        });
        try {
            const service = await createCliCapabilitiesService();
            const startedAt = performance.now();
            const picker = await service.invoke({
                id: 'cli.claude', method: 'probeModels', params: { cwd: home },
            });
            const elapsedMs = Math.round(performance.now() - startedAt);
            const claudeStarts = (await readFile(starts, 'utf8')).length;
            console.info(`[claude-picker-cost] starts=${claudeStarts} modelListMs=${elapsedMs} standInDelayMs=${standInDelayMs}`);
            expect(picker, JSON.stringify(picker)).toMatchObject({ ok: true });
            if (!picker.ok) return;
            const observationResult = AgentModelsProbeObservationSchema.parse(picker.result);
            expect(observationResult).toMatchObject({ source: 'static', refreshError: false });
            expect(observationResult.availableModels.map(model => model.id)).toEqual(expect.arrayContaining([
                'default', 'claude-fable-5-2',
            ]));
            expect(claudeStarts).toBe(0);
            expect(observationResult.availableModels.flatMap(model => model.modelOptions ?? []).map(option => option.id))
                .not.toContain('service_tier');
        } finally {
            await runtime.dispose();
            await pluginReloadController.shutdown();
        }
    } finally {
        vi.unstubAllEnvs();
        vi.resetModules();
        await rm(home, { recursive: true, force: true });
    }
});
