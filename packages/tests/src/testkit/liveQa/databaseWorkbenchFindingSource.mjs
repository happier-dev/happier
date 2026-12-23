import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const pluginId = 'dbw-qa.capture-verification';
const sourceRef = { pluginId, localId: 'capture' };

export async function withContributedCapture(resources, { databaseTarget, before, after, useSource }) {
    const root = join(resources.testDir, 'capture-source');
    const phasePath = join(resources.testDir, 'capture-source-phase.txt');
    await mkdir(root, { mode: 0o700 });
    // Data changes between reads without replacing the watched author package.
    await writeFile(phasePath, 'before\n', { flag: 'wx', mode: 0o600 });
    const files = {
        'package.json': JSON.stringify({ name: pluginId, version: '0.0.0', private: true, type: 'module', main: './index.mjs',
            dependencies: { '@happier-dev/plugin-sdk': '0.0.0' } }),
        'index.mjs': await readFile(new URL('./databaseWorkbenchFindingSource.fixture.mjs', import.meta.url), 'utf8'),
        'fixture.json': JSON.stringify({ before, after, phasePath, projectKey: databaseTarget.projectKey,
            workspaceId: databaseTarget.workspace.workspaceId, serviceId: databaseTarget.source.serviceId }),
        'changes.json': '{}',
    };
    await Promise.all(Object.entries(files).map(([name, value]) => writeFile(join(root, name), value, { flag: 'wx', mode: 0o600 })));
    const selection = ['--server-id', resources.signed.serverId, '--machine-id', resources.signed.machineId];
    const cli = (verb, args) => resources.cli('finding-source-' + verb, ['plugins', verb, ...args, ...selection]);
    const installation = await resources.reviewed('plugins.install', cli('install', [root, '--dev']),
        input => input?.path === root && input?.dev === true);
    assert(installation?.outcome === 'applied' || installation?.change?.kind === 'committed',
        'CLI did not activate the disposable contributing plugin');
    try {
        await useSource({
            finding: { ...after, sourceRef },
            baseline: before,
            prepareCurrent: () => writeFile(phasePath, 'after\n', { mode: 0o600 }),
        });
    } finally {
        try {
            await resources.reviewed('plugins.uninstall', cli('uninstall', [pluginId, '--delete-data', '--yes']),
                input => input?.pluginId === pluginId);
        } catch {
            console.error('Cleanup incomplete for the disposable Finding source');
            process.exitCode = 1;
        }
    }
}
