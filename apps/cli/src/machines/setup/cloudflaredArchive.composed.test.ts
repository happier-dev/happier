import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { AgentCliDownloadError } from '@happier-dev/cli-common/agents';
import { CLOUDFLARED_RECIPE_REF_V1 } from '@happier-dev/protocol/machines/setup/machineRecipeReferenceV1';
import { PLUGIN_MANIFEST } from '@happier-dev/plugins-machine-recipes/manifest';
import { installCloudflaredArchive, resolveCloudflaredExecutable } from '@/packagedRuntime/installables/sourceAdapters/cloudflared';
import { applyMachineSetup, applyMachineSetupUpdates } from './applyMachineSetup';
import { prepareMachineSetupUpdatesPlanV1 } from './machineSetupUpdatesAction';
import { prepareMachineRecipeProgramV1 } from './prepareMachineRecipeProgram';
import { createReviewedMachineSetupBackend } from './prepareMachineSetupPlan';

const { download } = vi.hoisted(() => ({ download: vi.fn() }));

// Only the vendor download is substituted. Setup and later admission must agree
// about the retained executable using the existing managed-tool installer.
vi.mock('@happier-dev/cli-common/agents', async importOriginal => ({
    ...await importOriginal<typeof import('@happier-dev/cli-common/agents')>(),
    downloadGitHubReleaseAsset: download,
}));

afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    download.mockReset();
});

it.skipIf(process.platform !== 'linux' || process.arch !== 'x64')('installs only through a reviewed Setup apply and detects changed native bytes', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-cloudflared-setup-'));
    const tools = join(directory, 'tools');
    vi.stubEnv('HAPPIER_MANAGED_TOOLS_ROOT', tools);
    const version = '2089.2.0';
    const name = 'cloudflared-linux-amd64';
    const url = `https://github.com/cloudflare/cloudflared/releases/download/${version}/${name}`;
    const digest = `sha256:${'a'.repeat(64)}`;
    const fetchVendor = vi.fn(async () => Response.json({
        tag_name: version, draft: false, prerelease: false,
        assets: [{ name, browser_download_url: url, digest }],
    }));
    vi.stubGlobal('fetch', fetchVendor);
    try {
        const selection = { ref: CLOUDFLARED_RECIPE_REF_V1, inputs: {} };
        const recipe = PLUGIN_MANIFEST.contributes.machineRecipes?.find(candidate => candidate.id === selection.ref.recipeId);
        if (!recipe) throw new Error('Cloudflare Quick Tunnel recipe is absent');
        const prepare = () => prepareMachineRecipeProgramV1({
            machineId: 'machine', desiredRevision: 1, selection, recipe,
            program: 'steps', backend: createReviewedMachineSetupBackend({}),
        });
        const plan = await prepare();
        if (!plan) throw new Error('Cloudflare Quick Tunnel Setup plan is absent');
        expect(plan.nativeFacts).toMatchObject([{ status: 'drifted' }]);
        expect(download).not.toHaveBeenCalled();
        expect(fetchVendor).not.toHaveBeenCalled();
        expect(await resolveCloudflaredExecutable()).toEqual({ ok: false, errorCode: 'cloudflared_setup_required' });

        const signal = new AbortController().signal;
        const apply = () => applyMachineSetup({
            homeId: 'home', machineId: 'machine', requesterAccountId: 'requester', userHomeDirectory: directory,
            setup: { items: [{ kind: 'setupRecipe', selection }] },
            recipePlans: [{ sourceIndex: 0, itemIndex: 0, plan }],
            isCurrent: async () => true,
            operation: { actionRequestId: 'cloudflared-install', signal, operationProgress: { update() {} }, operationOwnerUpdate: { update() {} } },
            environmentIo: {
                async resolveTool() { throw new Error('The pinned installer must own tool resolution'); },
                async run() { throw new Error('The pinned installer must not run a package manager'); },
            },
        });
        fetchVendor.mockResolvedValueOnce(new Response(null, { status: 503 }));
        expect.soft(await apply()).toMatchObject({ ok: false, errorCode: 'download-failed' });
        fetchVendor.mockResolvedValueOnce(new Response(null, { status: 403, headers: { 'x-ratelimit-remaining': '0' } }));
        expect.soft(await apply()).toMatchObject({ ok: false, errorCode: 'rate-limited' });
        const resetAtSeconds = Math.ceil(Date.now() / 1000) + 60;
        fetchVendor.mockResolvedValueOnce(new Response(null, { status: 403, headers: {
            'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(resetAtSeconds),
        } }));
        expect.soft(await apply()).toMatchObject({ ok: false, errorCode: 'rate-limited',
            error: expect.stringContaining(new Date(resetAtSeconds * 1000).toISOString()) });
        // Use a fresh requester for the success path because release lookups cache a known reset.
        vi.stubGlobal('fetch', () => fetchVendor());
        download.mockRejectedValueOnce(new AgentCliDownloadError('verification-failed', 'Wrong vendor bytes'));
        expect(await apply()).toMatchObject({ ok: false });
        expect(await resolveCloudflaredExecutable()).toEqual({ ok: false, errorCode: 'cloudflared_setup_required' });
        download.mockImplementationOnce(async ({ destinationPath }: { destinationPath: string }) => writeFile(destinationPath, '#!/bin/sh\n'));
        expect(await apply()).toMatchObject({ ok: true });
        expect(download).toHaveBeenLastCalledWith(expect.objectContaining({
            url, digest, officialHosts: expect.arrayContaining(['github.com', 'release-assets.githubusercontent.com']),
        }));
        const executablePath = join(tools, 'cloudflared', 'current', 'cloudflared');
        expect(await resolveCloudflaredExecutable()).toEqual({ ok: true, executablePath, version });
        expect((await prepare())?.nativeFacts).toMatchObject([{ status: 'satisfied', facts: { version } }]);
        await writeFile(executablePath, 'changed bytes');
        expect(await resolveCloudflaredExecutable()).toEqual({ ok: false, errorCode: 'cloudflared_install_conflict' });
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
});

it.skipIf(process.platform !== 'linux' || process.arch !== 'x64').each([
    { check: 'lists an older managed install', latest: '2089.2.0', apply: false },
    { check: 'applies and verifies the reviewed latest stable release', latest: '2089.2.0', apply: true },
    { check: 'leaves a current install out of the update plan', latest: '2089.1.0', apply: false },
])('$check', async ({ latest, apply }) => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-cloudflared-update-'));
    vi.stubEnv('HAPPIER_MANAGED_TOOLS_ROOT', join(directory, 'tools'));
    const installed = '2089.1.0';
    const name = 'cloudflared-linux-amd64';
    const digest = `sha256:${'b'.repeat(64)}`;
    const url = (version: string) => `https://github.com/cloudflare/cloudflared/releases/download/${version}/${name}`;
    let upstream = installed;
    const fetchVendor = vi.fn(async () => Response.json({
        tag_name: upstream, draft: false, prerelease: false,
        assets: [{ name, browser_download_url: url(upstream), digest }],
    }));
    vi.stubGlobal('fetch', fetchVendor);
    download.mockImplementation(async ({ destinationPath }: { destinationPath: string }) =>
        writeFile(destinationPath, `#!/bin/sh\nprintf '%s\\n' '${upstream}'\n`));
    try {
        expect(await installCloudflaredArchive({ version: 'latest' })).toMatchObject({ ok: true });
        upstream = latest;
        fetchVendor.mockClear();
        download.mockClear();
        const signal = new AbortController().signal;
        const plan = () => prepareMachineSetupUpdatesPlanV1({
            machineId: 'machine', scope: 'all', signal,
            runNative: async () => ({ code: 127, stdout: '', stderr: '' }),
        });
        const reviewed = await plan();
        expect(fetchVendor).toHaveBeenCalledWith(
            expect.stringContaining('/cloudflare/cloudflared/releases/latest'), expect.anything(),
        );
        expect(download).not.toHaveBeenCalled();
        if (latest === installed) {
            expect(reviewed.plan?.steps ?? []).toEqual([]);
            return;
        }
        expect(reviewed.observation).toMatchObject({ status: 'drifted', pendingAll: 1 });
        expect(reviewed.plan?.steps).toMatchObject([{ kind: 'cloudflaredArchive', updateTo: latest }]);
        if (!apply || !reviewed.plan) return;
        const applyReviewed = () => applyMachineSetupUpdates({
            homeId: 'home', machineId: 'machine', requesterAccountId: 'requester', userHomeDirectory: directory,
            plan: reviewed.plan!, isCurrent: async () => true,
            operation: { actionRequestId: 'cloudflared-update', signal,
                operationProgress: { update() {} }, operationOwnerUpdate: { update() {} } },
            environmentIo: {
                async resolveTool() { throw new Error('The managed installer owns tool resolution'); },
                async run() { throw new Error('The managed installer owns the download'); },
            },
        });
        // A later vendor release cannot replace the exact update consented to.
        upstream = '2089.3.0';
        expect(await applyReviewed()).toMatchObject({ ok: false });
        expect(download).not.toHaveBeenCalled();
        upstream = latest;
        download.mockRejectedValueOnce(new AgentCliDownloadError('verification-failed', 'Wrong vendor bytes'));
        expect(await applyReviewed()).toMatchObject({ ok: false });
        expect(await resolveCloudflaredExecutable()).toMatchObject({ ok: true, version: installed });
        expect(await applyReviewed()).toMatchObject({ ok: true });
        expect(download).toHaveBeenLastCalledWith(expect.objectContaining({ url: url(latest), digest }));
        expect(await resolveCloudflaredExecutable()).toMatchObject({ ok: true, version: latest });
        expect((await plan()).plan?.steps ?? []).toEqual([]);
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
});
