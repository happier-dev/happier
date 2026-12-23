import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

import { readCurrentContributionRegistry } from '@/agent/catalog/snapshot';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { writeExecutableShimSync } from '@/testkit/fs/executableShim';
import { invokeCliPreflightMethod } from './agentPreflight';
import { resetAgentModelsProbeCacheForTests } from './agentModelsProbe';
import { preflightCatalogEntryFixture } from './preflightSessionControlsProbeAdapter.testkit';

let root: string;
let ownerHome: string;
let project: string;
let installed: string;
let runtime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>>;
const guestHomes = new Set<string>();

beforeAll(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'preflight-requester-home-')));
    ownerHome = join(root, 'owner');
    project = join(ownerHome, 'project');
    await mkdir(join(project, '.git'), { recursive: true });
    await mkdir(join(ownerHome, '.opencode', 'bin'), { recursive: true });
    installed = writeExecutableShimSync({ dir: join(ownerHome, '.opencode', 'bin'),
        fileName: process.platform === 'win32' ? 'opencode.cmd' : 'opencode',
        contents: process.platform === 'win32' ? '@echo off\r\n' : '#!/bin/sh\nexit 0\n' });
    await writeFile(join(ownerHome, 'opencode.json'), JSON.stringify({ model: 'owner/private' }));
    await writeFile(join(project, 'opencode.json'), JSON.stringify({ model: 'project/shared' }));
    runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
        runtimeOptions: { pluginIds: ['happier.agent.opencode'] } });
}, 120_000);
beforeEach(() => {
    vi.stubEnv('HOME', ownerHome);
    vi.stubEnv('USERPROFILE', ownerHome);
    vi.stubEnv('PATH', '');
    for (const key of ['HAPPIER_OPENCODE_PATH', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'OPENCODE_CONFIG']) vi.stubEnv(key, undefined);
    resetAgentModelsProbeCacheForTests();
    return () => { vi.unstubAllEnvs(); };
});
afterAll(async () => {
    await runtime?.dispose();
    await rm(root, { recursive: true, force: true });
});

/** Stands in for the OpenCode process: which files it reads follows from its environment, as in OpenCode 2.6. */
async function readNativeModels(cwd: string, env: NodeJS.ProcessEnv) {
    if (env.HOME !== ownerHome) guestHomes.add(env.HOME!);
    const files = [...(env.OPENCODE_CONFIG ? [env.OPENCODE_CONFIG] : []),
        ...(env.OPENCODE_CONFIG_PROJECT_DISABLE ? [] : [join(cwd, 'opencode.json'), join(ownerHome, 'opencode.json')])];
    return await Promise.all(files.map(async file => {
        const { model } = JSON.parse(await readFile(file, 'utf8')) as { model: string };
        return { id: model, name: model };
    }));
}

async function probe(actorAccountId: string | null) {
    const environments: NodeJS.ProcessEnv[] = [];
    const response = await invokeCliPreflightMethod('opencode', 'probeModels', { cwd: project }, {
        agentCatalogEntry: preflightCatalogEntryFixture('opencode', { probeModelsRaw: async params => {
            const env = await params.acquireEnvironment!();
            environments.push(env);
            return await readNativeModels(params.cwd, env);
        } }),
        agentRegistrySnapshot: readCurrentContributionRegistry(),
        accountContext: { credentials: null, accountSettings: null },
    }, actorAccountId === null ? {} : {
        machineAdmission: { actorAccountId, custodianAccountId: 'owner', role: 'use' },
    });
    if (!response.ok) throw new Error(JSON.stringify(response));
    const { availableModels } = response.result as { availableModels: readonly { id: string }[] };
    return { models: availableModels.map(model => model.id).filter(id => id !== 'default'), environments };
}

it('offers a guest exactly the models their own OpenCode will have', async () => {
    expect((await probe('owner')).models).toEqual(['project/shared', 'owner/private']);
    const guest = await probe('guest');
    expect(guest.models).toEqual(['project/shared']);
    // The program is still the one installed on this computer, though the guest has another home.
    expect(guest.environments[0]?.HAPPIER_OPENCODE_PATH).toBe(installed);
    // Neither person is shown the other's remembered list.
    expect(await probe('guest')).toEqual({ models: ['project/shared'], environments: [] });
    expect(await probe('owner')).toEqual({ models: ['project/shared', 'owner/private'], environments: [] });
    expect((await probe(null)).models).toEqual(['project/shared', 'owner/private']);
    expect(guestHomes.size).toBe(1);
    for (const home of guestHomes) await expect(stat(home)).rejects.toMatchObject({ code: 'ENOENT' });
}, 60_000);
