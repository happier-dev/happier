import { mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, parse } from 'node:path';
import { expect, it } from 'vitest';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';

import { FOLDER_WATCH_SETUP_ACTION_ID, folderArrivalEventActions } from './folderArrivalEvents.js';

const setup = folderArrivalEventActions[FOLDER_WATCH_SETUP_ACTION_ID].run;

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
    } finally {
        await rm(directoryPath, { recursive: true, force: true });
    }
});
