import { spawn } from 'node:child_process';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { resolveZellijSocketDir } from '@/integrations/zellij';
import { readTerminalHostAttachmentInfo } from '@/terminal/attachment/terminalAttachmentInfo';
import { resolveInheritedZellijRuntime } from '@/terminal/runtime/inheritedZellijRuntime';
import { buildTerminalMetadataFromRuntimeFlags } from '@/terminal/runtime/terminalMetadata';
import type { TerminalRuntimeFlags } from '@/terminal/runtime/terminalRuntimeFlags';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createBundledTerminalLauncher } from '@/testkit/process/terminalLauncher';

import { createDefaultPluginTerminalHostService } from './terminalHost';

// Only the installed Zellij program is a stand-in: a script with one pane that logs what it is asked.
const program = vi.hoisted(() => ({ path: '' }));
vi.mock('@/integrations/zellij/runtimeBinary', async original => ({
    ...await original<typeof import('@/integrations/zellij/runtimeBinary')>(),
    resolveZellijRuntimeBinary: async () => program.path,
}));

// The launcher is the real one, bundled from this source: a checkout may have no built packages for it.
const launcher = vi.hoisted(() => ({ path: '', dispose: async () => {} }));
vi.mock('@/terminal/host/borrowedTerminalProcess', async original => {
    const actual = await original<typeof import('@/terminal/host/borrowedTerminalProcess')>();
    return { ...actual, launchBorrowedTerminalProcess: (params: Parameters<typeof actual.launchBorrowedTerminalProcess>[0]) =>
        actual.launchBorrowedTerminalProcess({ ...params,
            spawnProcess: (command, args, options) => spawn(command, [launcher.path, ...args.slice(1)], options) }) };
});
beforeAll(async () => { Object.assign(launcher, await createBundledTerminalLauncher()); });
afterAll(async () => { await launcher.dispose(); });

const PANE = '17';

async function installZellij(directory: string) {
    const panes = join(directory, 'panes.json');
    program.path = join(directory, 'zellij');
    await writeFile(panes, JSON.stringify([{ id: Number(PANE), is_plugin: false, exited: false, terminal_command: null }]));
    await writeFile(program.path, `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2).join(' ');
if (args.includes('list-panes')) process.stdout.write(fs.readFileSync(${JSON.stringify(panes)}, 'utf8'));
else if (args.includes('close-pane')) fs.writeFileSync(${JSON.stringify(panes)}, '[]');
`);
    await chmod(program.path, 0o755);
    return async () => (JSON.parse(await readFile(panes, 'utf8')) as unknown[]).length;
}

describe.skipIf(process.platform === 'win32')('closing a Session in a Zellij pane', () => {
    it.each<Readonly<{ name: string; launch: TerminalRuntimeFlags | null; environment?: Record<string, string>; startedBy: 'terminal' | 'daemon'; version: 2 | 3; panesLeft: number }>>([
        { name: 'keeps the pane a person started it from', launch: null, startedBy: 'terminal', version: 3, panesLeft: 1 },
        { name: 'keeps that pane when the shell runs inside another Session', launch: null, startedBy: 'terminal',
            environment: { HAPPIER_TERMINAL_ATTACHMENT_ID: 'outer-session' }, version: 3, panesLeft: 1 },
        { name: 'closes the pane Happier made for it', startedBy: 'daemon', version: 2, panesLeft: 0,
            launch: { mode: 'zellij', requested: 'zellij', attachmentId: 'made-by-happier' } },
    ])('$name', async ({ launch, environment, startedBy, version, panesLeft }) => {
        await withTempDir('zj-', async (happyHomeDir) => {
            const countPanes = await installZellij(happyHomeDir);
            const serverDir = join(resolveZellijSocketDir(happyHomeDir), 'contract_version_1');
            await mkdir(serverDir, { recursive: true, mode: 0o700 });
            await writeFile(join(serverDir, 'work'), '');
            const terminalRuntime = resolveInheritedZellijRuntime({ terminalRuntime: launch,
                env: { ZELLIJ: '0', ZELLIJ_SESSION_NAME: 'work', ZELLIJ_PANE_ID: PANE, ...environment } });
            const sessionId = 'session-zellij-pane';
            const service = createDefaultPluginTerminalHostService({
                happyHomeDir, hasCapability: capability => capability === 'terminalHost', readSessionId: () => sessionId,
                currentTerminalMetadata: { terminal: buildTerminalMetadataFromRuntimeFlags(terminalRuntime), startedBy,
                    inheritedPane: terminalRuntime?.inheritedPane },
            });
            const handle = await service.createOrAttachHost({
                preference: 'zellij', sessionName: 'unused', workingDirectory: happyHomeDir, isolatedEnv: true,
                launch: { kind: 'agent-cli', agentId: 'claude', args: ['-e', 'setInterval(() => {}, 1000)'], env: { HAPPIER_CLAUDE_PATH: process.execPath } },
            });
            expect(handle).toMatchObject({ kind: 'zellij', sessionName: 'work', paneId: PANE });
            const attachment = await readTerminalHostAttachmentInfo({ happyHomeDir, sessionId });
            await service.dispose(handle, { kind: 'destroy_owned_host', reason: 'session_closed' });
            await expect(countPanes()).resolves.toBe(panesLeft);
            expect(attachment).toMatchObject({ version });
        });
    }, 60_000);
});
