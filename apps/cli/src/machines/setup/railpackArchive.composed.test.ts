import { c as createTarArchive } from 'tar';
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, expect, it, vi } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol';
import { RAILPACK_RECIPE_REF_V1 } from '@happier-dev/protocol/machines/setup/machineRecipeReferenceV1';
import { createMachineSetupNativeBackend } from '@happier-dev/cli-common/machineSetup';
import { AgentCliDownloadError } from '@happier-dev/cli-common/agents';
import { PLUGIN_MANIFEST } from '@happier-dev/plugins-machine-recipes/manifest';
import { resolveRailpackExecutable } from '@/packagedRuntime/installables/sourceAdapters/railpack';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { acquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { runMachineSetupEffectInternal } from './effectInternal';
import { MachineEffectInternalRecordSchema } from './effectInternalProtocol';
import { createMachineRecipeReadAction } from './machineRecipeActionDeps';
import { prepareMachineRecipeProgramV1 } from './prepareMachineRecipeProgram';
import { createRailpackArchiveEffects } from './railpackArchiveEffects';

const boundary = vi.hoisted(() => ({ root: '', foreign: '', download: vi.fn() }));

// Root ownership is an OS boundary. Exercise the actual reads and writes in an isolated, unprivileged fixture root.
vi.mock('node:fs/promises', async importOriginal => {
    const actual = await importOriginal<typeof import('node:fs/promises')>();
    return { ...actual, async lstat(...args: Parameters<typeof actual.lstat>) {
        const stats = await actual.lstat(...args);
        const [path] = args;
        if (!boundary.root || typeof path !== 'string') return stats;
        if (path === boundary.foreign) return Object.assign(stats, { uid: 1000, gid: 1000 });
        if (path !== boundary.root && !boundary.root.startsWith(`${path}/`) && !path.startsWith(`${boundary.root}/`)) return stats;
        return Object.assign(stats, { uid: 0, gid: 0,
            mode: typeof stats.mode === 'bigint' ? stats.mode & ~0o022n : stats.mode & ~0o022 });
    } };
});
// Replace the vendor download with a fixture archive from the network boundary.
// The real installer still owns extraction, publication, and retained-executable verification.
vi.mock('@happier-dev/cli-common/agents', async importOriginal => {
    const actual = await importOriginal<typeof import('@happier-dev/cli-common/agents')>();
    return { ...actual, downloadGitHubReleaseAsset: boundary.download };
});

afterEach(async () => {
    if (boundary.root) await rm(boundary.root, { recursive: true, force: true });
    boundary.root = '';
    boundary.foreign = '';
    boundary.download.mockReset();
    vi.unstubAllGlobals();
});

const basis = { machineId: 'builder', desiredRevision: 1 };
const selection = { ref: RAILPACK_RECIPE_REF_V1, inputs: {} };

async function reviewInstall(input: Parameters<typeof createRailpackArchiveEffects>[0]) {
    const recipe = PLUGIN_MANIFEST.contributes.machineRecipes?.find(entry => entry.id === selection.ref.recipeId);
    if (!recipe) throw new Error('Railpack recipe unavailable');
    const backend = createMachineSetupNativeBackend({ railpackArchive: createRailpackArchiveEffects(input) });
    return (await prepareMachineRecipeProgramV1({ machineId: basis.machineId, desiredRevision: basis.desiredRevision,
        selection, recipe, program: 'steps', backend }))!;
}

async function applyReviewedInstall(plan: Awaited<ReturnType<typeof reviewInstall>>, input: Parameters<typeof runMachineSetupEffectInternal>[1], uid = 0) {
    const stdin = new PassThrough(), stdout = new PassThrough();
    const chunks: string[] = [];
    stdout.on('data', (chunk: Buffer) => chunks.push(chunk.toString('utf8')));
    stdin.end(JSON.stringify({ v: 1, mode: 'apply', machineId: basis.machineId, installationId: 'builder-installation',
        operationId: 'railpack-setup', plans: [{ plan }] }) + '\n');
    const code = await runMachineSetupEffectInternal(['--operation-id=railpack-setup', '--installation-id=builder-installation'],
        { ...input, stdin, stdout, readUid: () => uid });
    const record = MachineEffectInternalRecordSchema.parse(JSON.parse(chunks.join('').trim().split('\n').at(-1)!));
    return { code, result: record.type === 'result' ? record.result : undefined };
}

it('discovers the Railpack setup choice from a cold registry without downloading the release', async () => {
    const runtime = await createAuthoredAdmittedPluginRuntimeFixture({ coldStart: true, plugins: [{ files: {}, manifest: PLUGIN_MANIFEST }] });
    try {
        const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
            machineRecipesRead: createMachineRecipeReadAction({ homeId: 'home', machineId: 'builder', isCurrent: async () => true,
                acquirePluginRuntimeRegistryLease: () => acquireAuthoritativePluginRuntimeRegistryLease({
                    controller: runtime.controller, happyHomeDir: runtime.happyHomeDir,
                }),
            }),
        });
        expect(await executor.execute('action.options.resolve', { actionId: 'machines.setup.plan',
            fieldPath: 'sources.0.setup.items.0.selection.ref', draftInput: { homeId: 'home', machineId: 'builder' },
        }, { surface: 'agent', authority: 'present_user' })).toMatchObject({ ok: true, result: {
            options: expect.arrayContaining([expect.objectContaining({ value: selection.ref, label: 'Railpack' })]),
        } });
        expect(boundary.download).not.toHaveBeenCalled();
    } finally { await runtime.dispose(); }
});

it.skipIf(process.platform !== 'linux').each([
    { arch: 'x64', vendorArch: 'x86_64', digest: '50b55b6762321c4eb2a2b8850ea0ffcb70b3250f1a2b15519b4901b17ce09411' },
    { arch: 'arm64', vendorArch: 'arm64', digest: '8f0d88077cf903faeaa463db192221900609f5d7c89d9430d9c3a0800479d18f' },
])('applies the approved $arch stable installation through the existing root Setup interpreter', async ({ arch, vendorArch, digest }) => {
    const root = boundary.root = await mkdtemp(join(tmpdir(), 'happier-railpack-setup-'));
    const binary = '#!/bin/sh\nprintf "railpack fixture\\n"\n';
    const fixtureExecutable = join(root, 'railpack');
    const fixtureArchive = join(root, 'release.tar.gz');
    await writeFile(fixtureExecutable, binary, { mode: 0o755 });
    await createTarArchive({ cwd: root, file: fixtureArchive, gzip: true, portable: true }, [fixtureExecutable.slice(root.length + 1)]);
    await rm(fixtureExecutable);

    const version = '77.1.2';
    const name = `railpack-v${version}-${vendorArch}-unknown-linux-musl.tar.gz`;
    const url = `https://github.com/railwayapp/railpack/releases/download/v${version}/${name}`;
    const fetch = vi.fn(async () => Response.json({
        tag_name: `v${version}`, prerelease: false, draft: false,
        assets: [{ name, browser_download_url: url, digest: `sha256:${digest}` }],
    }));
    vi.stubGlobal('fetch', fetch);
    const input = { platform: 'linux' as const, arch, machineStateRoot: root };
    const plan = await reviewInstall(input);
    expect(plan.nativeFacts).toMatchObject([{ status: 'drifted' }]);
    expect(boundary.download).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    const unavailable = await applyReviewedInstall(plan, input, 1000);
    expect(unavailable.result).toMatchObject({ status: 'unavailable', reason: 'needs_admin_to_check' });
    expect(boundary.download).not.toHaveBeenCalled();

    fetch.mockResolvedValueOnce(new Response(null, { status: 503 }));
    expect.soft(await applyReviewedInstall(plan, input)).toMatchObject({ code: 1, result: { status: 'failed', reason: 'download-failed' } });
    const resetAtSeconds = Math.ceil(Date.now() / 1000) + 60;
    fetch.mockResolvedValueOnce(new Response(null, { status: 403, headers: {
        'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(resetAtSeconds),
    } }));
    expect.soft(await applyReviewedInstall(plan, input)).toMatchObject({ code: 1, result: { status: 'failed', reason: 'rate-limited',
        errorMessage: expect.stringContaining(new Date(resetAtSeconds * 1000).toISOString()) } });
    vi.stubGlobal('fetch', () => fetch());

    boundary.download.mockRejectedValueOnce(new AgentCliDownloadError('verification-failed', 'Archive bytes did not match'));
    expect(await applyReviewedInstall(plan, input)).toMatchObject({ code: 1, result: { status: 'failed', reason: 'validation_failed' } });
    expect(await resolveRailpackExecutable(input)).toEqual({ ok: false, errorCode: 'railpack_setup_required' });
    boundary.download.mockImplementationOnce(async ({ destinationPath }: { destinationPath: string }) => copyFile(fixtureArchive, destinationPath));
    expect(await applyReviewedInstall(plan, input)).toMatchObject({ code: 0, result: { status: 'applied', completedStepIds: ['install-railpack'] } });
    expect(boundary.download).toHaveBeenLastCalledWith(expect.objectContaining({
        url,
        digest: `sha256:${digest}`,
    }));
    const executablePath = join(root, 'railpack', 'current', 'railpack');
    expect(await resolveRailpackExecutable(input)).toEqual({ ok: true, executablePath, version });
    expect(await resolveRailpackExecutable({ ...input, arch: arch === 'x64' ? 'arm64' : 'x64' }))
        .toEqual({ ok: false, errorCode: 'railpack_setup_required' });
    expect(await applyReviewedInstall(plan, input)).toMatchObject({ code: 0, result: { status: 'applied', completedStepIds: [] } });
    expect(boundary.download).toHaveBeenCalledTimes(2);

    boundary.foreign = dirname(executablePath);
    await expect(resolveRailpackExecutable(input)).resolves.toEqual({ ok: false, errorCode: 'railpack_install_conflict' });
    boundary.foreign = '';
    await writeFile(executablePath, 'changed bytes');
    await expect(resolveRailpackExecutable(input)).resolves.toEqual({ ok: false, errorCode: 'railpack_setup_required' });
});

it.each([{ platform: 'darwin', arch: 'arm64' }, { platform: 'win32', arch: 'x64' }, { platform: 'linux', arch: 'riscv64' }] as const)(
    'settles unsupported builders without archive work ($platform $arch)', async input => {
        const plan = await reviewInstall(input);
        expect(plan.nativeFacts).toMatchObject([{ status: 'unsupported', facts: { requiredFact: 'railpack_linux_x64_or_arm64' } }]);
        expect(await resolveRailpackExecutable(input)).toEqual({ ok: false, errorCode: 'railpack_unsupported_platform' });
        expect(boundary.download).not.toHaveBeenCalled();
    });
