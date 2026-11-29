import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { AgentCliDownloadError } from '@happier-dev/cli-common/agents';
import { CLOUDFLARED_RECIPE_REF_V1 } from '@happier-dev/protocol/machines/setup/machineRecipeReferenceV1';
import { PLUGIN_MANIFEST } from '@happier-dev/plugins-machine-recipes/manifest';
import { resolveCloudflaredExecutable } from '@/packagedRuntime/installables/sourceAdapters/cloudflared';
import { applyMachineSetup } from './applyMachineSetup';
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
    download.mockReset();
});

it.skipIf(process.platform !== 'linux' || process.arch !== 'x64')('installs only through a reviewed Setup apply and detects changed native bytes', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-cloudflared-setup-'));
    const tools = join(directory, 'tools');
    vi.stubEnv('HAPPIER_MANAGED_TOOLS_ROOT', tools);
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
        download.mockRejectedValueOnce(new AgentCliDownloadError('verification-failed', 'Wrong vendor bytes'));
        expect(await apply()).toMatchObject({ ok: false });
        expect(await resolveCloudflaredExecutable()).toEqual({ ok: false, errorCode: 'cloudflared_setup_required' });
        download.mockImplementationOnce(async ({ destinationPath }: { destinationPath: string }) => writeFile(destinationPath, '#!/bin/sh\n'));
        expect(await apply()).toMatchObject({ ok: true });
        expect(download).toHaveBeenLastCalledWith(expect.objectContaining({
            url: `https://github.com/cloudflare/cloudflared/releases/download/${selection.ref.revision}/cloudflared-linux-amd64`,
            digest: 'sha256:56f13335143ec0e22772963290683a84a04114a35ec64cbc794a4d39ff9bb8cf',
        }));
        const executablePath = join(tools, 'cloudflared', 'current', 'cloudflared');
        expect(await resolveCloudflaredExecutable()).toEqual({ ok: true, executablePath });
        expect((await prepare())?.nativeFacts).toMatchObject([{ status: 'satisfied' }]);
        await writeFile(executablePath, 'changed bytes');
        expect(await resolveCloudflaredExecutable()).toEqual({ ok: false, errorCode: 'cloudflared_install_conflict' });
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
});
