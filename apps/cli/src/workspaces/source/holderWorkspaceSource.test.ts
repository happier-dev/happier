import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { AsyncLocalStorage } from 'node:async_hooks';
import { chmod, mkdir, mkdtemp, open, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join, win32 } from 'node:path';
import { Duplex } from 'node:stream';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { resolveSessionHolderExecutablePath } from '@happier-dev/iroh-native/node';
import type { HostReviewedChildPortV1 } from '@happier-dev/protocol/actions/executor/types';
import { OpenProjectInputV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { deriveSessionCreationTagV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';

import { resolveProcessCustodySupportExecutable } from '@/subprocess/supervision/processCustody';
import { attachSessionHolderWorkspaceClient, openSessionHolderWorkspaceChannel, openSessionHolderWorkspaceClient, spawnSessionHolderChild, type SessionHolderChild, type SessionHolderTarget } from '@/subprocess/supervision/sessionHolder';

import { createHolderWorkspaceSource } from './holderWorkspaceSource';
import { CONFINED_WORKER_MAX_BODY_BYTES } from './confinedWorkerClient';
import { runWithWorkspaceSource, workspaceTargetUnavailable, type WorkspaceSourcePlacement } from './workspaceSource';
import { createScmBackendRegistry } from '@/scm/registry';
import { createRegisteredScmBackendAdapter } from '@/scm/pluginBackends/registeredScmBackendAdapter';
import { startScmWorkspaceWatch } from '@/scm/watch/startScmWorkspaceWatch';
import { createGitScmBackendRuntimeRegistration } from '../../../../../packages/plugins/scm-git/src/backend';
import { createWorkspaceSyncSeedExport } from '@/workspaces/sync/workspaceSyncSeedTransfer';
import { readTransferPayloadChunk } from '@/machines/transfer/transferPayloadSource';
import { runWithScmAccountScope } from '@/scm/accountScope';
import { applyManagedWorkspaceReturn, prepareManagedWorkspaceReturnFromStage } from '@/workspaces/sync/managedWorkspaceReturn';
import { scanWorkspaceManifest } from '@/scm/workspace/workspaceExportPackaging/scanWorkspaceManifest';
import { prepareEnrolledWorkspaceReturn, prepareEnrolledWorkspaceReturnChildren } from '@/workspaces/sync/enrolledWorkspaceReturn';
import { runManagedWorkspaceReturnTarget } from '@/workspaces/sync/managedWorkspaceReturnTarget';
import { installWorkspaceTree } from './copyWorkspaceTree';
import { localWorkspaceSource } from './localWorkspaceSource';
import { createWorkspaceEntryExportSource } from '@/machines/transfer/prepareWorkspaceFileExport';
import { stageWorkspaceSyncEntryExport } from '@/workspaces/sync/workspaceSyncEntryTransfer';

/**
 * The target workspace source runs every operation through the Session's
 * holder: real holder and custody helper executables, a real Git repository at
 * the holder's root, and a provider channel that is a real `holder attach`
 * process. The target is this host's shell (the Lima container run covers a
 * target whose disk differs from this Machine's).
 */

const holderExecutable = resolveSessionHolderExecutablePath();
const helperExecutable = process.env.HAPPIER_TEST_WORKSPACE_HELPER ?? resolveProcessCustodySupportExecutable('linux');

function collect(child: { stdout: NodeJS.ReadableStream; once(event: 'close', listener: (code: number | null) => void): unknown }) {
    return new Promise<{ code: number | null; stdout: string }>((resolve) => {
        let stdout = '';
        child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8'); });
        child.once('close', code => resolve({ code, stdout }));
    });
}

describe.skipIf(process.platform !== 'linux' || !holderExecutable || !helperExecutable)('holder-backed target workspace source', () => {
    let directory: string;
    let root: string;
    let holder: SessionHolderChild;
    let agent: SessionHolderChild;
    let target: SessionHolderTarget;
    const disposers: Array<() => void> = [];
    beforeAll(async () => {
        directory = await mkdtemp(join(tmpdir(), 'hws-'));
        root = join(directory, 'ws');
        execFileSync('sh', ['-c', `mkdir -p "${root}" && cd "${root}" && git init -q && git config user.email t@t && git config user.name t && printf 'needle in a haystack\\n' > a.txt && git add a.txt && git commit -qm init && printf 'changed needle\\n' > a.txt`]);
        await symlink('/etc/hostname', join(root, 'escape'));
        await writeFile(join(directory, 'outside.txt'), 'outside');
        const targetBin = join(directory, 'bin');
        await mkdir(targetBin);
        // The target tool boundary implements the flags used by this fixture.
        await writeFile(join(targetBin, 'rg'), '#!/bin/sh\n[ "$1" = --no-heading ] || exit 2\nshift\nexec grep -RH "$@"\n', { mode: 0o755 });
        target = {
            id: 'local-test-target', holderPath: holderExecutable!, socketDirectory: directory,
            exec: command => new Promise((resolve, reject) => {
                const child = spawn('sh', ['-c', command], { stdio: ['ignore', 'pipe', 'pipe'],
                    env: { ...process.env, PATH: [targetBin, process.env.PATH].join(delimiter), HAPPIER_TEST_SCM_LOCATION: 'target' } });
                let stdout = '';
                child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8'); });
                child.once('error', reject);
                child.once('close', status => resolve({ status: status ?? 1, stdout, stderr: '' }));
            }),
            openChannel: argv => {
                const child = spawn(argv[0]!, argv.slice(1), { stdio: ['pipe', 'pipe', 'ignore'] });
                const channel = Duplex.from({ readable: child.stdout!, writable: child.stdin! });
                child.once('close', () => channel.destroy());
                return channel;
            },
        };
        agent = spawnSessionHolderChild({ executablePath: holderExecutable!, socketPath: join(directory, 'h.sock'),
            command: 'sleep', args: ['600'], cwd: root, target });
        await new Promise<void>((resolve, reject) => { agent.once('spawn', () => resolve()); agent.once('error', reject); });
        // Workspace operations use their own client beside the Agent-control client.
        holder = await attachSessionHolderWorkspaceClient(join(directory, 'h.sock'), target);
    });
    afterAll(async () => {
        for (const dispose of disposers) dispose();
        holder?.detach();
        await agent?.terminateGroup({ graceMs: 100 });
        await rm(directory, { recursive: true, force: true });
    });

    it('runs Git and search in the target, reads through the confined helper, refuses escapes and unsupported operations', async () => {
        const source = createHolderWorkspaceSource({ id: 'target:test', rootPath: root, holder, helperPath: helperExecutable! });
        expect(source.kind).toBe('target');

        const git = await source.resolveExecutable('git', {});
        expect(git).toMatch(/\/git$/u);
        const status = await collect(source.spawn({ command: git!, args: ['status', '--porcelain=v2'], cwd: root }));
        expect(status.code).toBe(0);
        expect(status.stdout).toMatch(/^1 \.M .* a\.txt$/mu);

        const search = await source.toolLaunch({ tool: 'ripgrep', args: ['--no-heading', '-F', 'needle'], paths: ['.'] });
        const found = await collect(source.spawn({ command: search.command, args: search.args, cwd: root }));
        expect(found.code).toBe(0);
        expect(found.stdout).toContain('a.txt:changed needle');

        await expect(source.readFile(join(root, 'a.txt'))).resolves.toEqual(Buffer.from('changed needle\n'));
        await expect(source.readFile(join(directory, 'outside.txt'))).rejects.toMatchObject({ code: 'workspace_root_unsafe' });
        // A link leaving the root is refused by the helper's handle chain, not followed.
        await expect(source.readFile(join(root, 'escape'))).rejects.toBeTruthy();
        expect(() => source.spawn({ command: 'true', args: [], cwd: directory })).toThrow(expect.objectContaining({ code: 'workspace_root_unsafe' }));

        await expect(source.resolveExecutable('definitely-not-a-command-happier', {})).resolves.toBeNull();
    }, 60_000);

    it('runs Code in the accepted holder folder rather than the controller folder', async () => {
        const { runWorkflowCodeStep } = await import('@/codeMode/runWorkflowCodeStep');
        const controllerFolder = '/controller/workspaces/sandbox-check';
        const workspaceSource = createHolderWorkspaceSource({
            id: 'target:sandbox-check', rootPath: controllerFolder, guestRootPath: root, holder, helperPath: helperExecutable!,
        });
        const result = await runWorkflowCodeStep({
            code: 'return { cwd: process.cwd() };',
            placement: 'sandbox',
            cwd: controllerFolder,
            workspaceSource,
            runtimeExecutable: process.execPath,
            connection: { execute: vi.fn(), close: vi.fn() },
            timeoutMs: 10_000,
        });
        expect(result).toMatchObject({ ok: true, output: { cwd: root } });
    });

    it.each(['installed-runtime', 'path-runtime', 'no-runtime'] as const)('resolves a JavaScript runtime in the holder target (%s)', async mode => {
        const { runWorkflowCodeStep } = await import('@/codeMode/runWorkflowCodeStep');
        const targetBin = await mkdtemp(join(directory, 'code-path-'));
        const runtime = join(targetBin, 'runtime');
        await symlink(process.execPath, runtime);
        const installedToolPath = (command: string) => execFileSync('sh', ['-c', `command -v ${command}`], { encoding: 'utf8' }).trim();
        await symlink(installedToolPath('nohup'), join(targetBin, 'nohup'));
        const socketPath = join(directory, `${mode}.sock`);
        const tools = join(targetBin, 'private tools');
        if (mode === 'installed-runtime') {
            const current = join(tools, 'js-runtime', 'current');
            await mkdir(join(current, 'bin'), { recursive: true });
            await mkdir(join(current, 'runtime', 'bin'), { recursive: true });
            await writeFile(join(current, 'bin', 'happier-js-runtime'),
                '#!/bin/sh\nexec "\${0%/*}/../runtime/bin/node" "$@"\n', { mode: 0o755 });
            await symlink(runtime, join(current, 'runtime', 'bin', 'node'));
        }
        if (mode === 'path-runtime') await symlink(runtime, join(targetBin, 'node'));
        const runtimeTarget: SessionHolderTarget = {
            ...target,
            prepareLaunch: launch => ({
                ...launch,
                env: {
                    PATH: targetBin, HOME: targetBin, HAPPIER_MANAGED_TOOLS_ROOT: tools,
                },
            }),
        };
        const targetAgent = spawnSessionHolderChild({ executablePath: holderExecutable!, socketPath,
            command: installedToolPath('sleep'), args: ['600'], cwd: root, target: runtimeTarget });
        let runtimeHolder: SessionHolderChild | undefined;
        try {
            await new Promise<void>((resolve, reject) => {
                targetAgent.once('spawn', () => resolve());
                targetAgent.once('error', reject);
            });
            runtimeHolder = await attachSessionHolderWorkspaceClient(socketPath, runtimeTarget);
            const workspaceSource = createHolderWorkspaceSource({
                id: `target:${mode}`, rootPath: root, holder: runtimeHolder, helperPath: helperExecutable!,
            });
            await expect(workspaceSource.resolveExecutable('node', {})).resolves.toBe(mode === 'path-runtime' ? join(targetBin, 'node') : null);
            const result = await runWorkflowCodeStep({
                code: 'return { cwd: process.cwd() };', placement: 'sandbox', cwd: root,
                workspaceSource, connection: { execute: vi.fn(), close: vi.fn() }, timeoutMs: 10_000,
            });
            expect(result).toMatchObject(mode !== 'no-runtime'
                ? { ok: true, output: { cwd: root } }
                : { ok: false, errorCode: 'javascript_runtime_unavailable', error: expect.stringContaining('No JavaScript runtime') });
        } finally {
            runtimeHolder?.detach();
            await targetAgent.terminateGroup({ graceMs: 100 });
        }
    }, 60_000);

    it('preserves the Code worker exit code when a descendant holds its output open in the target', async () => {
        const { runWorkflowCodeStep } = await import('@/codeMode/runWorkflowCodeStep');
        const workspaceSource = createHolderWorkspaceSource({
            id: 'target:code-worker',
            rootPath: root,
            holder,
            helperPath: helperExecutable!,
        });
        const result = await runWorkflowCodeStep({
            code: `
                const { spawn } = await import('node:child_process');
                spawn(process.execPath, ['-e', 'setTimeout(() => {}, 4000)'], { stdio: ['ignore', 'inherit', 'inherit'] });
                process.exit(7);
            `,
            placement: 'sandbox',
            cwd: root,
            workspaceSource,
            runtimeExecutable: process.execPath,
            connection: { execute: vi.fn(), close: vi.fn() },
            timeoutMs: 1_000,
        });
        expect(result).toMatchObject({ ok: false, errorCode: 'code_step_process_exited', exitCode: 7 });
    }, 60_000);

    it.each([
        { sessionPath: '/host/sessions/ws', joinPath: join },
        { sessionPath: 'C:\\work', joinPath: win32.join },
    ])('addresses a guest workspace by the Session path $sessionPath', async ({ sessionPath, joinPath }) => {
        // The Session's path on this Machine (what the app addresses) vs the same workspace inside the target.
        const source = createHolderWorkspaceSource({ id: 'target:mapped', rootPath: sessionPath, guestRootPath: root, holder, helperPath: helperExecutable! });
        const addressedFile = joinPath(sessionPath, 'a.txt');
        await expect(source.readFile(addressedFile)).resolves.toEqual(Buffer.from('changed needle\n'));
        expect((await source.readdir(sessionPath)).map(entry => entry.name)).toContain('a.txt');
        await expect(source.realpath(addressedFile)).resolves.toBe(addressedFile);
        await expect(source.readFile(`${root}/a.txt`)).rejects.toMatchObject({ code: 'workspace_root_unsafe' });
    }, 60_000);

    it('prepares review against the original guest instead of the controller at the same path', async () => {
        const dir = await mkdtemp(join(directory, 'return-'));
        const original = join(dir, 'project');
        const staged = join(dir, 'stage');
        const guest = join(root, 'reviewed-project');
        const file = 'return-sentinel.txt';
        try {
            await Promise.all([mkdir(original), mkdir(staged), mkdir(guest)]);
            await Promise.all([
                writeFile(join(guest, file), 'guest original\n'),
                writeFile(join(original, file), 'controller original\n'),
                writeFile(join(staged, file), 'session edit\n'),
            ]);
            const source = createHolderWorkspaceSource({
                id: 'target:return-review', rootPath: original, guestRootPath: guest, holder, helperPath: helperExecutable!,
            });
            expect(await source.readFile(join(original, file))).toEqual(Buffer.from('guest original\n'));
            const accountId = 'return-review-account';
            const sessionId = 'managed-return-review';
            const controller = { machineId: 'return-controller', installationId: 'return-installation' };
            const sourceWorkspace = { v: 2, kind: 'managed', serverId: 'home', workspaceId: 'original',
                managedId: 'guest', rootPath: original, controller } as const;
            const targetWorkspace = { serverId: 'home', machineId: controller.machineId, workspaceId: 'copy', rootPath: staged };
            const prepared = await prepareEnrolledWorkspaceReturnChildren({
                sessionId, machineId: controller.machineId, activeServerDir: dir, actionRequestId: 'return-request',
                readRequesterWorkspaceScope: async () => ({ kind: 'available', homeDir: dir, workspaceRoot: null }),
                metadata: { sessionCreationCorrespondenceV1: {
                    v: 1, sessionCreationTag: deriveSessionCreationTagV1({ callerCreationNamespace: 'test', creationKey: 'return' }),
                    recipe: {
                        execution: { machineId: controller.machineId, directory: { kind: 'path', path: staged } },
                        organization: { folderId: null, tagIds: [] },
                        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
                        modelSelection: null, profileId: null, requestedPermissionMode: null, agentModeId: null,
                        configuration: null, connectedServices: null, capabilitySelection: null, transcriptStorage: null,
                        terminal: null, agentSessionStartupInstructionsMarkerV1: null, checkout: null,
                        projectFilesOrigin: { sourceWorkspace, targetWorkspace },
                    },
                } },
            });
            if (!prepared) throw new Error('Expected the managed Project origin to be admitted');
            const reviewInput = {
                sessionId, activeServerDir: dir, prepared, registry: createScmBackendRegistry([]),
                resolveWorkspaceTarget: ({ workspace, requesterAccountId }: WorkspaceSourcePlacement) =>
                    workspace?.workspaceId === sourceWorkspace.workspaceId && requesterAccountId === accountId ? source : null,
                // The reviewed child transport is the only substituted boundary. The guest source is the real holder.
                invokeReviewedChild: async (child: Parameters<HostReviewedChildPortV1['invoke']>[0]) => {
                    const open = OpenProjectInputV1Schema.parse(child.input);
                    if (open.materialization.kind === 'attach') {
                        expect(open.source).toMatchObject({ kind: 'workspace', checkout: sourceWorkspace });
                        return { ok: true as const, result: { kind: 'opened', directory: original, workspace: sourceWorkspace, setup: 'notRequired' } };
                    }
                    expect(open.source).toMatchObject({ kind: 'workspace', checkout: targetWorkspace });
                    return { ok: true as const, result: { kind: 'opened', directory: staged, workspace: targetWorkspace, setup: 'notRequired' } };
                },
            };
            const withoutCustody = await runWithScmAccountScope('other-account', () => prepareEnrolledWorkspaceReturn(reviewInput));
            expect(withoutCustody).toMatchObject({ ok: false, errorCode: 'workspace_target_unavailable' });
            const review = await runWithScmAccountScope(accountId, () => prepareEnrolledWorkspaceReturn(reviewInput));
            if ('ok' in review) throw new Error(`Review failed: ${review.errorCode} ${JSON.stringify(review.failureCause)}`);
            expect(review.paths.flatMap(path => path.files)).toContainEqual(expect.objectContaining({
                path: file,
                evidence: { state: 'available', unifiedDiff: expect.stringContaining('-guest original\n') },
            }));
        } finally {
            await rm(guest, { recursive: true, force: true });
            await rm(dir, { recursive: true, force: true });
        }
    });

    it('applies a retained review through a holder with no shell on PATH, even with the same preimage on the controller', async () => {
        const dir = await mkdtemp(join(directory, 'return-apply-'));
        const original = join(dir, 'project');
        const staged = join(dir, 'stage');
        const guest = join(root, 'applied-project');
        const file = 'return-apply-sentinel.txt';
        await Promise.all([mkdir(original), mkdir(staged), mkdir(guest)]);
        const workspaceHolder = spawn(holderExecutable!, ['workspace', '--root', guest], {
            stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, HOME: dir, PATH: '' },
        });
        const holderFinished = new Promise<void>(resolve => workspaceHolder.once('close', () => resolve()));
        const channel = Duplex.from({ readable: workspaceHolder.stdout, writable: workspaceHolder.stdin });
        try {
            const before = 'same original bytes\n';
            const after = 'reviewed guest change\n';
            await Promise.all([
                writeFile(join(guest, file), before),
                writeFile(join(original, file), before),
                writeFile(join(staged, file), after),
            ]);
            const registry = createScmBackendRegistry([]);
            const baseline = await scanWorkspaceManifest({ workspaceRoot: original, scmRegistry: registry });
            const source = createHolderWorkspaceSource({
                id: 'target:return-apply', rootPath: original, guestRootPath: guest,
                holder: openSessionHolderWorkspaceChannel(channel), helperPath: helperExecutable!,
            });
            const sessionId = 'managed-return-apply';
            const accountId = 'return-review-account';
            const workspace = { v: 2, kind: 'managed', serverId: 'home', workspaceId: 'original',
                managedId: 'guest', rootPath: original, controller: { machineId: 'controller', installationId: 'install' } } as const;
            const preview = await runWithScmAccountScope(accountId, () => prepareManagedWorkspaceReturnFromStage({
                sessionId, hostRoot: original, stageRoot: staged, activeServerDir: dir, baseline, registry,
                original: { workspace, source },
            }));
            // A fresh RPC has no inherited source. Missing native custody must fail closed.
            const applyInput = { sessionId, returnId: preview.returnId, paths: [file], activeServerDir: dir };
            await expect(runWithScmAccountScope(accountId, () => applyManagedWorkspaceReturn(applyInput)))
                .rejects.toMatchObject({ code: 'workspace_target_unavailable' });
            await expect(readFile(join(original, file), 'utf8')).resolves.toBe(before);
            await expect(source.readFile(join(original, file))).resolves.toEqual(Buffer.from(before));

            let authorityCurrent = true;
            const withManagedTarget: NonNullable<Parameters<typeof applyManagedWorkspaceReturn>[0]['withManagedTarget']> =
                async (selected, apply) => {
                    expect(selected).toEqual(workspace);
                    await runManagedWorkspaceReturnTarget({ source, rootPath: selected.rootPath,
                        signal: new AbortController().signal, assertCurrentAuthority: async () => {
                            if (!authorityCurrent) throw workspaceTargetUnavailable();
                        }, apply });
                };
            const apply = () => runWithScmAccountScope(accountId, () => applyManagedWorkspaceReturn({ ...applyInput, withManagedTarget }));
            authorityCurrent = false;
            await expect(apply()).rejects.toMatchObject({ code: 'workspace_target_unavailable' });
            await expect(readFile(join(guest, file), 'utf8')).resolves.toBe(before);
            authorityCurrent = true;
            await writeFile(join(guest, file), 'later guest edit\n');
            await expect(apply()).rejects.toMatchObject({ code: 'conflict_changed', details: { appliedPaths: [], path: file } });
            await expect(readFile(join(guest, file), 'utf8')).resolves.toBe('later guest edit\n');
            await writeFile(join(guest, file), before);
            const disconnectedChannel = target.openChannel([holderExecutable!, 'workspace', '--root', guest]);
            const disconnectedHolder = openSessionHolderWorkspaceChannel(disconnectedChannel);
            const disconnectedSource = createHolderWorkspaceSource({
                id: 'target:return-disconnected', rootPath: original, guestRootPath: guest,
                holder: disconnectedHolder, helperPath: helperExecutable!,
            });
            try {
                await expect(runWithScmAccountScope(accountId, () => applyManagedWorkspaceReturn({
                    ...applyInput,
                    withManagedTarget: async (selected, apply) => await runManagedWorkspaceReturnTarget({
                        source: disconnectedSource, rootPath: selected.rootPath, signal: new AbortController().signal,
                        assertCurrentAuthority: async () => {
                            const disconnected = new Promise<void>(resolve => disconnectedHolder.once('holderDisconnected', resolve));
                            disconnectedChannel.destroy();
                            await disconnected;
                        },
                        apply,
                    }),
                }))).rejects.toMatchObject({ code: 'agent_cli_target_unavailable', details: { appliedPaths: [], path: file } });
                await expect(readFile(join(guest, file), 'utf8')).resolves.toBe(before);
                await expect(readFile(join(original, file), 'utf8')).resolves.toBe(before);
            } finally {
                disconnectedChannel.destroy();
            }
            await expect(apply()).resolves.toEqual({ appliedPaths: [file], conflicts: [] });
            await expect(readFile(join(original, file), 'utf8')).resolves.toBe(before);
            await expect(source.readFile(join(original, file))).resolves.toEqual(Buffer.from(after));
        } finally {
            workspaceHolder.stdin.end();
            await holderFinished;
            await rm(guest, { recursive: true, force: true });
            await rm(dir, { recursive: true, force: true });
        }
    });

    it('reads transfer ranges past the worker frame bound without truncating their bytes', async () => {
        const source = createHolderWorkspaceSource({ id: 'target:transfer', rootPath: root, holder, helperPath: helperExecutable! });
        const filePath = join(root, 'large-transfer.bin');
        const end = CONFINED_WORKER_MAX_BODY_BYTES + 1;
        const fixture = await open(filePath, 'w');
        try {
            await fixture.write(Buffer.from([0x81, 0x82]), 0, 2, 0);
            await fixture.write(Buffer.from([0xfe]), 0, 1, end);
        } finally { await fixture.close(); }
        const file = await source.open(filePath, { noFollow: true });
        try {
            const chunk = Buffer.alloc(3);
            expect((await file.read(chunk, 1, 2, 0)).bytesRead).toBe(2);
            expect(chunk).toEqual(Buffer.from([0, 0x81, 0x82]));
            expect((await file.read(chunk, 0, 3, end)).bytesRead).toBe(1);
            expect(chunk[0]).toBe(0xfe);
            expect((await file.read(chunk, 0, 3, end + 1)).bytesRead).toBe(0);
        } finally { await file.close(); }
        await expect(source.readFile(filePath)).rejects.toMatchObject({ code: 'too_large' });
    });

    it('serves handoff seed blobs from the target instead of opening the same path on the host', async () => {
        const addressedRoot = '/host-only-project-address';
        const seedRoot = join(root, 'seed-files');
        await mkdir(seedRoot);
        const source = createHolderWorkspaceSource({ id: 'target:seed', rootPath: addressedRoot,
            guestRootPath: seedRoot, holder, helperPath: helperExecutable! });
        await writeFile(join(seedRoot, 'seed-export.bin'), Buffer.from([0, 255, 2]));
        const seed = await runWithWorkspaceSource(source, () => createWorkspaceSyncSeedExport({
            operationId: 'managed-reverse', activeServerDir: directory, sourcePath: addressedRoot,
            workspaceTransfer: { includeIgnoredMode: 'exclude', ignoredIncludeGlobs: [] }, registry: createScmBackendRegistry([]),
        }));
        const envelope = JSON.parse(seed.payloadSource.payload.toString('utf8')) as {
            workspaceExportArtifacts: { manifest: { entries: Array<{ relativePath: string; digest?: string }> } };
            blobTransferIds: Record<string, string>;
        };
        const entry = envelope.workspaceExportArtifacts.manifest.entries.find(entry => entry.relativePath === 'seed-export.bin')!;
        const blob = await seed.onDemandScope.resolvePayloadSourceOnOpen({ transferId: envelope.blobTransferIds[entry.digest!]!, requestBody: {} });
        expect(await readTransferPayloadChunk({ source: blob, offset: 0, length: 3 })).toEqual(Buffer.from([0, 255, 2]));
    });

    it('forwards only allowlisted workspace-command environment into the target, never other host entries', async () => {
        const addressedRoot = join(directory, 'controller');
        const source = createHolderWorkspaceSource({ id: 'target:test', rootPath: addressedRoot, guestRootPath: root, holder, helperPath: helperExecutable! });
        const printed = await collect(source.spawn({ command: 'sh', args: ['-c', 'printf "%s|%s|%s|%s" "$HAPPIER_TEST_HOST_TOKEN" "$GIT_AUTHOR_NAME" "$LC_ALL" "$GIT_INDEX_FILE"'], cwd: addressedRoot,
            env: { HAPPIER_TEST_HOST_TOKEN: 'host-only', GIT_AUTHOR_NAME: 'Ann', LC_ALL: 'C', GIT_INDEX_FILE: join(addressedRoot, '.git/private') } }));
        expect(printed.stdout).toBe(`|Ann|C|${join(root, '.git/private')}`);
        const gitPolicy = await collect(source.spawn({ command: 'sh', cwd: addressedRoot,
            args: ['-c', 'printf "%s|%s|%s|%s|%s" "$GIT_ALLOW_PROTOCOL" "$GIT_CONFIG_GLOBAL" "$GIT_CONFIG_NOSYSTEM" "$GIT_CONFIG_PARAMETERS" "$no_proxy"'],
            env: { GIT_ALLOW_PROTOCOL: 'file', GIT_CONFIG_GLOBAL: '', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_PARAMETERS: '', no_proxy: '*' } }));
        expect(gitPolicy.stdout).toBe('file||1||*');
        const prompts = await collect(source.spawn({ command: 'sh', cwd: addressedRoot,
            args: ['-c', 'printf "%s|%s" "${GIT_ASKPASS-unset}" "${SSH_ASKPASS-unset}"'],
            env: { GIT_ASKPASS: '', SSH_ASKPASS: '' } }));
        expect(prompts.stdout).toBe('|');
        expect(() => source.spawn({ command: 'git', args: ['write-tree'], cwd: addressedRoot,
            env: { GIT_INDEX_FILE: join(directory, 'outside') } })).toThrow(expect.objectContaining({ code: 'workspace_root_unsafe' }));
    }, 60_000);

    describe.each(['framed', 'one-shot'] as const)('%s workspace helper', (transport) => {
        it.each([
            { operation: 'delete', race: 'source' },
            { operation: 'move', race: 'source' },
            { operation: 'move', race: 'destination' },
            { operation: 'delete', race: null },
            { operation: 'move', race: null },
        ] as const)('handles guarded $operation with $race edit before publication', async ({ operation, race }) => {
            const folder = await mkdtemp(join(root, 'guarded-'));
            const from = join(folder, 'before');
            const to = join(folder, 'destination', 'after');
            await mkdir(join(folder, 'destination'));
            const original = race ? 'checked' : '';
            const newer = 'saved by editor';
            await writeFile(from, original, { mode: 0o755 });
            const expectedHash = createHash('sha256').update(original).digest('hex');
            const workspaceHolder = await attachSessionHolderWorkspaceClient(join(directory, 'h.sock'), target);
            const spawnStream = workspaceHolder.spawnStream.bind(workspaceHolder);
            let saved = false;
            vi.spyOn(workspaceHolder, 'spawnStream').mockImplementation(request => {
                const command = 'argv' in request ? request.argv?.[1] : undefined;
                if (transport === 'one-shot' && command === 'workspace-confined-serve') {
                    // Emulate the exit status of a helper without the framed command.
                    return spawnStream({ argv: ['/bin/sh', '-c', 'exit 2'] });
                }
                const child = spawnStream(request);
                const write = child.stdin.write.bind(child.stdin);
                vi.spyOn(child.stdin, 'write').mockImplementation((...args) => {
                    if (race && !saved) {
                        const [line] = String(args[0]).split('\n', 1);
                        const { op } = JSON.parse(line) as { op?: string };
                        const publishes = operation === 'delete'
                            ? op === 'observe' || op === 'delete' || command === 'workspace-confined-observe' || command === 'workspace-confined-delete'
                            : op === 'put' || op === 'rename' || op === 'rename-guarded';
                        if (publishes) {
                            writeFileSync(race === 'source' ? from : to, newer);
                            saved = true;
                        }
                    }
                    return write(...args);
                });
                return child;
            });
            try {
                const source = createHolderWorkspaceSource({ id: 'target:test', rootPath: root, holder: workspaceHolder, helperPath: helperExecutable! });
                const result = await source.replaceFile(operation === 'delete'
                    ? { destPath: from, expectation: expectedHash, source: { kind: 'absent' } }
                    : { destPath: to, expectation: null, source: { kind: 'move', path: from, expectedHash } });
                if (race) expect(saved).toBe(true);
                if (race === 'source') {
                    const preserved = await readFile(from, 'utf8').catch(error => error.code);
                    const destination = await readFile(to, 'utf8').catch(error => error.code);
                    expect({ result, preserved, destination }).toEqual({
                        result: expect.objectContaining({ success: false, errorCode: 'hash_mismatch' }),
                        preserved: newer,
                        destination: 'ENOENT',
                    });
                } else if (race === 'destination') {
                    expect(result).toMatchObject({ success: false, errorCode: 'expected_file_absent' });
                    await expect(readFile(from, 'utf8')).resolves.toBe(original);
                    await expect(readFile(to, 'utf8')).resolves.toBe(newer);
                } else {
                    expect(result).toEqual({ success: true, hash: operation === 'move' ? expectedHash : null });
                    await expect(stat(from)).rejects.toMatchObject({ code: 'ENOENT' });
                    if (operation === 'move') {
                        await expect(readFile(to, 'utf8')).resolves.toBe(original);
                        expect((await stat(to)).mode & 0o111).toBe(0o111);
                    }
                }
            } finally {
                workspaceHolder.detach();
                await rm(folder, { recursive: true, force: true });
            }
        });
    });

    it('renames directories and links and removes them without following the link', async () => {
        const source = createHolderWorkspaceSource({ id: 'target:test', rootPath: root, holder, helperPath: helperExecutable! });
        const folder = await mkdtemp(join(root, 'plain-'));
        const moved = folder + '-moved';
        try {
            await symlink('../a.txt', join(folder, 'link'));
            await source.rename(folder, moved);
            await source.rename(join(moved, 'link'), join(moved, 'renamed'));
            await expect(source.readlink(join(moved, 'renamed'))).resolves.toBe('../a.txt');
            await source.rm(join(moved, 'renamed'));
            await source.rm(moved, { recursive: true });
            await expect(source.lstat(moved)).rejects.toMatchObject({ code: 'ENOENT' });
            await expect(readFile(join(root, 'a.txt'), 'utf8')).resolves.toBe('changed needle\n');
        } finally {
            await rm(folder, { recursive: true, force: true });
            await rm(moved, { recursive: true, force: true });
        }
    });

    it('creates a guarded file below a missing parent through the helper and holder', async () => {
        const source = createHolderWorkspaceSource({ id: 'target:test', rootPath: root, holder, helperPath: helperExecutable! });
        const directory = await mkdtemp(join(root, 'first-save-'));
        const destPath = join(directory, '.happier/workflows/first.yaml');
        try {
            const write = (value: string) => source.replaceFile({ destPath, expectation: null,
                source: { kind: 'bytes', bytes: Buffer.from(value) } });
            await expect(write('first')).resolves.toMatchObject({ success: true });
            await expect(write('second')).resolves.toMatchObject({ success: false, errorCode: 'expected_file_absent' });
            await expect(source.readFile(destPath)).resolves.toEqual(Buffer.from('first'));
        } finally {
            await rm(directory, { recursive: true, force: true });
        }
    });

    it('lists, stats, writes with expectations, renames, deletes and watches through the helper and holder', async () => {
        const source = createHolderWorkspaceSource({ id: 'target:test', rootPath: root, holder, helperPath: helperExecutable! });
        const names = (await source.readdir(root)).map(entry => `${entry.name}:${entry.isDirectory() ? 'd' : entry.isSymbolicLink() ? 'l' : 'f'}`).sort();
        expect(names).toEqual(expect.arrayContaining(['.git:d', 'a.txt:f', 'escape:l']));
        expect((await source.stat(join(root, 'a.txt'))).size).toBe(15);
        expect((await source.lstat(join(root, 'escape'))).isSymbolicLink()).toBe(true);
        await expect(source.stat(join(root, 'escape'))).rejects.toMatchObject({ code: 'workspace_root_unsafe' });
        await expect(source.readlink(join(root, 'escape'))).resolves.toBe('/etc/hostname');
        await expect(source.realpath(join(root, 'a.txt'))).resolves.toBe(join(root, 'a.txt'));

        const changes: string[] = [];
        const ready = new Promise<void>(resolve => {
            const dispose = source.watchTree([{ directory: root, onStructuralChange: (changed) => { changes.push(`s:${changed}`); }, onFileChange: (changed) => { changes.push(`f:${changed}`); } }],
                { onReady: () => resolve() });
            disposers.push(dispose);
        });
        await ready;
        await source.mkdir(join(root, 'dir/sub'), { recursive: true });
        await expect(source.readdir(join(root, 'dir/sub'))).resolves.toEqual([]);
        await expect(source.replaceFile({ destPath: join(root, 'dir/sub/n.txt'), expectation: null, source: { kind: 'bytes', bytes: Buffer.from('new') } }))
            .resolves.toMatchObject({ success: true });
        await expect(source.replaceFile({ destPath: join(root, 'dir/sub/n.txt'), expectation: null, source: { kind: 'bytes', bytes: Buffer.from('again') } }))
            .resolves.toMatchObject({ success: false, errorCode: 'expected_file_absent' });
        await expect(source.replaceFile({ destPath: join(root, 'dir/sub/n.txt'), expectation: '0'.repeat(64), source: { kind: 'bytes', bytes: Buffer.from('again') } }))
            .resolves.toMatchObject({ success: false, errorCode: 'hash_mismatch' });
        await source.rename(join(root, 'dir/sub/n.txt'), join(root, 'dir/moved.txt'));
        await expect(source.readFile(join(root, 'dir/moved.txt'))).resolves.toEqual(Buffer.from('new'));
        await expect.poll(() => changes.some(change => change.endsWith('dir/moved.txt')), { timeout: 10_000 }).toBe(true);
        await source.rm(join(root, 'dir'), { recursive: true });
        await expect(source.lstat(join(root, 'dir'))).rejects.toMatchObject({ code: 'ENOENT' });
        await expect(source.writeFile(join(root, 'escape/x'), Buffer.from('x'))).rejects.toBeTruthy();
    }, 60_000);

    it.each(['copy', 'overwrite-local', 'save', 'export'] as const)('preserves executable and ordinary files on managed %s', async operation => {
        const source = createHolderWorkspaceSource({ id: 'target:test', rootPath: root, holder, helperPath: helperExecutable! });
        const input = join(root, `modes-${operation}`);
        await mkdir(input);
        const files = [['run.sh', 0o750], ['notes.txt', 0o640], ['tools.sh', 0o700]] as const;
        for (const [file, mode] of files) {
            await writeFile(join(input, file), file);
            await chmod(join(input, file), mode);
        }

        let output = input;
        if (operation === 'copy') {
            const lstat = vi.fn(source.lstat);
            output = join(root, 'modes-installed');
            await expect(installWorkspaceTree({ from: { source: { ...source, lstat }, path: input }, to: { source, path: output }, overwrite: false }))
                .resolves.toEqual({ status: 'installed' });
            expect(lstat.mock.calls.filter(([path]) => files.some(([file]) => path === join(input, file)))).toEqual([]);
        } else if (operation === 'overwrite-local') {
            output = join(directory, 'mode-local-overwrite');
            await mkdir(output);
            for (const [file, mode] of files) {
                const destination = join(output, file);
                await writeFile(destination, 'old');
                await chmod(destination, mode & 0o111 ? 0o600 : 0o700);
                await expect(installWorkspaceTree({
                    from: { source, path: join(input, file) },
                    to: { source: localWorkspaceSource, path: destination },
                    overwrite: true,
                })).resolves.toEqual({ status: 'installed' });
            }
        } else if (operation === 'save') {
            for (const [file] of files) {
                await expect(source.replaceFile({ destPath: join(input, file), source: { kind: 'bytes', bytes: Buffer.from(`edited ${file}`) } }))
                    .resolves.toMatchObject({ success: true });
                await expect(readFile(join(input, file), 'utf8')).resolves.toBe(`edited ${file}`);
            }
        } else {
            const exported = await runWithWorkspaceSource(source, () => createWorkspaceEntryExportSource({
                rootPath: root, path: input, operationId: 'managed-mode-export',
                accessPolicy: { kind: 'restrictedRoots', roots: [root] }, assertCurrentAuthority: async () => {},
            }));
            try {
                output = (await stageWorkspaceSyncEntryExport({
                    operationId: exported.entryTree.operationId,
                    stagingDirectory: join(directory, 'mode-export-received'),
                    expectation: exported.entryTree.expectation,
                    requestPayload: async ({ transferId, destinationPath }) => {
                        const size = transferId === exported.entryTree.operationId ? exported.sizeBytes
                            : exported.entryTree.blobs.find(blob => blob.transferId === transferId)!.sizeBytes;
                        const payload = transferId === exported.entryTree.operationId ? exported.payloadSource
                            : await exported.onDemandScope.resolvePayloadSourceOnOpen({ transferId, requestBody: {} });
                        const bytes = await readTransferPayloadChunk({ source: payload, offset: 0, length: size });
                        await writeFile(destinationPath, bytes);
                    },
                }))!;
            } finally {
                await exported.payloadSource.dispose?.();
            }
        }
        for (const [file, mode] of files) {
            const actual = (await stat(join(output, file))).mode;
            expect(Boolean(actual & 0o111)).toBe(Boolean(mode & 0o111));
            if (operation === 'save') expect(actual & 0o777).toBe(mode);
            else await expect(readFile(join(output, file), 'utf8')).resolves.toBe(file);
        }
    });

    it('observes worktree edits and Git ignore metadata created after attachment', async () => {
        const source = createHolderWorkspaceSource({ id: 'target:test', rootPath: root, holder, helperPath: helperExecutable! });
        const registration = createGitScmBackendRuntimeRegistration();
        const registry = createScmBackendRegistry([createRegisteredScmBackendAdapter({
            definition: { id: registration.id }, qualifiedId: 'scm-git/git',
            executableDefinition: registration.runtime!, registration,
        })]);
        const info = join(root, '.git/info');
        const excludes = join(info, 'exclude');
        const worktreeFile = join(root, 'a.txt');
        const worktreeContents = await source.readFile(worktreeFile);
        await source.rm(info, { recursive: true });

        const changed = vi.fn();
        const unavailable = vi.fn();
        const attached = Promise.withResolvers<void>();
        const stop = startScmWorkspaceWatch({
            source, directory: root, registry, onChange: changed, onReady: attached.resolve,
            onUnavailable: reason => {
                unavailable(reason);
                attached.reject(new Error(reason.message));
            },
        });
        try {
            await attached.promise;
            await source.writeFile(worktreeFile, Buffer.from('edited worktree content'));
            await vi.waitFor(() => expect(changed).toHaveBeenCalled(), { timeout: 10_000 });
            changed.mockClear();
            await source.mkdir(info, { recursive: true });
            await source.writeFile(excludes, Buffer.from('ignored-first\n'));
            await vi.waitFor(() => expect(changed).toHaveBeenCalled(), { timeout: 10_000 });
            changed.mockClear();
            await source.writeFile(excludes, Buffer.from('ignored-next\n'));
            await vi.waitFor(() => expect(changed).toHaveBeenCalled(), { timeout: 10_000 });
            expect(unavailable).not.toHaveBeenCalled();
        } finally {
            stop();
            await source.writeFile(worktreeFile, worktreeContents);
        }
    }, 40_000);

    it('answers a watch in its own context when an earlier caller opened the shared channel', async () => {
        const caller = new AsyncLocalStorage<string>();
        let channel: Duplex | undefined;
        const workspaceHolder = await caller.run('earlier caller', async () => {
            channel = target.openChannel([holderExecutable!, 'workspace', '--root', root]);
            return openSessionHolderWorkspaceChannel(channel);
        });
        const source = createHolderWorkspaceSource({ id: 'target:shared-channel', rootPath: root,
            holder: workspaceHolder, helperPath: helperExecutable! });
        const attached = Promise.withResolvers<string | undefined>();
        const changed = Promise.withResolvers<string | undefined>();
        const answer = () => changed.resolve(caller.getStore());
        const dispose = caller.run('watcher', () => source.watchTree([{ directory: root, onStructuralChange: answer, onFileChange: answer }],
            { onReady: () => attached.resolve(caller.getStore()) }));
        try {
            expect(await attached.promise).toBe('watcher');
            await writeFile(join(root, 'shared-channel.txt'), 'changed');
            expect(await changed.promise).toBe('watcher');
        } finally {
            dispose();
            channel?.destroy();
            await rm(join(root, 'shared-channel.txt'), { force: true });
        }
    });

    it('settles the workspace observation when its provider channel drops after readiness', async () => {
        const channel = target.openChannel([holderExecutable!, 'workspace', '--root', root]);
        const workspaceHolder = openSessionHolderWorkspaceChannel(channel);
        const source = createHolderWorkspaceSource({ id: 'target:dropped', rootPath: root,
            holder: workspaceHolder, helperPath: helperExecutable! });
        const attached = Promise.withResolvers<void>();
        const failure = Promise.withResolvers<unknown>();
        const dispose = source.watchTree([{ directory: root, onStructuralChange() {} }],
            { onReady: attached.resolve, onUnavailable: failure.resolve });
        try {
            await attached.promise;
            channel.destroy();
            expect(await failure.promise).toMatchObject({ code: 'agent_cli_target_unavailable' });
            expect(workspaceHolder.holderConnectionFailed).toBe(true);
        } finally {
            dispose();
            channel.destroy();
        }
    });

    it('keeps the workspace client away from the Agent: its process and state ops are refused', async () => {
        for (const op of ['signal', 'status', 'meta'] as const) {
            await expect(holder.request({ op, signal: 'KILL', value: null })).resolves.toMatchObject({ ok: false, error: 'forbidden_for_workspace_client' });
        }
        await expect(agent.request({ op: 'status' })).resolves.toMatchObject({ ok: true, exit: null });
    }, 30_000);

    it('runs a terminal in the target as a tty with resize, input and exit', async () => {
        const terminal = holder.spawnStream({ op: 'pty', argv: ['sh', '-c', 'stty size; read line; echo got:$line'], cwd: '', cols: 90, rows: 30 });
        let out = '';
        terminal.stdout.on('data', (chunk: Buffer) => { out += chunk.toString('utf8'); });
        await expect.poll(() => out, { timeout: 10_000 }).toContain('30 90');
        terminal.resize(100, 40);
        terminal.stdin.write('hello\r');
        await new Promise(resolve => terminal.once('exit', resolve));
        expect(out).toContain('got:hello');
    }, 30_000);


});
