import { describe, expect, it } from 'vitest';

import { getAgentCliRuntimeSpec } from '@happier-dev/agents';

import { runRuntimeInstallModeDispatch } from './runtimeInstallModeDispatch.js';
import type { AgentCliInstallPlan } from '../install.js';
import type { RuntimeInstallLifecycleContext } from './runtimeInstallLifecycleContext.js';

const runtimeSpec = getAgentCliRuntimeSpec('codex')!;
const missingCommand = 'definitely-not-a-command-for-cli-common-tests';

const plan: AgentCliInstallPlan = {
    agentId: runtimeSpec.id,
    title: runtimeSpec.title,
    binaries: [runtimeSpec.binaryName],
    platform: 'linux',
    docsUrl: runtimeSpec.docsUrl ?? null,
    commands: [
        {
            cmd: missingCommand,
            args: [],
            requiresAdmin: false,
            note: null,
        },
    ],
    requiresAdmin: false,
    installMode: 'vendor_recipe',
    managedInstall: null,
};

const lifecycleContext: RuntimeInstallLifecycleContext = {
    logPath: '/tmp/runtime-install-dispatch.log',
    vendorScratchDir: null,
    appendCommandLog: () => {},
    appendLogLine: () => {},
    onProgress: () => {},
};

describe('runRuntimeInstallModeDispatch', () => {
    it('returns the vendor recipe failure result for a missing command', async () => {
        const { plan: returnedPlan, logPath, ...failure } = await runRuntimeInstallModeDispatch({
            runtimeSpec,
            plan,
            env: { PATH: '' },
            lifecycleContext,
            acceptResolvedAfterFailure: true,
            deps: {},
        });
        expect(returnedPlan).toEqual(plan);
        expect(logPath).toBe(lifecycleContext.logPath);
        expect(failure).toEqual({
            ok: false,
            errorCode: 'command-not-found',
            errorMessage: expect.stringMatching(/\S/),
        });
        expect(JSON.stringify(failure)).not.toContain(missingCommand);
    });
});
