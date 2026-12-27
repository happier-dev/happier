import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, parse } from 'node:path';
import { expect, it } from 'vitest';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { PluginEventAutomationSetupResultV1Schema } from '@happier-dev/plugin-sdk/events';
import { compilePluginJsonSchema } from '@happier-dev/plugin-sdk/manifest';

import { FOLDER_WATCH_SETUP_ACTION_ID, folderArrivalEventActions } from './folderArrivalEvents.js';

const setupAction = folderArrivalEventActions[FOLDER_WATCH_SETUP_ACTION_ID];
const setup = setupAction.run;

it('binds Folder Watch setup to a real directory on the selected Machine', async () => {
    const directoryPath = await mkdtemp(join(tmpdir(), 'happier-folder-setup-'));
    // The executing daemon supplies this context. Setup reads its Machine fact and native filesystem.
    const context = {
        chosenMachine: { machineId: 'actual-machine', installationId: 'installed' },
        signal: new AbortController().signal,
    } as PluginInvocationContext;
    const request = { v: 1, machineId: 'actual-machine', directoryPath };
    try {
        await expect(setup({ ...request, machineId: 'other-machine' }, context)).rejects.toMatchObject({
            code: 'folder_machine_mismatch',
        });
        const filePath = join(directoryPath, 'inbox.txt');
        await writeFile(filePath, 'file, not a directory');
        await expect(setup({ ...request, directoryPath: filePath }, context)).rejects.toMatchObject({
            code: 'invalid_folder_path',
        });
        const rootLink = join(directoryPath, 'root-link');
        await symlink(parse(directoryPath).root, rootLink, 'junction');
        await expect(setup({ ...request, directoryPath: rootLink }, context)).rejects.toMatchObject({
            code: 'blocked_system_path',
        });
        const canonicalPath = await realpath(directoryPath);
        await expect(setup(request, context)).resolves.toMatchObject({
            sourceConfig: { machineId: 'actual-machine', directoryPath: canonicalPath },
            displayLabel: canonicalPath,
        });

        const nestedPath = join(directoryPath, 'cafe\u0301', ...Array(4).fill('🧪'.repeat(60)));
        await mkdir(nestedPath, { recursive: true });
        const canonicalNestedPath = await realpath(nestedPath);
        expect(Array.from(canonicalNestedPath).length).toBeGreaterThan(256);
        const result = await setup({ ...request, directoryPath: nestedPath }, context);
        expect(compilePluginJsonSchema(setupAction.resultSchema)(result)).toBe(true);
        const parsed = PluginEventAutomationSetupResultV1Schema.parse(JSON.parse(JSON.stringify(result)));
        expect(parsed.sourceConfig).toEqual({ v: 1, machineId: request.machineId, directoryPath: canonicalNestedPath });
        expect(parsed.displayLabel).toBe(`…${Array.from(canonicalNestedPath.normalize('NFC')).slice(-255).join('')}`);
    } finally {
        await rm(directoryPath, { recursive: true, force: true });
    }
});
