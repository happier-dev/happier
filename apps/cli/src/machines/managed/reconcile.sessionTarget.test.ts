import { verifyExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { installationRecipientAnswerFixture, installationRecipientFixture, machineRowKeysFixture, installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { logger } from '@/ui/logger';
import * as persistence from '@/persistence';
import { encodeStoredCredentials } from '@/persistence';
import { sealExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { MANAGED_EXEC_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import axios from '@/api/client/credentialAxios';
import { ManagedOpaquePresetMachineV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { ManagedMachinePresetContentV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { digestManagedControllerPresetContentV1, ManagedControllerSubmitInputV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { resolveHomeTargetFromDescriptor } from '@happier-dev/cli-common/homeTarget';
import { ManagedMachineFullV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import type { MachineProvisionerNativeExecResultV1 } from '@happier-dev/plugin-sdk/machine-provisioners';
import type { ManagedMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { MANAGED_CONTROLLER_WORKSPACE_CLI_REPORT_PATH_V1, MANAGED_POLICY_PROOF_HEADER,
    decodeManagedPolicyProofV1 } from '@happier-dev/protocol/machines/managed/managedPolicyV1';
import { workspaceAddressFromRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { fixture, roleResult } from '@/plugins/runtime/invocation/actions/managedCustody.testkit';
import { createConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { createManagedProviderOperationAuthority } from '@/daemon/connectedServices/purposeBindings/managedProviderOperationAuthority';
import { createConnectedAccountRequestAuthSubjectRegistry } from '@/daemon/connectedServices/requestAuth/ConnectedAccountRequestAuthSubjectRegistry';
import type { ManagedMachineAcquisitionDriverInput } from './acquire';
import { ApiMachineClient, type ManagedMachinePolicyInvalidation } from '@/api/apiMachine';
import { UpdateSchema, type Update } from '@/api/types';
import { createDeferred } from '@/testkit/async/deferred';
import { readManagedMachinePolicyCensus } from '@/daemon/startup/managedMachinePolicyRuntime';
import { ManagedPolicyCensusInputV1Schema } from '@happier-dev/protocol/machines/managed/managedPolicyV1';
import { createManagedNativeInvocation, reconcileManagedMachine } from './reconcile';
import { createManagedMachineAcquisitionDriver, createManagedMachineControllerClient } from './acquire';
import { ensureAcceptedManagedWorkspaceTarget, registerSessionTargetWorkspace, resolveSessionTargetWorkspace } from '@/daemon/sessions/sessionTargetWorkspaces';
import { prepareWorkflowAcceptedWorkspaceTarget } from '@/daemon/workflows/resolveWorkflowWorkspace';
import { createFilesystemEffectAdmission } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemEffectAdmission';
import { createDirectoryRpcActionExecutor } from '@/rpc/handlers/fileSystem/directoryHandlers';
import { runWithWorkspaceSourceDemand } from '@/workspaces/source/workspaceSource';
import type { RpcHandler, RpcHandlerContext } from '@/api/rpc/types';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { registerScmHandlers } from '@/rpc/handlers/scm';
import { createScmBackendRegistry } from '@/scm/registry';
import { createRegisteredScmBackendAdapter } from '@/scm/pluginBackends/registeredScmBackendAdapter';
import { createHostScmCommandRunner } from '@/scm/runtime';
import { createHostScmHostingProviderRuntimeServices } from '@/scm/hostingProviders/runtimeServices';
import { createGitScmBackendRuntimeRegistration } from '../../../../../packages/plugins/scm-git/src/backend';
import { deliverSessionTargetLaunch } from '@/daemon/spawn/prepareSessionTargetPlacement';
import { createManagedPresetHydrator } from './presetHydration';
import { execFile } from 'node:child_process';
import { resolveSessionHolderExecutablePath } from '@happier-dev/iroh-native/node';
import { resolveProcessCustodySupportExecutable } from '@/subprocess/supervision/processCustody';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, chmod, rm, readFile, realpath, stat, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveManagedCliReleaseChannelSync } from '@happier-dev/cli-common/firstPartyRuntime';
import { prepareManagedGuestCliBuildInput, resolveRemoteInstalledFirstPartyBinaryPath } from '@happier-dev/cli-common/systemTasks/nativeRemoteSshBootstrap';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import nacl from 'tweetnacl';
import { safeBashSingleQuote } from '@happier-dev/cli-common/ssh';
import { ExternalActionExecutionAuthorizationV1Schema, ExternalActionRequestEnvelopeV1Schema, EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1, decodeExternalActionHttpBodyV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { reloadConfiguration } from '@/configuration';
import { createMachineProvisionerSpecializedPreparationAuthorFixture } from '../../../../../packages/plugin-sdk/fixtures/authoring-inference/machineProvisioners';
import { createLinuxGuestEnvironment } from '../../../../../packages/plugin-sdk/src/testing/linuxGuestEnvironment';
import { normalizePluginManifestV2 } from '@/plugins/manifest/normalize';
import { createManagedMachinePresetPreparationBindingV1 } from '@happier-dev/cli-common/machines/managed';
import { createActionExecutor } from '@happier-dev/protocol/actions';
import { createActionAutomationPortV1 } from '@happier-dev/protocol/actions/executor/actionAutomationAdmission';
import { admitRequesterAccountActionContext, prepareRequesterAccountActionContext, readRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { configuration } from '@/configuration';
import { AccountProfileSchema } from '@happier-dev/protocol';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import type { ActionExecutorContext, JsonValue } from '@happier-dev/protocol';
import { ManagedMachineControllerError } from './controllerErrors';
import { createDaemonManagedMachineActionAdapter } from '@/daemon/startup/managedMachineActionAdapter';
import { registerManagedRepositoryPresence } from '@/rpc/handlers/managedRepositoryPresence';
import { MANAGED_REPOSITORY_PRESENCE_RPC_METHOD_V1 } from '@happier-dev/protocol/machines/managed/repositoryPresenceV1';
import { ACTION_API_SERVER_ORIGIN } from '@happier-dev/protocol/rpc';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { seedTestServerProfile } from '@/testkit/serverProfiles';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { PLUGIN_MANIFEST as githubManifest } from '@happier-dev/plugins-scm-github/manifest';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

const trustBoundary = vi.hoisted(() => ({ stopScan: false }));
vi.mock('node:child_process', async original => {
    const actual = await original<typeof import('node:child_process')>();
    return { ...actual, spawnSync: (...args: Parameters<typeof actual.spawnSync>) => {
        if (trustBoundary.stopScan && args[0] === 'ssh-keyscan') throw new Error('Fixture stops at the SSH observation boundary');
        return actual.spawnSync(...args);
    } };
});

/**
 * A Session placed in a managed target: the already-admitted Session spawn is the
 * authority for that target's channel roles, through the one managed-invocation
 * owner (real custody check and contributed-Action dispatch; the plugin's role
 * handlers are the fixture's native boundary).
 */
const homeId = 'srv_session_target';
const machine = ManagedMachineFullV1Schema.parse({ id: 'managed-target', homeId, custodianAccountId: 'owner',
    controller: { machineId: 'controller-1', installationId: 'installation-1' },
    launch: { provider: { pluginId: 'acme.compute', localId: 'vm' }, schemaVersion: 1, name: 'Target', choices: {} },
    enrollmentIdentity: { kind: 'existingUser', role: 'adopted' }, allocation: 'bound', creationState: 'active',
    resource: { contributionRef: { pluginId: 'acme.compute', localId: 'vm' }, schemaVersion: 1, value: { guest: 'a' } },
    desired: 'start', desiredWhen: 'now', intentRevision: 3, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
});

const own = { guest: 'a' };

/** A fixture guest answering the holder bootstrap's commands (platform probe; holder files already present). */
function guestExec(input: unknown): MachineProvisionerNativeExecResultV1 {
    const { argv, inputBase64 } = input as { argv?: string[]; inputBase64?: string };
    const command = inputBase64 ? Buffer.from(inputBase64, 'base64').toString() : String(argv?.at(-1) ?? '');
    const stdout = command.includes('uname -s') ? 'Linux\naarch64\n/home/u\n'
        : command.includes('sha256sum') ? `${'a'.repeat(64)}  happier-session-holder\n${'b'.repeat(64)}  happier-process-custody\n` : '';
    return { termination: { observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'none' } },
        stdoutBase64: Buffer.from(stdout).toString('base64'), stderrBase64: '', stdoutTruncated: false, stderrTruncated: false };
}

function harness(options: Readonly<{ streamRole?: boolean; holdStream?: boolean; guest?: boolean; targetExec?: (body: unknown) => Promise<ReturnType<typeof guestExec>>; targetPutFile?: (body: unknown) => Promise<void>;
    nativeOptions?: Parameters<typeof fixture>[0];
    onNativeRole?: NonNullable<Parameters<typeof fixture>[0]>['onNativeRole'] }> = {}) {
    const calls: string[] = [];
    const inputs: unknown[] = [];
    const native = fixture({ ...options.nativeOptions, credentialPurposes: [], streamRole: options.streamRole ?? true,
        nativeCredentialService: Boolean(options.onNativeRole),
        ...(options.guest || options.targetExec ? { nativeRoleResults: {
            ...options.nativeOptions?.nativeRoleResults, exec: (options.targetExec ?? guestExec) as never,
        } } : {}),
        async onNativeRole(role, input, context) {
            calls.push(role); inputs.push(input);
            await options.onNativeRole?.(role, input, context);
            if (role === 'putFile') await options.targetPutFile?.(input);
            // A held channel runs until its invocation is aborted (the provider's carrier process).
            if (role === 'stream' && options.holdStream) await new Promise(resolve => context.signal?.addEventListener('abort', resolve, { once: true }));
        } });
    const refuse = async (): Promise<never> => { throw new Error('No credential use in this fixture'); };
    const authority = createManagedProviderOperationAuthority({ materializationBaseDir: '.',
        purposeBindingOwner: createConnectedAccountPurposeBindingOwner({
            store: { read: async () => ({ v: 1, bindings: [] }), update: refuse, subscribe: () => ({ dispose() {} }) },
            selectTarget: refuse, resolveTarget: refuse, materializeAccount: refuse, projectTargetAccounts: refuse, assertTargetAccountMaterializable: refuse,
        }), requestAuthRegistry: createConnectedAccountRequestAuthSubjectRegistry(), resolveRequestAuthHttpPort: () => 43123,
        createRedactionLease: () => ({ add() {}, close() {} }),
    });
    const input: ManagedMachineAcquisitionDriverInput = { token: 'controller-token', serverUrl: 'https://home.example', homeId,
        controller: machine.controller!, credentials: { token: 'controller-token', encryption: null }, managedProviderOperationAuthority: authority,
        runtimeRegistry: native.runtimeRegistry,
        homeTarget: resolveHomeTargetFromDescriptor({ authority: 'current_connection',
            descriptor: { v: 1, homeServerIdentityId: homeId, canonicalServerUrl: 'https://home.example', revision: 1,
                endpoints: [{ kind: 'https', url: 'https://home.example' }] } }),
    };
    return { calls, inputs, native, input };
}

async function installableGuestCliPayload(alpha = false) {
    const root = await mkdtemp(join(tmpdir(), 'bound-session-cli-'));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const guestHome = join(root, 'guest'), payload = join(root, 'payload');
    const version = alpha ? '0.3.0-alpha.218' : '0.3.0-dev';
    const binaryPath = resolveRemoteInstalledFirstPartyBinaryPath({ componentId: 'happier-cli',
        remoteHomeDir: join(guestHome, alpha ? '.happier-alpha' : '.happier'),
        channel: alpha ? 'alpha' : resolveManagedCliReleaseChannelSync({ argv: process.argv, invokedPath: process.argv[1], processEnv: process.env }).label });
    await Promise.all([mkdir(guestHome), mkdir(payload)]);
    await writeFile(join(payload, 'package.json'), JSON.stringify({ version }));
    // The guest executable is an explicit operator fixture. Its self-install
    // delegates to the canonical installation owner, rather than simulating promotion.
    const installer = `import { installVersionedPayload } from ${JSON.stringify(pathToFileURL(createRequire(import.meta.url).resolve('@happier-dev/cli-common/firstPartyRuntime')).href)};
const args=process.argv.slice(1); const value=flag=>args[args.indexOf(flag)+1];
await installVersionedPayload({componentId:value('--component'),channel:value('--channel'),versionId:value('--version'),payloadRoot:value('--payload-root'),processEnv:process.env,selectAsDefaultReleaseChannel:true});`;
    await writeFile(join(payload, 'happier'), `#!/bin/sh
if [ "$1 $2" = 'self __install-payload' ]; then
  [ "$HAPPIER_CLI_SKIP_INSTALL_PAYLOAD_MIGRATION" = '1' ] || exit 92
  ${safeBashSingleQuote(process.execPath)} --conditions=happier-source --import ${safeBashSingleQuote(createRequire(import.meta.url).resolve('tsx'))} --input-type=module -e ${safeBashSingleQuote(installer)} "$@" &&
    printf 'promoted\n' >> "$HOME/cli-promotions"
  exit $?
fi
if [ "$1" = '--version' ]; then printf '%s\n' '${version}'; exit 0; fi
exit 91
`);
    await chmod(join(payload, 'happier'), 0o755);
    vi.stubEnv('HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT', payload);
    vi.stubGlobal('fetch', async () => Response.json({ capabilities: { guestCli: { source: 'home-payload', line: '0.3', channel: 'stable' } } }));
    onTestFinished(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
    return { guestHome, binaryPath, version, guestEnvironment: createLinuxGuestEnvironment(guestHome) };
}

describe('Session-target authority for managed provider channel roles', () => {
    it.each(['manager', 'member', 'same-cli', 'default', 'configuration-changed', 'codec-only',
        'cloud-same-cli', 'cloud-new-cli', 'cloud-stale', 'update-overlap', 'startup-rebuild',
        'lima-first-use', 'lima-ready', 'lima-missing-base', 'lima-stale', 'lima-off', 'lima-failed', 'lima-shutdown',
        'lima-no-manage', 'lima-revision-drift', 'lume-missing-base', 'lume-ambiguous-clone', 'declared-background'] as const)(
      'selects prepared or cold launch through first acquisition (%s)', async scenario => {
        await withConfiguredDaemonTestHome({ prefix: 'first-use-preparation-' }, async () => {
            const cloud = scenario.startsWith('cloud-');
            const lima = scenario.startsWith('lima-');
            const lume = scenario.startsWith('lume-');
            const background = lima || scenario === 'declared-background';
            const overlap = scenario === 'update-overlap';
            const startup = scenario === 'startup-rebuild';
            const nativeFixtureAcquires = background || lume || overlap;
            const detaches = scenario === 'lima-first-use';
            const allowIdentityRead = createDeferred();
            const schedules = startup || overlap || background && scenario !== 'lima-ready' && scenario !== 'lima-off';
            const homeRefusesPrepare = scenario === 'lima-no-manage' || scenario === 'lima-revision-drift';
            const shutdown = new AbortController();
            const prepareStarted = createDeferred();
            const releasePrepare = createDeferred();
            const prepareFinished = createDeferred();
            let observedPrepareAbort = false;
            const warn = schedules ? vi.spyOn(logger, 'warnLocalFile') : undefined;
            if (warn) onTestFinished(() => { warn.mockRestore(); });
            onTestFinished(() => { shutdown.abort(); allowIdentityRead.resolve(); releasePrepare.resolve(); });
            const guest = { target: { os: 'linux', arch: 'x64' }, remoteHomeDir: '/opt/happier' } as const;
            const fixtureManifest = createMachineProvisionerSpecializedPreparationAuthorFixture().manifest;
            const fixtureProvisioners = fixtureManifest.contributes.machineProvisioners;
            if (!fixtureProvisioners) throw new Error('Expected machine provisioners in the authoring fixture');
            const manifest = normalizePluginManifestV2(cloud ? { ...fixtureManifest, contributes: {
                ...fixtureManifest.contributes, machineProvisioners: fixtureProvisioners.map(provisioner => ({
                    ...provisioner, preparation: { ...provisioner.preparation!, cliPayloadDelivery: 'guest-download' },
                })),
            } } : nativeFixtureAcquires ? { ...fixtureManifest,
                id: lima ? 'happier.machine.lima' : lume ? 'happier.machine.lume' : fixtureManifest.id,
                contributes: {
                ...fixtureManifest.contributes, machineProvisioners: fixtureProvisioners.map(entry => ({
                    ...entry, id: lima ? 'lima' : lume ? 'lume' : entry.id, sessionPlacement: { kind: 'controller-local' },
                    ...(background && { preparation: { ...entry.preparation!, defaultOnFirstUse: 'background' } }),
                })),
            } } : fixtureManifest);
            const provisioner = manifest.contributes.machineProvisioners[0]!;
            const provider = { pluginId: manifest.id, localId: provisioner.id };
            const launch = { provider, schemaVersion: 1, name: 'Admitted name', choices: { name: 'local' } };
            const artifact = (name: string) => ({ contributionRef: provider, schemaVersion: 1, value: { launch: { name } } });
            let retainedArtifact = artifact('old-image');
            let preparationInspectCalls = 0;
            const nativeOperationRef = { contributionRef: provider, schemaVersion: 1, value: { claimId: 'native-image' } };
            const acquired: unknown[] = [];
            const h = harness({ nativeOptions: { fixtureManifest: manifest, nativeRoleResults: {
                check: { available: true },
                ...(nativeFixtureAcquires ? {
                    acquire: (body: JsonValue | undefined): JsonValue => {
                        const selected = body as { launch: { name: string } };
                        if (selected.launch.name === 'old-image') {
                            if (scenario === 'lima-missing-base' || scenario === 'lume-missing-base') {
                                return { kind: 'rejected', code: 'prepared_input_unavailable' };
                            }
                            if (scenario === 'lume-ambiguous-clone') return { kind: 'pending', nativeOperationRef };
                        }
                        return { kind: 'bound', resource: { contributionRef: provider, schemaVersion: 1, value: { name: 'new' } } };
                    },
                    bootstrap: { kind: 'native', transport: { contributionRef: provider, schemaVersion: 1 } },
                } : {}),
                options: { base: { launch: launch.choices, nativeFacts: { preparationGuest: guest } },
                    dimensions: { size: [], image: [], location: [], network: [], duration: [] } },
                preparationInspect: (): JsonValue => {
                    preparationInspectCalls++;
                    return { kind: 'ready', artifact: retainedArtifact };
                },
            } }, onNativeRole: async (role, body) => {
                if (role === 'acquire') {
                    if (scenario === 'lima-missing-base' && (body as { launch: { name: string } }).launch.name === 'local') {
                        expect(submittedContent?.v.reviewedFacts?.launch).toEqual(launch);
                    }
                    acquired.push(body);
                    if (!nativeFixtureAcquires) throw new Error('Fixture stops before guest allocation');
                }
            } });
            let builtCliIdentity: string;
            if (cloud) {
                if (scenario === 'cloud-stale') {
                    await installableGuestCliPayload();
                    vi.stubEnv('HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_METADATA', JSON.stringify({
                        root: process.env.HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT, identity: 'a'.repeat(64),
                    }));
                } else {
                    vi.stubEnv('HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT', undefined);
                    vi.stubEnv('HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_METADATA', undefined);
                }
                let archiveDigest: string | undefined = 'b'.repeat(64);
                vi.stubGlobal('fetch', async () => Response.json({
                    homeConnectionDescriptor: { v: 1, revision: 1, homeServerIdentityId: homeId,
                        canonicalServerUrl: h.input.serverUrl, endpoints: [{ kind: 'https', url: h.input.serverUrl }] },
                    capabilities: { guestCli: { source: 'home-payload', line: '0.3', channel: 'stable',
                        ...(archiveDigest === undefined ? {} : {
                            payloads: [{ target: guest.target, sha256: archiveDigest, url: '/v1/runtime/guest-cli/payloads/linux/x64' }],
                        }) } },
                }));
                onTestFinished(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
                const build = await prepareManagedGuestCliBuildInput({ ...guest, homeUrl: h.input.serverUrl, guestDownload: { homeId } });
                builtCliIdentity = build.identity;
                if (scenario === 'cloud-new-cli') archiveDigest = 'c'.repeat(64);
                if (scenario === 'cloud-stale') archiveDigest = undefined;
            } else {
                await installableGuestCliPayload();
                const localPayloadRoot = process.env.HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT!;
                vi.stubEnv('HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_METADATA', JSON.stringify({ root: localPayloadRoot, identity: 'a'.repeat(64) }));
                const currentCli = nativeFixtureAcquires && !overlap || scenario === 'same-cli' || scenario.endsWith('-image');
                builtCliIdentity = `home-payload:${(currentCli ? 'a' : 'b').repeat(64)}`;
            }
            const token = `fixture.${Buffer.from(JSON.stringify({ sub: 'owner', tokenEpoch: 0,
                provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
            const credentials = { token, encryption: null };
            const row = ManagedOpaquePresetMachineV1Schema.parse({ id: 'first-use', homeId, custodianAccountId: 'owner',
                controller: machine.controller, preset: { id: 'first-use-preset', revision: 1, contentEncryptionMode: 'plain' },
                acquisitionMode: 'resource-bound', allocation: 'unsubmitted', creationState: 'active', desired: 'start', desiredWhen: 'now',
                intentRevision: 1, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false });
            const content = { t: 'plain' as const, v: ManagedMachinePresetContentV1Schema.parse({ v: 1, name: 'Admitted name', launch,
                ...(background ? scenario === 'lima-off' ? { preparation: { enabled: false } } : {}
                    : { preparation: { enabled: true, whenHappierUpdates: scenario === 'default' || scenario === 'cloud-new-cli'
                        ? 'update-at-start' : 'rebuild-automatically' } }),
                ...(!background || scenario === 'lima-ready' || scenario === 'lima-missing-base' || scenario === 'lima-stale' || scenario === 'lima-off' ? { prepared: { operationId: 'original-build', status: 'ready', artifact: retainedArtifact, cliBinaryPath: '/prepared/happier',
                    binding: createManagedMachinePresetPreparationBindingV1({ content: { launch: scenario === 'configuration-changed' || scenario === 'cloud-stale' || scenario === 'lima-stale'
                        ? { ...launch, choices: { name: 'other-configuration' } } : launch }, credentialConfigurations: [],
                        machineId: startup || overlap ? machine.controller!.machineId : 'prepare-host', cliIdentity: builtCliIdentity }) } } : {}) }) };
            const concurrentRows = new Map<string, typeof row>();
            let current = row;
            let submittedContent: typeof content | undefined;
            const submittedWarmStarts: unknown[] = [];
            let presetContent = content;
            let presetRevision = 1;
            let prepareCalls = 0;
            const prepareAdmissions: number[] = [];
            const preparedPresetIds: string[] = [];
            let presetReads = 0;
            const operations = createHostActionOperationRuntime({ machineId: machine.controller!.machineId,
                resolveAccountId: async () => 'owner', generateOperationId: () => startup ? `startup-image-${prepareCalls}` : 'new-image-operation' });
            const installationKeys = installationKeyPairFixture();
            const installationId = machine.controller!.installationId;
            const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
                const path = new URL(String(url)).pathname;
                if (path.endsWith('/presets/get')) { presetReads++; return { status: 200, data: { kind: 'found', preset: {
                    id: row.preset.id, homeId, revision: presetRevision, controller: machine.controller, contentEncryptionMode: 'plain',
                    owner: scenario === 'member' ? { kind: 'team', teamId: 'team' } : { kind: 'account', accountId: 'owner' },
                    content: presetContent, recipients: [] } } }; }
                if (path.endsWith('/execution-authorization/verify')) return { status: 200, data: { ok: true } };
                if (path.endsWith('/execution-authorization')) {
                    if (typeof body !== 'object' || body === null || !('envelope' in body)) {
                        throw new Error('Expected the Action authorization request envelope');
                    }
                    const envelope = ExternalActionRequestEnvelopeV1Schema.parse(body.envelope);
                    const { expectedRevision } = envelope.input as { expectedRevision: number };
                    prepareAdmissions.push(expectedRevision);
                    if (scenario === 'lima-revision-drift') presetRevision++;
                    if (scenario === 'member' || scenario === 'lima-no-manage'
                        || startup && (envelope.input as { id: string }).id === 'team-read-only'
                        || expectedRevision !== (startup ? 1 : presetRevision)) {
                        return { status: 403, data: { error: 'credential_scope_denied' } };
                    }
                    return { status: 200, data: { v: 1, token: 'fresh-prepare-root-' + envelope.requestId,
                        installationRecipient: installationRecipientAnswerFixture(installationKeys, installationId), binding: { accountId: 'owner', custodianAccountId: 'owner',
                        authentication: { kind: 'account', tokenEpoch: 0 }, accountEncryptionMode: 'plain', serverIdentityId: homeId,
                        ...machine.controller, actionId: 'machines.presets.prepare', requestId: envelope.requestId,
                        target: envelope.target, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                        presetPreparationAdmission: envelope.input } } };
                }
                if (path === '/v1/actions/machines.presets.prepare') {
                    prepareCalls++;
                    const request = body as { envelope: { requestId: string; input: unknown }; executionAuthorization?: unknown };
                    preparedPresetIds.push((request.envelope.input as { id: string }).id);
                    const build = async (operation: Pick<ActionExecutorContext, 'operationAcceptance' | 'operationOwnerUpdate'>) => {
                        const accepted = { status: 'accepted' as const, operationId: operation.operationAcceptance!.operationId,
                            machineId: machine.controller!.machineId };
                        operation.operationOwnerUpdate?.update({ subjectLabel: content.v.name });
                        operation.operationAcceptance!.accept(accepted);
                        if (schedules) {
                            prepareStarted.resolve();
                            try {
                                if (scenario === 'lima-shutdown') {
                                    const signal = config?.signal as AbortSignal;
                                    if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
                                    observedPrepareAbort = signal.aborted;
                                    return { ok: false as const, errorCode: 'cancelled', error: 'cancelled' };
                                }
                                await releasePrepare.promise;
                                if (scenario === 'lima-failed') return { ok: false as const, errorCode: 'lima_preparation_setup_failed', error: 'setup failed' };
                            } finally { prepareFinished.resolve(); }
                        }
                        retainedArtifact = artifact('new-image');
                        presetContent = { t: 'plain', v: ManagedMachinePresetContentV1Schema.parse({ ...content.v, name: 'Later rename',
                            prepared: { ...content.v.prepared, operationId: accepted.operationId, artifact: retainedArtifact,
                                status: 'ready', cliBinaryPath: '/prepared/happier',
                                binding: createManagedMachinePresetPreparationBindingV1({ content: { launch }, credentialConfigurations: [],
                                    machineId: 'prepare-host', cliIdentity: `home-payload:${'a'.repeat(64)}` }) } }) };
                        presetRevision++;
                        return { ok: true as const, result: accepted };
                    };
                    const result = await operations.observeExecution({ actionId: 'machines.presets.prepare', input: request.envelope.input,
                        actionRequestId: request.envelope.requestId, execute: async operation => {
                            if (!lima && !startup && !overlap) return await build(operation);
                            const authorization = ExternalActionExecutionAuthorizationV1Schema.parse(request.executionAuthorization);
                            const executor = createActionExecutor({
                                actionAutomations: createActionAutomationPortV1({ accountId: authorization.binding.accountId,
                                    seed: async () => ({ v: 1, rows: [] }), settle: async () => {} }),
                                machinePresetPrepare: async ({ context }) => {
                                    const result = await build(context);
                                    if (!result.ok) throw ManagedMachineControllerError.fromActionFailure(result, 'machines.presets.prepare');
                                    return result.result;
                                },
                            });
                            return await executor.execute('machines.presets.prepare', request.envelope.input, {
                                ...operation, surface: 'agent', authority: 'account_automation',
                                actionCaller: { kind: 'host' }, runtimeAccountId: authorization.binding.accountId,
                                externalActionTarget: authorization.binding.target, externalActionExecutionAuthorization: authorization,
                                actionsSettings: normalizeActionsSettingsV1({ v: 1 }),
                            });
                        } });
                    return { status: 200, data: { v: 1, actionId: 'machines.presets.prepare', requestId: request.envelope.requestId, execution: result } };
                }
                if (overlap && typeof body === 'object' && body !== null && 'managedId' in body) {
                    const id = String(body.managedId);
                    const started = concurrentRows.get(id);
                    if (started) {
                        if (path.endsWith('/submit')) {
                            const { presetContent: submittedPreset } = ManagedControllerSubmitInputV1Schema.parse(body);
                            if (submittedPreset?.t !== 'plain') throw new Error('Expected plain preset content in the warm Start submission');
                            submittedWarmStarts.push(ManagedMachinePresetContentV1Schema.parse(submittedPreset.v).preparationExecution);
                            const submitted = { ...started, allocation: 'may-exist' as const };
                            concurrentRows.set(id, submitted);
                            return { status: 200, data: { submitted: true, machine: submitted } };
                        }
                        if (path.endsWith('/report')) concurrentRows.set(id, { ...started, allocation: 'bound' });
                        return { status: 200, data: { machine: concurrentRows.get(id) } };
                    }
                }
                if (nativeFixtureAcquires && path.endsWith('/report')) {
                    const { result, presetContent: reportedContent } = body as { result: { kind: string }; presetContent: typeof content };
                    if (scenario === 'lima-missing-base' && presetRevision === 1 && result.kind === 'bound') {
                        expect(reportedContent.v).not.toHaveProperty('preparationExecution');
                        expect(reportedContent.v.reviewedFacts?.launch).toEqual(launch);
                    }
                    if (result.kind === 'bound') current = ManagedOpaquePresetMachineV1Schema.parse({ ...current, allocation: 'bound' });
                }
                if (path.endsWith('/submit')) {
                    if (scenario === 'lima-missing-base' || scenario === 'lume-missing-base') {
                        const submission = body as { presetContent: typeof content; replacesPresetContentDigest?: string };
                        if (current.allocation === 'may-exist') {
                            expect(submission.replacesPresetContentDigest).toBe(digestManagedControllerPresetContentV1(submittedContent!));
                            expect(submission.presetContent.v).not.toHaveProperty('preparationExecution');
                            expect(submission.presetContent.v.reviewedFacts?.launch).toEqual(launch);
                        }
                        submittedContent = submission.presetContent;
                    }
                    current = { ...current, allocation: 'may-exist' };
                    return { status: 200, data: { submitted: true, machine: current } };
                }
                return { status: 200, data: { machine: current } };
            });
            const get = vi.spyOn(axios, 'get').mockImplementation(async url => {
                const path = new URL(String(url)).pathname;
                if (path === '/v1/account/profile') return { status: 200, data: AccountProfileSchema.parse({ id: 'owner' }) };
                if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture({ settingsVersion: 0 }) };
                if (path === '/v2/account/settings') return { status: 200, data: { content: null, version: 0 } };
                if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
                const publication = { id: machine.controller!.machineId, kind: 'persistent', active: true, revokedAt: null,
                    replacedByMachineId: null, installationId, ...machineRowKeysFixture(installationKeys, installationId),
                    storageMode: 'plain', access: { custodian: { accountId: 'owner', displayName: 'Owner' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' } };
                return { status: 200, data: path === '/v1/machines' ? [publication] : { machine: publication } };
            });
            const request = vi.spyOn(axios, 'request').mockImplementation(async config => {
                if (String(config.method).toUpperCase() === 'POST') return await axios.post(String(config.url), config.data, config);
                return await axios.get(String(config.url), config);
            });
            onTestFinished(() => { request.mockRestore(); post.mockRestore(); get.mockRestore(); });
            const channel = await createRequesterCurrentnessSocketHarness();
            onTestFinished(() => channel.close());
            if (!machine.controller) throw new Error('Expected the fixture controller');
            const acquisition = { selection: { kind: 'preset' as const, homeId, id: row.preset.id, revision: 1 }, controller: machine.controller };
            const originalActionEnvelope = { v: 1 as const, requestId: 'first-use',
                target: { kind: 'machine' as const, machineId: machine.controller!.machineId }, input: acquisition };
            const source = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-acquire-root', binding: {
                accountId: 'owner', custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 0 },
                accountEncryptionMode: 'plain', serverIdentityId: homeId, ...machine.controller, actionId: 'machines.managed.acquire',
                requestId: 'first-use', requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(originalActionEnvelope),
                target: { kind: 'machine', machineId: machine.controller!.machineId } } });
            const base = { authorization: source, serverId: configuration.activeServerId,
                serverIdentityId: homeId, serverHttpBaseUrl: h.input.serverUrl, isCurrent: async () => true };
            const parentInvocation = { surface: 'cli', authority: 'present_user', caller: { kind: 'host' },
                sessionCreationDefaults: { context: {}, authoredChoices: {} } } as const;
            const requester = detaches ? await prepareRequesterAccountActionContext({ ...base,
                authorization: sealExternalActionRequesterAccountContextV1({ authorization: source,
                    credentials: encodeStoredCredentials(credentials), purpose: { kind: 'external_action' }, invocation: parentInvocation,
                    ...installationRecipientFixture(installationKeys, installationId), randomBytes: nacl.randomBytes }),
                purpose: { kind: 'external_action' }, ownCredentials: credentials, ...machine.controller!,
                installationPrivateKey: installationKeys.secretKey, isRetainedCustodyCurrent: async () => true,
                createExecutor: () => createActionExecutor({}),
            }) : await admitRequesterAccountActionContext({ ...base, credentials });
            if (!requester) throw new Error('Expected admitted starter custody');
            onTestFinished(() => requester.dispose());
            const requesterAuthorization = requester.authorization;
            const input = { ...h.input, token, credentials, preparationShutdownSignal: shutdown.signal, externalActionMachineRequestPrivateKey: installationKeys.secretKey,
                waitForActionOperationCompletion: operations.runner.waitForCompletion,
                ...(detaches ? { guestCliFetch: (async (url, init) => {
                    await allowIdentityRead.promise;
                    return await fetch(url, init);
                }) satisfies typeof fetch } : {}) };
            const hydrator = createManagedPresetHydrator(input);
            const acquisitionCustody: { requester?: ReturnType<typeof readRequesterAccountActionContext> } = {};
            const executor = createActionExecutor({
                // The Account automation index is a network boundary; retain real admission with an empty Home index.
                actionAutomations: createActionAutomationPortV1({ accountId: 'owner',
                    seed: async () => ({ v: 1, rows: [] }), settle: async () => {} }),
                managedMachineAction: async ({ context }) => {
                    const selectedRow = concurrentRows.get(context.actionRequestId!) ?? row;
                    const opened = await hydrator.open(selectedRow, { content: background ? presetContent : content, recipients: [] });
                    const options = { requestId: context.actionRequestId!, acquisitionMode: 'resource-bound' as const, freshSession: background, context, signal: context.signal };
                    if (context.operationAcceptance) {
                        acquisitionCustody.requester = readRequesterAccountActionContext(context.externalActionExecutionAuthorization);
                    }
                    await reconcileManagedMachine({ input, options, hydrator, machine: opened, action: 'machines.managed.acquire',
                        client: createManagedMachineControllerClient(input, options, 'machines.managed.acquire', hydrator) });
                    return nativeFixtureAcquires ? { managedId: selectedRow.id } : {};
                },
            });
            const acquire = async (runActionOperation?: ActionExecutorContext['runActionOperation'], requestId = 'first-use') => {
                const requestEnvelope = overlap ? { ...originalActionEnvelope, requestId } : originalActionEnvelope;
                let authorization = scenario === 'codec-only' ? source : requesterAuthorization;
                if (overlap) {
                    concurrentRows.set(requestId, { ...row, id: requestId });
                    const admitted = await admitRequesterAccountActionContext({ ...base, credentials,
                        authorization: { ...source, binding: { ...source.binding, requestId,
                            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(requestEnvelope) } } });
                    if (!admitted) throw new Error('Expected the start’s own requester custody');
                    onTestFinished(() => admitted.dispose());
                    authorization = admitted.authorization;
                }
                current = row;
                submittedContent = undefined;
                return executor.execute('machines.managed.acquire', acquisition, {
                surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, actionRequestId: requestId,
                runtimeAccountId: 'owner', externalActionExecutionAuthorization: authorization,
                operationOwnerUpdate: { update() {} },
                ...(detaches ? { sessionCreationDefaults: parentInvocation.sessionCreationDefaults } : {}),
                signal: new AbortController().signal,
                externalActionTarget: source.binding.target, originalActionEnvelope: requestEnvelope,
                actionsSettings: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { 'machines.managed.acquire': ['cli'] } }),
                ...(runActionOperation ? { runActionOperation } : {}) });
            };
            const originalOpened = await hydrator.open(row, { content, recipients: [] });
            const acquisitionOperations = detaches ? createHostActionOperationRuntime({ machineId: machine.controller!.machineId,
                resolveAccountId: async () => 'owner', generateOperationId: () => 'cold-acquisition' }) : undefined;
            if (startup) {
                const { rebuildManagedPresetsAfterUpdate } = await import('./presetPreparationRebuild');
                const preset = { id: 'one', homeId, revision: 1, owner: { kind: 'account' as const, accountId: 'owner' },
                    contentEncryptionMode: 'plain' as const, controller: machine.controller, content, recipients: [] };
                const rebuilding = rebuildManagedPresetsAfterUpdate({
                    credentials, accountId: 'owner', installationId: machine.controller.installationId, homeId,
                    machineId: machine.controller.machineId, serverId: configuration.activeServerId, serverUrl: input.serverUrl,
                    signal: shutdown.signal, readMachine: async () => null, waitForCompletion: operations.runner.waitForCompletion,
                    list: async () => ({ kind: 'listed', presets: [
                        preset,
                        { ...preset, id: 'archived', archivedAt: 1 },
                        { ...preset, id: 'at-start', content: { ...content, v: {
                            ...content.v, preparation: { enabled: true, whenHappierUpdates: 'update-at-start' },
                        } } },
                        { ...preset, id: 'disabled', content: { ...content, v: { ...content.v, preparation: { enabled: false } } } },
                        { ...preset, id: 'team-read-only', owner: { kind: 'team' as const, teamId: 'team' } },
                        { ...preset, id: 'two' },
                    ] }),
                });
                await Promise.race([prepareStarted.promise, rebuilding.then(() => {
                    throw new Error('Online builder settled without starting Prepare: ' + JSON.stringify({ prepareAdmissions, warnings: warn?.mock.calls }));
                })]);
                try {
                    expect(preparedPresetIds).toEqual(['one']);
                    expect(acquired).toHaveLength(0);
                } finally {
                    releasePrepare.resolve();
                }
                await rebuilding;
                expect(preparedPresetIds).toEqual(['one', 'two']);
                expect(prepareAdmissions).toHaveLength(3);
                expect(warn?.mock.calls.filter(([, details]) =>
                    (details as { presetId?: string } | undefined)?.presetId === 'team-read-only')).toEqual([]);
                return;
            }
            if (overlap) {
                const starts = Promise.all([acquire(undefined, 'first-use-one'), acquire(undefined, 'first-use-two')]);
                try {
                    await vi.waitFor(() => expect(acquired).toHaveLength(2), { timeout: 8000 });
                    await vi.waitFor(() => expect(prepareCalls, JSON.stringify(warn?.mock.calls)).toBe(1));
                    await prepareStarted.promise;
                    const outcomes = await starts;
                    expect(outcomes.every(start => start.ok), JSON.stringify(outcomes)).toBe(true);
                    expect(acquired).toEqual(['old-image', 'old-image'].map(name => expect.objectContaining({ launch: { name } })));
                    expect(submittedWarmStarts).toEqual([1, 2].map(() => expect.objectContaining({ updateCli: true })));
                    expect(prepareCalls).toBe(1);
                } finally {
                    releasePrepare.resolve();
                }
                await prepareFinished.promise;
                return;
            }
            const result = await acquire(acquisitionOperations?.runActionOperation);
            expect(preparationInspectCalls).toBe(0);
            if (detaches) {
                // A fresh Session's Acquire operation can settle while the CLI supplier is in flight.
                expect(acquisitionCustody.requester?.savedSecretOperationContext.readSnapshot()).toBeNull();
                await expect(acquisitionCustody.requester?.retainForOperation?.()).rejects.toMatchObject({
                    name: 'Error', code: 'requester_account_context_unavailable',
                });
                expect(prepareAdmissions).toHaveLength(0);
                allowIdentityRead.resolve();
            }
            if (lume) {
                expect(result.ok, JSON.stringify(result)).toBe(scenario === 'lume-missing-base');
                const launches = scenario === 'lume-missing-base' ? ['old-image', 'local'] : ['old-image'];
                expect(acquired).toEqual(launches.map(name => expect.objectContaining({ launch: { name } })));
                expect(preparationInspectCalls).toBe(0);
                return;
            }
            if (background) {
                expect(result.ok, JSON.stringify(result)).toBe(true);
                const launchAttempts = scenario === 'lima-missing-base' ? ['old-image', 'local']
                    : [scenario === 'lima-ready' ? 'old-image' : 'local'];
                expect(acquired).toEqual(launchAttempts.map(name => expect.objectContaining({ launch: { name } })));
                if (!schedules) {
                    expect(prepareAdmissions).toHaveLength(0);
                    return;
                }
                if (homeRefusesPrepare) {
                    await vi.waitFor(() => expect(prepareAdmissions, JSON.stringify(warn?.mock.calls)).toEqual([1]));
                    expect(prepareCalls).toBe(0);
                    return;
                }
                await vi.waitFor(() => expect(prepareCalls, JSON.stringify({ prepareAdmissions, warnings: warn?.mock.calls })).toBe(1));
                await Promise.race([prepareStarted.promise, operations.runner.waitForCompletion({
                    accountId: 'owner', machineId: machine.controller!.machineId,
                }, 'new-image-operation').then(snapshot => {
                    throw new Error('Prepare settled before native admission: ' + JSON.stringify(snapshot));
                })]);
                expect((await acquire()).ok).toBe(true);
                expect(acquired.at(-1)).toMatchObject({ launch: { name: 'local' } });
                expect(prepareCalls).toBe(1);
                if (scenario === 'lima-shutdown') shutdown.abort();
                else releasePrepare.resolve();
                await prepareFinished.promise;
                if (scenario === 'lima-shutdown') expect(observedPrepareAbort).toBe(true);
                else await vi.waitFor(() => expect(operations.store.list({
                    accountId: 'owner', machineId: machine.controller!.machineId,
                }).items).toContainEqual(expect.objectContaining({
                    actionId: 'machines.presets.prepare', title: 'Prepare Machine preset: Admitted name',
                    state: scenario === 'lima-failed' ? 'failed' : 'succeeded',
                })));
                if (scenario === 'lima-failed') {
                    await vi.waitFor(() => expect(warn).toHaveBeenCalledWith(
                        '[managed-preset.background-prepare] Failed',
                        { presetId: row.preset.id, code: 'lima_preparation_setup_failed',
                            phase: 'execute_prepare', errorClass: 'ManagedMachineControllerError' },
                    ));
                    expect((await acquire()).ok).toBe(true);
                    expect(acquired[2]).toMatchObject({ launch: { name: 'local' } });
                    expect(prepareCalls).toBe(1);
                }
                if (scenario === 'lima-first-use' || scenario === 'lima-stale' || scenario === 'lima-missing-base') {
                    await vi.waitFor(() => expect(presetRevision).toBe(2));
                    expect((await acquire()).ok).toBe(true);
                    expect(acquired.at(-1)).toMatchObject({ launch: { name: 'new-image' } });
                }
                return;
            }
            expect(acquired, JSON.stringify(result)).toHaveLength(1);
            expect(prepareCalls).toBe(0);
            expect(prepareAdmissions).toHaveLength(0);
            expect(presetReads).toBe(0);
            expect(acquired).toMatchObject([{ managedId: row.id, launch: {
                name: scenario === 'configuration-changed' || scenario === 'cloud-stale' ? 'local' : 'old-image',
            } }]);
            expect(hydrator.readPresetDefinition(originalOpened)?.name).toBe('Admitted name');
            expect(hydrator.readPresetDefinition(originalOpened)?.preparationExecution?.updateCli).toBe(
                scenario === 'manager' || scenario === 'member' || scenario === 'default'
                    || scenario === 'codec-only' || scenario === 'cloud-new-cli' ? true : undefined);
        });
    });
    it.each([false, true])('uses the author digest for a cold source without preparation guest metadata (Prepare %s)', async enabled => {
        const acquired: unknown[] = [];
        const h = harness({ onNativeRole: async (role, body) => {
            if (role === 'acquire') { acquired.push(body); throw new Error('Fixture stops before allocation'); }
        } });
        let row = ManagedOpaquePresetMachineV1Schema.parse({ id: machine.id, homeId, custodianAccountId: 'owner',
            controller: machine.controller, preset: { id: 'preset', revision: 1, contentEncryptionMode: 'plain' },
            acquisitionMode: 'resource-bound', allocation: 'unsubmitted', creationState: 'active',
            desired: 'start', desiredWhen: 'now', intentRevision: 1,
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false });
        const digest = 'a'.repeat(64);
        const content = { t: 'plain' as const, v: ManagedMachinePresetContentV1Schema.parse({ v: 1, name: 'Reviewed source',
            preparation: { enabled }, launch: machine.launch,
            authorEffectReview: { kind: 'devcontainer', reviewedEffectDigest: digest, effects: [] } }) };
        const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
        const input = { ...h.input, token, credentials: { token, encryption: null } };
        const hydrator = createManagedPresetHydrator(input);
        const opened = await hydrator.open(row, { content, recipients: [] });
        const options = { requestId: 'cold-source', acquisitionMode: 'resource-bound' as const,
            context: { operationOwnerUpdate: { update() {} } } };
        const post = vi.spyOn(axios, 'post').mockImplementation(async url => {
            if (String(url).endsWith('/submit')) {
                row = ManagedOpaquePresetMachineV1Schema.parse({ ...row, allocation: 'may-exist' });
                return { status: 200, data: { submitted: true, machine: row } };
            }
            return { status: 200, data: { machine: row } };
        });
        onTestFinished(() => post.mockRestore());
        await expect(reconcileManagedMachine({ input, options, hydrator, machine: opened,
            action: 'machines.managed.acquire', client: createManagedMachineControllerClient(input, options, 'machines.managed.acquire', hydrator) })).rejects.toThrow();
        expect(acquired).toEqual([{ managedId: machine.id, launch: machine.launch!.choices, reviewedEffectDigest: digest }]);
    });

    it('admits transport preparation and channel roles for the Session\'s own target while the Session is current', async () => {
        const h = harness();
        const session = new AbortController();
        const invocation = createManagedNativeInvocation({ input: h.input, options: { requestId: 'session-target:s1' }, machine,
            action: 'session.spawn_new', sessionTarget: { sessionId: 's1', lifetime: session.signal } }, () => machine);
        expect(await invocation.invoke('exec', { resource: own, argv: ['uname', '-m'] })).toEqual(roleResult('exec'));
        expect(await invocation.invoke('putFile', { resource: own, guestPath: '/h', bytesBase64: '' })).toEqual(roleResult('put-file'));
        expect(await invocation.invoke('stream', { resource: own, argv: ['holder', 'attach'] })).toEqual(roleResult('stream'));
        expect(await invocation.invoke('bootstrap', { resource: own })).toEqual(roleResult('bootstrap'));
        expect(h.calls).toEqual(['exec', 'putFile', 'stream', 'bootstrap']);

        // Least privilege: lifecycle and creation roles, and exec that would start a daemon, are refused before native IO.
        for (const role of ['power', 'destroy', 'acquire', 'rebuild', 'resize'] as const) {
            await expect(invocation.invoke(role, { resource: own })).rejects.toMatchObject({ code: 'native_intent_unsupported' });
        }
        await expect(invocation.invoke('exec', { resource: own, argv: ['true'], processConfig: { environment: { HOME: '/h', HAPPIER_HOME_DIR: '/h/.happier' },
            detachedDaemonStartArgv: ['happier', 'daemon', 'start'] } })).rejects.toMatchObject({ code: 'native_intent_unsupported' });
        expect(h.calls).toEqual(['exec', 'putFile', 'stream', 'bootstrap']);

        // Bound to the Session's lifetime: once it ends, the authority is gone.
        session.abort();
        await expect(invocation.invoke('stream', { resource: own, argv: ['holder', 'attach'] })).rejects.toBeTruthy();
        expect(h.calls).toEqual(['exec', 'putFile', 'stream', 'bootstrap']);
    });

    it('is the only extra authority: without it the same call has no admission', () => {
        const h = harness();
        expect(() => createManagedNativeInvocation({ input: h.input, options: { requestId: 'no-authority' }, machine,
            action: 'session.spawn_new' } as never, () => machine)).toThrow(expect.objectContaining({ code: 'admission_unavailable' }));
    });

    it('refuses a target controlled by another Machine', () => {
        const h = harness();
        const elsewhere = { ...machine, controller: { machineId: 'controller-2', installationId: 'installation-2' } };
        expect(() => createManagedNativeInvocation({ input: h.input, options: { requestId: 'session-target:s1' }, machine: elsewhere,
            action: 'session.spawn_new', sessionTarget: { sessionId: 's1', lifetime: new AbortController().signal } }, () => elsewhere))
            .toThrow(expect.objectContaining({ code: 'admission_unavailable' }));
    });

    it('binds the authority to the row\'s own guest: another resource is refused before native IO', async () => {
        const h = harness();
        const invocation = createManagedNativeInvocation({ input: h.input, options: { requestId: 'session-target:s1' }, machine,
            action: 'session.spawn_new', sessionTarget: { sessionId: 's1', lifetime: new AbortController().signal } }, () => machine);
        for (const [role, body] of [['exec', { resource: { guest: 'b' }, argv: ['true'] }], ['putFile', { resource: { guest: 'b' }, guestPath: '/h', bytesBase64: '' }],
            ['stream', { resource: { guest: 'b' }, argv: ['holder', 'attach'] }], ['stream', { argv: ['holder', 'attach'] }],
            ['bootstrap', { resource: { guest: 'b' } }]] as const) {
            await expect(invocation.invoke(role, body)).rejects.toMatchObject({ code: 'admission_unavailable' });
        }
        expect(h.calls).toEqual([]);
    });

    it('never wakes a stopped target: exec and putFile carry allowWake false', async () => {
        const h = harness();
        const invocation = createManagedNativeInvocation({ input: h.input, options: { requestId: 'session-target:s1' }, machine,
            action: 'session.spawn_new', sessionTarget: { sessionId: 's1', lifetime: new AbortController().signal } }, () => machine);
        await invocation.invoke('exec', { resource: own, argv: ['true'] });
        await invocation.invoke('putFile', { resource: own, guestPath: '/h', bytesBase64: '' });
        expect(h.inputs).toEqual([expect.objectContaining({ allowWake: false }), expect.objectContaining({ allowWake: false })]);
    });

    it('ends a running channel when the Session ends', async () => {
        const h = harness({ holdStream: true });
        const session = new AbortController();
        const invocation = createManagedNativeInvocation({ input: h.input, options: { requestId: 'session-target:s1' }, machine,
            action: 'session.spawn_new', sessionTarget: { sessionId: 's1', lifetime: session.signal } }, () => machine);
        const channel = invocation.invoke('stream', { resource: own, argv: ['holder', 'attach'] });
        const settled = channel.then(() => 'settled', () => 'settled');
        await expect.poll(() => h.calls).toEqual(['stream']);
        session.abort();
        await expect(settled).resolves.toBe('settled');
    });

    it('serves finite calls while the Session\'s Agent channel stays open (each call is its own provider operation)', async () => {
        // A placed Session holds its Agent's holder channel for its whole life; the Session-end cleanup, a second
        // Agent's holder start and the Files/Git channel all run next to it through the same authority.
        const h = harness({ holdStream: true });
        const session = new AbortController();
        const invocation = createManagedNativeInvocation({ input: h.input, options: { requestId: 'session-target:s1' }, machine,
            action: 'session.spawn_new', sessionTarget: { sessionId: 's1', lifetime: session.signal } }, () => machine);
        const agentChannel = invocation.invoke('stream', { resource: own, argv: ['holder', 'attach'] }).then(() => 'settled', () => 'settled');
        await expect.poll(() => h.calls).toEqual(['stream']);
        await expect(invocation.invoke('exec', { resource: own, argv: ['rm', '-rf', '/g/.happier/sessions/s1'] })).resolves.toEqual(roleResult('exec'));
        const filesChannel = invocation.invoke('stream', { resource: own, argv: ['holder', 'attach', '--ops'] }).then(() => 'settled', () => 'settled');
        await expect.poll(() => h.calls).toEqual(['stream', 'exec', 'stream']);
        session.abort();
        await expect(Promise.all([agentChannel, filesChannel])).resolves.toEqual(['settled', 'settled']);
    });

    it('ends when the row stops being this Session\'s target (rebuilt, unbound or deleted)', async () => {
        const h = harness();
        let current = machine;
        const invocation = createManagedNativeInvocation({ input: h.input, options: { requestId: 'session-target:s1' }, machine,
            action: 'session.spawn_new', sessionTarget: { sessionId: 's1', lifetime: new AbortController().signal } }, () => current);
        for (const changed of [{ ...machine, resource: { ...machine.resource!, value: { guest: 'rebuilt' } } },
            { ...machine, controller: { ...machine.controller!, installationId: 'installation-2' } },
            { ...machine, desired: 'delete' as const }]) {
            current = changed;
            await expect(invocation.invoke('exec', { resource: own, argv: ['true'] })).rejects.toMatchObject({ code: 'admission_unavailable' });
        }
        expect(h.calls).toEqual([]);
    });
});

describe('Session placement on a managed target (driver)', () => {
    const holder = { version: 'v1', resolveArtifacts: async () => ({ holder: { bytes: new Uint8Array([1]), sha256: 'a'.repeat(64) },
        helper: { bytes: new Uint8Array([2]), sha256: 'b'.repeat(64) } }) };

    it.skipIf(process.platform === 'win32' || process.getuid?.() === 0).each([
        { channel: undefined, stateDir: '.happier' },
        { channel: 'alpha', stateDir: '.happier-alpha' },
    ] as const)(
        'places, executes and opens the holder as the dedicated guest user on a Project attach ($stateDir)', async ({ channel, stateDir }) => {
            const root = await mkdtemp(join(tmpdir(), 'dedicated-project-holder-'));
            const bootstrapHome = join(root, 'happier-bootstrap');
            const dedicatedHome = join(root, 'happier');
            const tools = join(root, 'bin');
            const lifetime = new AbortController();
            const restricted = join(bootstrapHome, '.happier');
            onTestFinished(async () => {
                lifetime.abort();
                await chmod(restricted, 0o700);
                await rm(root, { recursive: true, force: true });
            });
            await Promise.all([mkdir(bootstrapHome), mkdir(dedicatedHome), mkdir(tools)]);
            await mkdir(restricted, { mode: 0o000 });
            // Emulate the guest's passwd and privileged user switch at the process boundary.
            const guestTools = {
                id: 'if [ "$2" = happier ]; then echo 2000; else echo 1000; fi',
                getent: `printf '%s\\n' 'happier:x:2000:2000::${dedicatedHome}:/bin/sh'`,
                sudo: '[ "$1" = -n ] && [ "$2" = -- ] || exit 99; shift 2; exec "$@"',
                runuser: '[ "$1" = -u ] && [ "$2" = happier ] && [ "$3" = -- ] || exit 99; shift 3; exec "$@"',
            };
            await Promise.all(Object.entries(guestTools).map(([name, script]) =>
                writeFile(join(tools, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 })));
            const env = { PATH: `${tools}:/usr/bin:/bin`, HOME: bootstrapHome, USER: 'happier-bootstrap' };
            const h = harness({ targetExec: async body => {
                const { argv, inputBase64 } = body as { argv: string[]; inputBase64?: string };
                const child = promisify(execFile)('/bin/sh', argv.slice(1), { env, cwd: root });
                child.child.stdin?.on('error', () => {});
                child.child.stdin?.end(inputBase64 ? Buffer.from(inputBase64, 'base64') : undefined);
                const result = await child.then(value => ({ ...value, status: 0 }), (error: unknown) => {
                    if (!error || typeof error !== 'object' || !('code' in error) || typeof error.code !== 'number'
                        || !('stdout' in error) || typeof error.stdout !== 'string'
                        || !('stderr' in error) || typeof error.stderr !== 'string') throw error;
                    return { status: error.code, stdout: error.stdout, stderr: error.stderr };
                });
                return { ...guestExec(body), termination: { observed: { kind: 'exit', exitCode: result.status },
                    requestedBy: { kind: 'none' } }, stdoutBase64: Buffer.from(result.stdout).toString('base64'),
                    stderrBase64: Buffer.from(result.stderr).toString('base64') };
            }, targetPutFile: async body => {
                const { guestPath, bytesBase64 } = body as { guestPath: string; bytesBase64: string };
                if (guestPath.startsWith(`${dedicatedHome}/`)) throw new Error('Lima bootstrap cannot write in the dedicated home');
                await writeFile(guestPath, Buffer.from(bytesBase64, 'base64'));
            }, nativeOptions: {
                nativeCommandArgs: [],
                nativeRoleResults: { bootstrap: roleResult('bootstrap'), putFile: roleResult('put-file') },
                hostServiceAdapters: { exec: {
                    resolveExecutable: async () => ({ command: '/usr/bin/env', args: [], env }),
                    resolvePath: async () => root,
                } },
            }, async onNativeRole(role, input, context) {
                if (role !== 'stream') return;
                const { argv } = input as { argv: string[] };
                const channel = await context.services.exec.spawn({ executable: { kind: 'systemTool', id: 'fixture-node' }, args: argv },
                    { outputDelivery: 'invocation', signal: context.signal });
                try { await channel.waitForExit(); }
                finally { await channel.dispose(); }
            } });
            const artifact = (bytes: Buffer) => ({ bytes, sha256: createHash('sha256').update(bytes).digest('hex') });
            const holderArtifact = artifact(Buffer.from('#!/bin/sh\nprintf "%s:%s:%s\\n" "$USER" "$HOME" "$HAPPIER_HOME_DIR"\n'));
            const helperArtifact = artifact(Buffer.from([0, 0xff, 13, 10]));
            const row = ManagedMachineFullV1Schema.parse({ ...machine, bootstrapInstalled: true,
                ...(channel ? { guestCli: { source: 'public-release', line: '0.3', channel } } : {}),
                enrollmentIdentity: { kind: 'dedicatedDaemonUser', username: 'happier', serviceMode: 'user',
                    role: 'server', adminAccessAtCreation: 'none' } });
            const driver = createManagedMachineAcquisitionDriver({ ...h.input, readTargetCurrent: async () => ({ machine: row, admitted: true }) });
            const target = await driver.openProjectWorkspaceTarget({
                workspace: { ...syncWorkspace, rootPath: dedicatedHome }, requesterAccountId: 'owner', lifetime: lifetime.signal,
                holder: { version: holder.version, resolveArtifacts: async () => ({ holder: holderArtifact, helper: helperArtifact }) },
            });
            const placed = join(dedicatedHome, '.happier', 'holder');
            expect(target).toMatchObject({ home: dedicatedHome, holderPath: join(placed, holder.version, 'happier-session-holder'),
                helperPath: join(placed, holder.version, 'happier-process-custody'), socketDirectory: join(placed, 'run') });
            expect(await readFile(target.helperPath!)).toEqual(helperArtifact.bytes);
            expect((await stat(target.socketDirectory!)).mode & 0o777).toBe(0o700);
            const identity = `happier:${dedicatedHome}:${join(dedicatedHome, stateDir)}\n`;
            expect(await target.exec(`exec ${safeBashSingleQuote(target.holderPath!)}`, lifetime.signal)).toMatchObject({ status: 0, stdout: identity });
            const holderChannel = target.openChannel([target.holderPath!], lifetime.signal);
            holderChannel.end();
            const chunks = [];
            for await (const chunk of holderChannel) chunks.push(Buffer.from(chunk));
            expect(Buffer.concat(chunks).toString()).toBe(identity);
        },
    );

    it.each([
        { name: 'returns a confirmed guest exit with alpha daemon state', alpha: true, termination: { observed: { kind: 'exit', exitCode: 7 }, requestedBy: { kind: 'none' } },
            result: { ok: true, result: { exitCode: 7, stdout: 'guest output', stderr: 'guest error', stdoutTruncated: true, stderrTruncated: false } } },
        { name: 'keeps a stopped transport uncertain', alpha: false, termination: { observed: { kind: 'signal', signal: 'SIGTERM' }, requestedBy: { kind: 'abort' } },
            result: { ok: false, errorCode: 'action_outcome_unknown' } },
    ] as const)('$name through the finite managed command Action executor without starting a guest daemon', async ({ alpha, termination, result: expected }) => {
        const h = harness({ targetExec: async () => ({
            termination,
            stdoutBase64: Buffer.from('guest output').toString('base64'),
            stderrBase64: Buffer.from('guest error').toString('base64'),
            stdoutTruncated: true, stderrTruncated: false,
        }) });
        const row = alpha ? ManagedMachineFullV1Schema.parse({ ...machine,
            guestCli: { source: 'public-release', line: '0.3', channel: 'alpha' },
            enrollmentIdentity: { kind: 'dedicatedDaemonUser', username: 'happier', serviceMode: 'user',
                role: 'server', adminAccessAtCreation: 'none' },
        }) : machine;
        const driver = createManagedMachineAcquisitionDriver({ ...h.input,
            readPolicyCurrent: async () => row,
        });
        const executor = createActionExecutor({ managedMachineAction: async ({ actionId, input, context, signal }) =>
            driver.execute(actionId, input, { requestId: 'run-on-retained-target', context, signal }) });
        const target = { kind: 'machine' as const, machineId: machine.controller!.machineId };
        const reference = { homeId, managedId: machine.id };
        const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'original-exec-admission', binding: {
            accountId: 'owner', custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 0 }, accountEncryptionMode: 'plain',
            serverIdentityId: homeId, actionId: MANAGED_EXEC_ACTION_ID_V1, requestId: 'run-on-retained-target',
            machineId: target.machineId, installationId: machine.controller!.installationId, target,
            managedAdmission: { actionId: MANAGED_EXEC_ACTION_ID_V1, input: reference }, requestEnvelopeDigest: 'a'.repeat(43),
        } });
        const result = await executor.execute(MANAGED_EXEC_ACTION_ID_V1, { ...reference, argv: ['printf', '%s', 'literal $HOME'] }, {
            surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, actionRequestId: 'run-on-retained-target',
            bypassApprovals: true, signal: new AbortController().signal,
            externalActionExecutionAuthorization: authorization, externalActionTarget: target, externalActionContinuation: true,
            machineAdmission: { actorAccountId: 'owner', custodianAccountId: 'owner', machineId: target.machineId,
                installationId: authorization.binding.installationId, role: 'use', encryptionMode: 'plain' },
        });
        expect(result, JSON.stringify(result)).toMatchObject(expected);
        expect(h.calls).toEqual(['exec']);
        expect(h.inputs).toEqual([expect.objectContaining({ resource: own, argv: ['sh', '-s'], allowWake: false, timeoutMs: null })]);
        const script = Buffer.from((h.inputs[0] as { inputBase64: string }).inputBase64, 'base64').toString('utf8');
        if (alpha) expect(script).toContain('HAPPIER_HOME_DIR="$happier_home/.happier-alpha"');
        else expect(script).toBe("exec 'printf' '%s' 'literal $HOME'\n");
    });

    it.each([
        { name: 'created container', created: true, identity: { kind: 'guestProcess', role: 'sandbox' }, sandbox: '1' },
        { name: 'created VM', created: true, identity: { kind: 'dedicatedDaemonUser', username: 'happier', serviceMode: 'user',
            role: 'server', adminAccessAtCreation: 'none' }, sandbox: '1' },
        { name: 'personal native root Machine', created: false, identity: { kind: 'existingUser', role: 'personal' }, sandbox: undefined },
        { name: 'adopted root SSH host', created: false, identity: { kind: 'existingUser', role: 'adopted' }, sandbox: undefined },
        { name: 'guest without creation provenance', created: false, identity: { kind: 'guestProcess', role: 'sandbox' }, sandbox: undefined },
    ] as const)('marks only Happier-created targets sandboxed for Agent launches ($name)', async scenario => {
        const h = harness({ guest: true });
        const row = ManagedMachineFullV1Schema.parse({ ...machine, bootstrapInstalled: true, enrollmentIdentity: scenario.identity,
            resource: { ...machine.resource, ...(scenario.created ? { origin: 'created' } : {}) } });
        const lifetime = new AbortController();
        onTestFinished(() => lifetime.abort());
        const driver = createManagedMachineAcquisitionDriver({ ...h.input, readTargetCurrent: async () => ({ machine: row, admitted: true }) });
        const target = await driver.openSessionTarget({ managedId: row.id, sessionId: 'root-permission-policy',
            requesterAccountId: 'owner', lifetime: lifetime.signal, holder });
        const launch = await deliverSessionTargetLaunch({ target, sessionKey: 'root-permission-policy',
            // A host assertion cannot turn an adopted target into a sandbox.
            runnerEnvironment: { IS_SANDBOX: '1' }, materializedRoot: null, requestAuthMaterializedRoot: null,
            agentCommand: null, agent: null, workspace: { hostRoot: '/host/workspace', targetRoot: '/workspace' },
            onSessionEnd() {} });
        expect(launch.env.IS_SANDBOX).toBe(scenario.sandbox);
    });

    const syncWorkspace = { v: 2 as const, kind: 'managed' as const, id: 'native-workspace', serverId: homeId,
        managedId: machine.id, controller: machine.controller!, rootPath: '/home/u/workspace', createdAtMs: 0 };

    function projectPanelReads(ref: typeof syncWorkspace, lifetime: AbortController, driver: ReturnType<typeof createManagedMachineAcquisitionDriver>) {
        const workspace = workspaceAddressFromRefV2(ref);
        if (workspace.kind !== 'managed') throw new Error('Expected a managed workspace');
        const admission = createFilesystemEffectAdmission({ resolveHomeServerIdentityId: async () => homeId,
            resolveWorkspaceTarget: resolveSessionTargetWorkspace,
            restoreManagedWorkspaceTarget: requested => ensureAcceptedManagedWorkspaceTarget({ workspace: requested,
                requesterAccountId: 'owner', openTarget: request => driver.openProjectWorkspaceTarget({ ...request, holder }),
                signal: lifetime.signal }) });
        const context: RpcHandlerContext = { signal: lifetime.signal, callerAuthority: 'present_user',
            machineAdmission: { ...ref.controller, actorAccountId: 'owner', custodianAccountId: 'owner',
                role: 'manage', encryptionMode: 'plain' }, verifyMachineAdmissionCurrent: async () => true };
        const files = createDirectoryRpcActionExecutor({ workingDirectory: '/controller', accessPolicy: { kind: 'osUser' },
            getAdditionalAllowedReadDirs: () => [], getAdditionalAllowedWriteDirs: () => [],
            limits: { listMaxEntries: 100, treeMaxDepth: 3, treeMaxNodes: 100 } });
        const list = { workspace, rootPath: workspace.rootPath, path: workspace.rootPath };
        const readFiles = async () => runWithWorkspaceSourceDemand(await admission.selectWorkspaceSource(context, list), () =>
            files.execute('daemon.filesystem.listDirectory', list, { surface: 'rpc', authority: 'present_user' }));

        const registration = createGitScmBackendRuntimeRegistration();
        const registry = createScmBackendRegistry([createRegisteredScmBackendAdapter({
            definition: { id: 'git', kind: 'git' }, qualifiedId: 'happier.scm.git/git',
            executableDefinition: registration.runtime!, registration,
            scmCommandRunner: createHostScmCommandRunner({ isCurrent: () => true }),
            hostingProviderRuntimeServices: createHostScmHostingProviderRuntimeServices({ contributes: {}, scmHostingProvidersById: new Map() }),
        })]);
        const handlers = new Map<string, RpcHandler>();
        registerScmHandlers({ registerHandler: (method, handler) => { handlers.set(method, handler); } }, workspace.rootPath, {
            registry, machineId: ref.controller.machineId,
            selectWorkspaceSource: admission.selectWorkspaceSource, admitWorkspaceSource: admission.rpc,
        });
        const readStatus = () => handlers.get(RPC_METHODS.SCM_STATUS_SNAPSHOT)!({ v: 1, kind: 'targeted_action_rpc',
            target: workspace, input: { cwd: workspace.rootPath } }, context);
        const readWatch = () => handlers.get(RPC_METHODS.SCM_WORKSPACE_WATCH)!({ directory: workspace.rootPath, workspace }, context);
        return { readFiles, readStatus, readWatch, admit: () => admission.selectWorkspaceSource(context, list) };
    }

    it('reports a stopped provider through the admitted Project Files and Git reads', async () => {
        let providerPower: 'running' | 'stopped' = 'running';
        const h = harness({ guest: true, onNativeRole: async role => {
            if ((role === 'bootstrap' || role === 'stream') && providerPower === 'stopped') {
                throw new PluginError({ code: 'managed_power_required' });
            }
        } });
        const lifetime = new AbortController();
        onTestFinished(() => lifetime.abort());
        const row = ManagedMachineFullV1Schema.parse({ ...machine, bootstrapInstalled: true });
        const posts = vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { observed: true } });
        onTestFinished(() => posts.mockRestore());
        const keys = installationKeyPairFixture();
        const driver = createManagedMachineAcquisitionDriver({ ...h.input,
            externalActionMachineRequestPrivateKey: keys.secretKey,
            readTargetCurrent: async (_id, request) => ({ machine: row, admitted: request.requesterAccountId === 'owner' }) });
        const { readFiles, readStatus, readWatch, admit } = projectPanelReads(syncWorkspace, lifetime, driver);
        providerPower = 'stopped';
        await expect.soft(readFiles()).rejects.toMatchObject({ rpcErrorCode: 'managed_power_required' });
        await expect.soft(readStatus()).rejects.toMatchObject({ rpcErrorCode: 'managed_power_required' });

        providerPower = 'running';
        await admit();
        providerPower = 'stopped';
        const filesResult = await readFiles();
        const status = await readStatus();
        const watch = await readWatch();
        expect({ filesResult, status, watch }).toMatchObject({
            filesResult: { ok: true, result: { success: false, errorCode: 'managed_power_required' } },
            status: { success: false, errorCode: 'BACKEND_UNAVAILABLE', actionErrorCode: 'managed_power_required' },
            watch: { status: 'unavailable', reason: { code: 'managed_power_required' } },
        });
        expect(h.calls.filter(role => role === 'stream')).toHaveLength(3);
        expect(posts).toHaveBeenCalledWith(
            expect.stringContaining('/v1/machines/managed/controller/observe-stopped'),
            expect.objectContaining({ managedId: row.id, homeId: row.homeId, expectedIntentRevision: row.intentRevision }),
            expect.anything(),
        );
    });

    it('keeps the Home’s suspended observation when Project Files require power', async () => {
        const h = harness({ guest: true, onNativeRole: async role => {
            if (role === 'bootstrap' || role === 'stream') throw new PluginError({ code: 'managed_power_required' });
        } });
        const lifetime = new AbortController();
        onTestFinished(() => lifetime.abort());
        const row = ManagedMachineFullV1Schema.parse({ ...machine, bootstrapInstalled: true,
            observation: { observedAt: 1, availability: 'present', power: 'suspended', storage: 'retained' } });
        const posts = vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { observed: true } });
        onTestFinished(() => posts.mockRestore());
        const driver = createManagedMachineAcquisitionDriver({ ...h.input,
            externalActionMachineRequestPrivateKey: installationKeyPairFixture().secretKey,
            readTargetCurrent: async () => ({ machine: row, admitted: true }) });
        const workspace = { ...syncWorkspace, id: 'suspended-project-workspace' };
        await expect(projectPanelReads(workspace, lifetime, driver).readFiles())
            .rejects.toMatchObject({ rpcErrorCode: 'managed_power_required' });
        expect(posts.mock.calls.filter(([url]) => url.endsWith('/controller/observe-stopped'))).toHaveLength(0);
    });

    const localHolder = resolveSessionHolderExecutablePath();
    const localCustody = resolveProcessCustodySupportExecutable('linux');
    it.skipIf(process.platform !== 'linux' || !localHolder || !localCustody)(
        'recovers Project Files and Git when their first reads overlap on controller reconnect', async () => {
            const guestHome = await mkdtemp(join(tmpdir(), 'managed-project-reconnect-'));
            const rootPath = join(guestHome, 'repo');
            const holderDirectory = join(guestHome, '.happier', 'holder', holder.version);
            const lifetime = new AbortController();
            onTestFinished(async () => { lifetime.abort(); await rm(guestHome, { recursive: true, force: true }); });
            await mkdir(rootPath);
            await mkdir(holderDirectory, { recursive: true });
            await symlink(localCustody!, join(holderDirectory, 'happier-process-custody'));
            const git = (...args: string[]) => promisify(execFile)('git', args, { cwd: rootPath });
            await git('init', '-q', '--initial-branch=reconnected');
            await git('-c', 'user.name=Guest', '-c', 'user.email=guest@example.test', 'commit', '--allow-empty', '-qm', 'Initial');
            await writeFile(join(rootPath, 'guest-only.txt'), 'Guest contents');
            const firstBootstrap = Promise.withResolvers<void>();
            const secondBootstrap = Promise.withResolvers<void>();
            const releaseFirstBootstrap = Promise.withResolvers<void>();
            let opening = 0;
            let online = false;
            const h = harness({
                nativeOptions: {
                    nativeCommandArgs: [],
                    nativeRoleResults: { bootstrap: roleResult('bootstrap'), exec: guestExec },
                    hostServiceAdapters: { exec: {
                        resolveExecutable: async () => ({ command: localHolder!, args: [], env: { PATH: process.env.PATH! } }),
                        resolvePath: async () => { throw new Error('The provider starts the guest holder without a host cwd'); },
                    } },
                },
                onNativeRole: async (role, input, context) => {
                    if (role === 'bootstrap') {
                        if (++opening === 1) {
                            firstBootstrap.resolve();
                            await releaseFirstBootstrap.promise;
                        } else {
                            secondBootstrap.resolve();
                        }
                    }
                    if (role === 'stream') {
                        const { argv } = input as { argv: string[] };
                        const channel = await context.services.exec.spawn({ executable: { kind: 'systemTool', id: 'fixture-node' }, args: argv.slice(1) },
                            { outputDelivery: 'invocation', signal: context.signal });
                        try { await channel.waitForExit(); }
                        finally { await channel.dispose(); }
                    }
                },
            });
            const row = ManagedMachineFullV1Schema.parse({ ...machine, bootstrapInstalled: true,
                workspaceAttachment: { os: 'linux', arch: process.arch, home: guestHome } });
            const driver = createManagedMachineAcquisitionDriver({ ...h.input,
                readTargetCurrent: async (_id, request) => {
                    if (!online) throw new ManagedMachineControllerError('target_unavailable');
                    return { machine: row, admitted: request.requesterAccountId === 'owner' };
                },
            });
            const { readFiles, readStatus } = projectPanelReads({ ...syncWorkspace, rootPath }, lifetime, driver);
            await expect(readFiles()).rejects.toMatchObject({ rpcErrorCode: 'target_unavailable' });
            await expect(readStatus()).rejects.toMatchObject({ rpcErrorCode: 'target_unavailable' });

            online = true;
            const files = readFiles();
            const firstRead = await Promise.race([firstBootstrap.promise.then(() => 'bootstrap'), files.then(() => 'settled')]);
            expect(firstRead).toBe('bootstrap');
            const status = readStatus();
            const outcomes = Promise.allSettled([files, status]);
            try { await Promise.race([secondBootstrap.promise, status.catch(() => undefined)]); }
            finally { releaseFirstBootstrap.resolve(); }
            const [filesResult, gitResult] = await outcomes;
            expect.soft(filesResult, JSON.stringify(filesResult)).toMatchObject({ status: 'fulfilled', value: { ok: true, result: { success: true,
                entries: expect.arrayContaining([expect.objectContaining({ name: 'guest-only.txt' })]) } } });
            expect(gitResult, gitResult.status === 'rejected' ? String(gitResult.reason) : JSON.stringify(gitResult.value)).toMatchObject({
                status: 'fulfilled',
                value: { success: true, snapshot: {
                    branch: { head: 'reconnected' },
                    entries: expect.arrayContaining([expect.objectContaining({ path: 'guest-only.txt' })]),
                } },
            });
        },
    );

    it('refuses the other requester at Workflow admission before a guest bootstrap or file effect', async () => {
        const h = harness({ guest: true, holdStream: true });
        const row = ManagedMachineFullV1Schema.parse({ ...machine, bootstrapInstalled: true });
        const requesterIds: string[] = [];
        const driver = createManagedMachineAcquisitionDriver({
            ...h.input,
            readTargetCurrent: async (_id, target) => {
                requesterIds.push(target.requesterAccountId);
                return { machine: row, admitted: target.requesterAccountId === 'owner' };
            },
        });
        const pathIsDirectory = vi.fn(async () => true);
        const workspace = workspaceAddressFromRefV2(syncWorkspace);
        if (workspace.kind !== 'managed') throw new Error('Expected the managed workspace fixture');
        const prepared = await prepareWorkflowAcceptedWorkspaceTarget({
            projectTarget: { machineId: syncWorkspace.controller.machineId, directory: syncWorkspace.rootPath,
                sessionPlacement: { kind: 'in_place', workspace } },
            definition: { version: 1, inputs: [], defaults: {}, blocks: [] },
            currentServerId: homeId, accountId: 'someone-else',
            resolveWorkspaceRef: () => syncWorkspace,
            restoreManagedWorkspaceSource: (workspace, signal) => ensureAcceptedManagedWorkspaceTarget({
                workspace, signal, requesterAccountId: 'someone-else',
                openTarget: request => driver.openProjectWorkspaceTarget({ ...request, holder }),
            }),
            pathIsDirectory,
        });
        expect(prepared).toEqual({ ok: false, code: 'workspace_unavailable' });
        expect(requesterIds).toEqual(['someone-else']);
        expect(h.calls).toEqual([]);
        expect(pathIsDirectory).not.toHaveBeenCalled();
    });

    it('admits a Project target under the Account custodian and revokes its channels on a managed-row push', async () => {
        const h = harness({ guest: true, holdStream: true });
        const lifetime = new AbortController();
        onTestFinished(() => lifetime.abort());
        let row = ManagedMachineFullV1Schema.parse({ ...machine, bootstrapInstalled: true });
        let reads = 0;
        let listener: Parameters<NonNullable<ManagedMachineAcquisitionDriverInput['subscribeManagedMachineChanges']>>[0] | undefined;
        const driver = createManagedMachineAcquisitionDriver({ ...h.input, readTargetCurrent: async (_id, target) => { reads++; return { machine: row, admitted: target.requesterAccountId === 'owner' }; },
            subscribeManagedMachineChanges: next => { listener = next; return () => { listener = undefined; }; } });
        const request = { workspace: syncWorkspace, requesterAccountId: 'owner', lifetime: lifetime.signal, holder };
        await expect(driver.openProjectWorkspaceTarget({ ...request, workspace: { ...syncWorkspace,
            controller: { ...syncWorkspace.controller, installationId: 'other-installation' } } }))
            .rejects.toMatchObject({ code: 'admission_unavailable' });
        expect(reads).toBe(0);
        await expect(driver.openProjectWorkspaceTarget({ ...request, requesterAccountId: 'someone-else' }))
            .rejects.toMatchObject({ code: 'managed_target_access_unavailable' });
        expect(h.calls).toEqual([]);
        const target = await driver.openProjectWorkspaceTarget(request);
        const first = target.openChannel(['holder', 'workspace'], lifetime.signal);
        const closed = new Promise(resolve => first.once('close', resolve));
        first.resume();
        await expect.poll(() => h.calls.includes('stream')).toBe(true);
        expect(reads).toBe(2);
        await listener?.({ kind: 'managed', managedIds: ['unrelated'] });
        expect(reads).toBe(2);
        row = { ...row, desired: 'delete' };
        await listener?.({ kind: 'managed', managedIds: [row.id] });
        await closed;
        expect(reads).toBe(3);
        expect(target.lifetime.aborted).toBe(true);
        expect(h.calls.every(role => ['bootstrap', 'exec', 'putFile', 'stream'].includes(role))).toBe(true);
    });

    it.skipIf(process.platform !== 'linux').each([
        'same placement', 'resource', 'guest home', 'guest user', 'holder digest', 'helper digest',
        'restart', 'lifecycle intent', 'ended Session', 'guest file changed',
    ] as const)('opens Sync holder under independent admission after Session delivery (%s)', async change => {
        const root = await mkdtemp(join(tmpdir(), 'sync-target-holder-'));
        let guestHome = join(root, 'guest');
        await mkdir(guestHome);
        const bootId = join(root, 'boot-id');
        await writeFile(bootId, '11223344-1122-1122-1122-112233445566\n');
        const bins = join(root, 'bin');
        await mkdir(bins);
        await writeFile(join(bins, 'id'), '#!/bin/sh\nif [ "$1" = "-un" ] && [ -n "$TEST_GUEST_USER" ]; then echo "$TEST_GUEST_USER"; else exec /usr/bin/id "$@"; fi\n', { mode: 0o755 });
        let guestUser = '';
        const session = new AbortController();
        const lifetime = new AbortController();
        onTestFinished(async () => { session.abort(); lifetime.abort(); await rm(root, { recursive: true, force: true }); });
        const guestCommands: string[] = [];
        let abortSessionOnNextGuestExec = false;
        const h = harness({ onNativeRole: async (role, _body, context) => {
            if (role !== 'exec' || !abortSessionOnNextGuestExec) return;
            abortSessionOnNextGuestExec = false;
            session.abort();
            expect(context.signal?.aborted).toBe(false);
        }, targetExec: async body => {
            const request = body as { argv: string[]; inputBase64?: string };
            const command = request.argv[2]!;
            guestCommands.push(command);
            const child = promisify(execFile)('/bin/sh', ['-c', command.replaceAll('/proc/sys/kernel/random/boot_id', safeBashSingleQuote(bootId))], {
                cwd: guestHome, env: { ...process.env, HOME: guestHome, PATH: `${bins}:/usr/bin:/bin`, TEST_GUEST_USER: guestUser },
            });
            child.child.stdin?.on('error', () => {});
            child.child.stdin?.end(request.inputBase64 ? Buffer.from(request.inputBase64, 'base64') : '');
            const result = await child.then(result => ({ ...result, status: 0 }), (error: unknown) => {
                if (!error || typeof error !== 'object' || !('code' in error) || typeof error.code !== 'number'
                    || !('stdout' in error) || typeof error.stdout !== 'string'
                    || !('stderr' in error) || typeof error.stderr !== 'string') throw error;
                return { status: error.code, stdout: error.stdout, stderr: error.stderr };
            });
            return { ...guestExec(body), termination: { observed: { kind: 'exit' as const, exitCode: result.status },
                requestedBy: { kind: 'none' as const } }, stdoutBase64: Buffer.from(result.stdout).toString('base64'),
                stderrBase64: Buffer.from(result.stderr).toString('base64') };
        }, targetPutFile: async body => {
            const request = body as { guestPath: string; bytesBase64: string };
            await writeFile(request.guestPath, Buffer.from(request.bytesBase64, 'base64'));
        } });
        const artifact = (contents: string) => ({ bytes: Buffer.from(contents), sha256: createHash('sha256').update(contents).digest('hex') });
        let artifacts = { holder: artifact('fixture native holder'), helper: artifact('fixture filesystem helper') };
        let row = ManagedMachineFullV1Schema.parse({ ...machine, bootstrapInstalled: true });
        const admissions: Parameters<NonNullable<ManagedMachineAcquisitionDriverInput['readTargetCurrent']>>[1][] = [];
        // The daemon opens one bound driver (and provider lease) per request.
        const placements: NonNullable<Parameters<typeof createManagedMachineAcquisitionDriver>[1]> = new Map();
        const openDriver = () => createManagedMachineAcquisitionDriver({ ...h.input, readTargetCurrent: async (_id, requester) => {
            admissions.push(requester);
            return { machine: row, admitted: requester.requesterAccountId !== 'denied' };
        } }, placements);
        const holder = { version: 'sync-v1', resolveArtifacts: async () => artifacts };
        const first = await openDriver().openSessionTarget({ managedId: row.id, sessionId: 'session', committedSessionId: 'session',
            requesterAccountId: 'owner', lifetime: session.signal, holder });
        expect(h.calls.filter(role => role === 'putFile')).toHaveLength(2);
        const request = { managedId: row.id, relationshipId: 'account-sync', requesterAccountId: 'project-requester',
            workspace: { ...syncWorkspace, rootPath: join(guestHome, 'workspace') }, lifetime: lifetime.signal,
            holder };
        h.calls.length = 0;
        guestCommands.length = 0;
        await expect(openDriver().openWorkspaceSyncTarget({ ...request, requesterAccountId: 'denied' }))
            .rejects.toMatchObject({ code: 'managed_target_access_unavailable' });
        expect(h.calls).toEqual([]);
        if (change === 'resource') row = { ...row, resource: { ...row.resource!, value: { guest: 'b' } } };
        if (change === 'guest home') { guestHome = join(root, 'other-home'); await mkdir(guestHome); }
        if (change === 'guest user') guestUser = 'other-guest';
        if (change === 'holder digest') artifacts = { ...artifacts, holder: artifact('changed holder') };
        if (change === 'helper digest') artifacts = { ...artifacts, helper: artifact('changed helper') };
        if (change === 'restart') await writeFile(bootId, 'aabbccdd-aabb-aabb-aabb-aabbccddeeff\n');
        if (change === 'lifecycle intent') row = { ...row, intentRevision: row.intentRevision + 1 };
        if (change === 'ended Session') session.abort();
        if (change === 'guest file changed') await writeFile(first.holderPath!, Buffer.from('tampered native files'));

        abortSessionOnNextGuestExec = change === 'same placement';
        const target = await openDriver().openWorkspaceSyncTarget(request);
        const holderPath = join(guestHome, '.happier', 'holder', holder.version, 'happier-session-holder');
        const helperPath = join(guestHome, '.happier', 'holder', holder.version, 'happier-process-custody');
        expect(target).toMatchObject({ holderPath, helperPath, home: guestHome });
        expect(await readFile(holderPath)).toEqual(artifacts.holder.bytes);
        expect(await readFile(helperPath)).toEqual(artifacts.helper.bytes);
        expect(guestCommands.filter(command => command.startsWith('uname -s'))).toHaveLength(change === 'same placement' ? 0 : 1);
        expect(guestCommands.filter(command => command.includes('sha256sum')).length).toBe(change === 'same placement' ? 0
            : ['guest home', 'holder digest', 'helper digest', 'guest file changed'].includes(change) ? 2 : 1);
        expect(h.calls.filter(role => role === 'putFile')).toHaveLength(change === 'guest home' ? 2
            : ['holder digest', 'helper digest', 'guest file changed'].includes(change) ? 1 : 0);
        if (change === 'same placement') expect(h.calls).toEqual(['bootstrap', 'exec']);
        expect(admissions).toEqual([
            { requesterAccountId: 'owner', committedSessionId: 'session', includePresetContent: true },
            { requesterAccountId: 'denied', includePresetContent: true },
            { requesterAccountId: 'project-requester', includePresetContent: true },
        ]);
        session.abort();
        await expect(first.exec('true', lifetime.signal)).rejects.toMatchObject({ code: 'intent_changed' });
        await expect(target.exec('true', lifetime.signal)).resolves.toMatchObject({ status: 0 });
        lifetime.abort();
        await expect(target.exec('true', new AbortController().signal)).rejects.toMatchObject({ code: 'intent_changed' });
    });

    it.skipIf(process.platform === 'win32').each(['reuse', 'required update', 'failed install', 'refused report', 'alpha Home'] as const)(
      'settles verified Workspace Sync CLI installs across independent target admissions (%s)', async scenario => {
        const alpha = scenario === 'alpha Home';
        const { guestHome, binaryPath, guestEnvironment, version } = await installableGuestCliPayload(alpha);
        if (alpha) {
            await mkdir(join(guestHome, '.happier'));
            await writeFile(join(guestHome, '.happier', 'stable-data'), 'stable');
        }
        const lifetime = new AbortController();
        onTestFinished(() => lifetime.abort());
        const timing = vi.spyOn(logger, 'infoFile');
        onTestFinished(() => { timing.mockRestore(); });
        let failDelivery = scenario === 'failed install';
        const h = harness({
            targetExec: async body => {
                const request = body as { argv: string[]; inputBase64?: string };
                if (request.argv[2]!.includes('uname -s')) {
                    return { ...guestExec(body), stdoutBase64: Buffer.from(`Linux\naarch64\n${guestHome}\n`).toString('base64') };
                }
                const shell = promisify(execFile)(request.argv[0]!, request.argv.slice(1), {
                    cwd: guestHome, env: { ...process.env, ...guestEnvironment },
                });
                shell.child.stdin?.on('error', () => {});
                shell.child.stdin?.end(request.inputBase64 ? Buffer.from(request.inputBase64, 'base64') : undefined);
                const { stdout } = await shell;
                return { ...guestExec(body), stdoutBase64: Buffer.from(stdout).toString('base64') };
            },
            targetPutFile: async body => {
                if (failDelivery) throw Object.assign(new Error('Guest archive delivery failed'), { code: 'guest_transfer_failed' });
                const request = body as { guestPath: string; bytesBase64: string };
                await writeFile(request.guestPath, Buffer.from(request.bytesBase64, 'base64'));
            },
        });
        const launch = machine.launch!;
        const provisioner = h.native.manifest.contributes.machineProvisioners[0]!;
        const updateCli = scenario === 'required update';
        const presetContent = scenario === 'reuse' || updateCli || alpha ? {
            content: { t: 'plain' as const, v: ManagedMachinePresetContentV1Schema.parse({
                v: 1, name: launch.name, launch,
                nativeResult: { kind: 'bound', resource: machine.resource },
                ...(updateCli ? { preparationExecution: { launch, binaryPath, updateCli },
                    reviewedFacts: { launch, provisioner, optionStatus: 'current', prerequisites: [], billing: provisioner.billing,
                        retentionCapabilities: provisioner.retention, retention: machine.retention, wakeOnAcceptedMessage: false } } : {}),
            }) }, recipients: [],
        } : undefined;
        let retained: ManagedMachineV1 = presetContent
            ? ManagedOpaquePresetMachineV1Schema.parse({ ...machine,
                preset: { id: 'preset', revision: 1, contentEncryptionMode: 'plain' },
                launch: undefined, resource: undefined, enrollmentIdentity: undefined, acquisitionMode: 'resource-bound',
                ...(alpha ? { guestCli: { source: 'home-payload', line: '0.3', channel: 'alpha' } } : {}),
                ...(updateCli ? { bootstrapInstalled: true } : {}) })
            : machine;
        const keys = installationKeyPairFixture();
        const admits: string[] = [];
        const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
            expect(url).toBe(`https://home.example${MANAGED_CONTROLLER_WORKSPACE_CLI_REPORT_PATH_V1}`);
            expect(body).toEqual({ homeId, managedId: machine.id,
                requesterAccountId: admits.at(-1) });
            expect(decodeManagedPolicyProofV1(String(config?.headers?.[MANAGED_POLICY_PROOF_HEADER]))).toMatchObject({
                purpose: { kind: 'workspace-cli-installed' }, payload: { managedPolicy: {
                    controller: machine.controller, expectedIntentRevision: machine.intentRevision,
                } },
            });
            if (scenario === 'refused report') return { status: 403, data: { code: 'permission_denied' } };
            retained = { ...retained, bootstrapInstalled: true };
            return { status: 200, data: { installed: true } };
        });
        onTestFinished(() => post.mockRestore());
        const open = async (relationshipId: string, requesterAccountId: string) => {
            const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
            const driver = createManagedMachineAcquisitionDriver({ ...h.input, token, credentials: { token, encryption: null },
                externalActionMachineRequestPrivateKey: keys.secretKey,
                readTargetCurrent: async (_id, requester) => {
                    admits.push(requester.requesterAccountId);
                    return { machine: retained, admitted: requester.requesterAccountId !== 'stranger', presetContent };
                } });
            return await driver.openWorkspaceSyncTarget({ managedId: machine.id, relationshipId,
                requesterAccountId, workspace: { ...syncWorkspace, rootPath: join(guestHome, 'source') }, lifetime: lifetime.signal });
        };
        const target = await open('project-copy', 'sync-requester');
        if (failDelivery) {
            await expect(target.ensureWorkspaceRuntime()).rejects.toBeInstanceOf(Error);
            expect(retained.bootstrapInstalled).toBeUndefined();
            expect(post).not.toHaveBeenCalled();
            failDelivery = false;
        }
        const installed = await target.ensureWorkspaceRuntime();
        if (alpha) {
            expect(installed.binaryPath).toBe(binaryPath);
            expect(await readFile(join(guestHome, '.happier', 'stable-data'), 'utf8')).toBe('stable');
        }
        expect(await readFile(binaryPath, 'utf8')).toContain('self __install-payload');
        // The same positional shell invocation as the native workspace worker.
        await expect(promisify(execFile)('/bin/sh', ['-c', 'cd "$1" && exec "$2" --version',
            'workspace-sync', guestHome, installed.binaryPath], { env: { ...process.env, HOME: guestHome } }))
            .resolves.toMatchObject({ stdout: version + '\n' });
        await expect(open('denied-copy', 'stranger')).rejects.toMatchObject({ code: 'managed_target_access_unavailable' });
        const next = await open('another-copy', 'owner');
        await expect(next.ensureWorkspaceRuntime()).resolves.toEqual(installed);
        const promotions = (await readFile(join(guestHome, 'cli-promotions'), 'utf8')).trim().split('\n').length;
        expect(promotions).toBe(scenario === 'required update' || scenario === 'refused report' ? 2 : 1);
        expect(retained.bootstrapInstalled).toBe(scenario === 'refused report' ? undefined : true);
        expect(post).toHaveBeenCalledTimes(scenario === 'required update' ? 0 : scenario === 'refused report' ? 2 : 1);
        expect(admits).toEqual(['sync-requester', 'stranger', 'owner']);
        expect(timing.mock.calls.flatMap(([label, fields]) =>
            label === '[Session launch] Phase timing' && (fields as { phase?: string })?.phase === 'post_install_home_report' ? [fields] : [],
        )).toEqual((scenario === 'required update' ? [] : scenario === 'refused report'
            ? ['project-copy', 'another-copy'] : ['project-copy']).map(operationId => ({
            phase: 'post_install_home_report', operationId, managedId: machine.id,
            status: scenario === 'refused report' ? 'failed' : 'completed',
            startedAtMs: expect.any(Number), durationMs: expect.any(Number),
        })));
    });

    it('keeps Account sync open after its creating Session ends, until the relationship ends', async () => {
        const h = harness({ guest: true, holdStream: true });
        const session = new AbortController(), relationship = new AbortController();
        onTestFinished(() => { session.abort(); relationship.abort(); });
        const row = ManagedMachineFullV1Schema.parse({ ...machine, bootstrapInstalled: true });
        let reads = 0;
        const driver = createManagedMachineAcquisitionDriver({ ...h.input, readTargetCurrent: async () => { reads++; return { machine: row, admitted: true }; } });
        const sessionTarget = await driver.openSessionTarget({ managedId: row.id, sessionId: 'origin-session',
            requesterAccountId: 'owner', lifetime: session.signal, holder });
        const target = await driver.openWorkspaceSyncTarget({ managedId: row.id, relationshipId: 'account-sync',
            requesterAccountId: 'owner', workspace: syncWorkspace, lifetime: relationship.signal });
        const channel = target.openChannel(['happier', 'workspace', 'channel'], relationship.signal);
        const closed = new Promise(resolve => channel.once('close', resolve));
        channel.resume();
        await expect.poll(() => h.calls.includes('stream')).toBe(true);
        session.abort();
        await expect(sessionTarget.exec('true', relationship.signal)).rejects.toMatchObject({ code: 'intent_changed' });
        await expect(target.exec('true', relationship.signal)).resolves.toMatchObject({ status: 0 });
        await expect(target.ensureWorkspaceRuntime()).resolves.toMatchObject({ binaryPath: expect.any(String) });
        expect(channel.destroyed).toBe(false);
        expect(reads).toBe(2); // One admission per lifetime, no reads per native effect.
        expect(h.calls.every(role => ['bootstrap', 'exec', 'stream'].includes(role))).toBe(true);
        expect(h.inputs.filter(body => typeof body === 'object' && body !== null && 'processConfig' in body)).toEqual([]);
        relationship.abort();
        await closed;
        await expect(target.exec('true', new AbortController().signal)).rejects.toMatchObject({ code: 'intent_changed' });
        expect(reads).toBe(2);
        // Reconnect uses the retained Account relationship, with no live Session or holder.
        const reconnect = new AbortController();
        onTestFinished(() => reconnect.abort());
        await expect(driver.openWorkspaceSyncTarget({ managedId: row.id, relationshipId: 'account-sync',
            requesterAccountId: 'owner', workspace: syncWorkspace, lifetime: reconnect.signal })).resolves.toMatchObject({ id: target.id });
    });

    it.each(['home', 'machine', 'installation', 'account', 'managed'] as const)('refuses a sync target outside the admitted %s scope before native IO', async mismatch => {
        const h = harness({ guest: true });
        const driver = createManagedMachineAcquisitionDriver({ ...h.input, readTargetCurrent: async () => ({ machine, admitted: mismatch !== 'account' }) });
        const workspace = { ...syncWorkspace,
            ...(mismatch === 'home' ? { serverId: 'other-home' } : {}),
            ...(mismatch === 'managed' ? { managedId: 'other-target' } : {}),
            controller: { ...syncWorkspace.controller,
                ...(mismatch === 'machine' ? { machineId: 'other-machine' } : {}),
                ...(mismatch === 'installation' ? { installationId: 'other-installation' } : {}) } };
        await expect(driver.openWorkspaceSyncTarget({ managedId: machine.id, relationshipId: 'account-sync',
            requesterAccountId: mismatch === 'account' ? 'other-account' : 'owner', workspace,
            lifetime: new AbortController().signal })).rejects.toMatchObject({
                code: mismatch === 'account' ? 'managed_target_access_unavailable' : 'admission_unavailable' });
        expect(h.calls).toEqual([]);
    });

    it('opens the existing guest CLI for native workspace operations without enrolling a Machine', async () => {
        const h = harness({ guest: true });
        const row = ManagedMachineFullV1Schema.parse({ ...machine, bootstrapInstalled: true });
        const driver = createManagedMachineAcquisitionDriver({ ...h.input, readTargetCurrent: async () => ({ machine: row, admitted: true }) });
        const target = await driver.openSessionTarget({ managedId: row.id, sessionId: 'workspace-session',
            requesterAccountId: 'owner', lifetime: new AbortController().signal, holder });
        const opened = await target.ensureWorkspaceRuntime();
        expect(opened.binaryPath).toBe(resolveRemoteInstalledFirstPartyBinaryPath({ componentId: 'happier-cli',
            remoteHomeDir: '/home/u/.happier', channel: resolveManagedCliReleaseChannelSync({
                argv: process.argv, invokedPath: process.argv[1], processEnv: process.env }).label }));
        expect(row.enrolledMachineId).toBeUndefined();
    });

    it('publishes native SSH bootstrap trust on the original Session launch operation before network observation', async () => {
        const root = await mkdtemp(join(tmpdir(), 'session-bootstrap-trust-'));
        vi.stubEnv('HAPPIER_HOME_DIR', root); reloadConfiguration();
        onTestFinished(async () => { vi.unstubAllEnvs(); reloadConfiguration(); await rm(root, { recursive: true, force: true }); });
        trustBoundary.stopScan = true;
        onTestFinished(() => { trustBoundary.stopScan = false; });
        const updates: unknown[] = [];
        const h = harness({ onNativeRole: async (role, _input, context) => {
            if (role === 'bootstrap') await context.services.machineProvisioners.establishSshHostTrust({
                kind: 'ssh', address: '192.0.2.7', user: 'guest',
            });
        } });
        const driver = createManagedMachineAcquisitionDriver({ ...h.input, readTargetCurrent: async () => ({ machine, admitted: true }) });
        await expect(driver.openSessionTarget({ managedId: machine.id, sessionId: 'session',
            requesterAccountId: 'owner', lifetime: new AbortController().signal, holder,
            operation: { actionRequestId: 'startup-operation', signal: new AbortController().signal,
                operationProgress: { update() {} }, operationOwnerUpdate: { update(value) { updates.push(value); } } },
        })).rejects.toBeTruthy();
        expect(updates).toContainEqual(expect.objectContaining({ domainRef: expect.objectContaining({
            kind: 'managedMachine', id: machine.id, bootstrapTask: expect.objectContaining({ taskKind: 'remote.ssh.bootstrapMachine.v1' }),
        }) }));
        expect(h.calls).toEqual(['bootstrap']);
    });

    it.each(['absent', 'empty', 'succeeded', 'skipped'] as const)('starts through the relay on a loopback-only Home without CLI installation when Setup is %s', async state => {
        const h = harness({ guest: true });
        const row = ManagedMachineFullV1Schema.parse({ ...machine, acquisitionMode: 'resource-bound',
            preset: { id: 'preset', revision: 1, contentEncryptionMode: 'plain' },
            ...(state === 'absent' ? {} : { machineSetup: state === 'empty'
                ? { setup: { items: [], scripts: [{ body: '' }] }, state: 'pending' }
                : { setup: { scripts: [{ body: 'already-satisfied' }] }, state } }) });
        const fetch = vi.fn(async () => { throw new Error('Full CLI supplier must not be used'); });
        vi.stubGlobal('fetch', fetch);
        const post = vi.spyOn(axios, 'post').mockRejectedValue(new Error('No installation report without installation'));
        onTestFinished(() => { vi.unstubAllGlobals(); post.mockRestore(); });
        const driver = createManagedMachineAcquisitionDriver({ ...h.input, readTargetCurrent: async () => ({ machine: row, admitted: true }),
            homeTarget: resolveHomeTargetFromDescriptor({ authority: 'current_connection', descriptor: {
                v: 1, homeServerIdentityId: homeId, canonicalServerUrl: 'http://controller.localhost:3033', revision: 1,
                endpoints: [{ kind: 'https', url: 'http://controller.localhost:3033' }],
            } }),
        });
        await expect(driver.openSessionTarget({ managedId: row.id, sessionId: 'holder-nonce', committedSessionId: 'committed-session',
            requesterAccountId: 'owner', lifetime: new AbortController().signal, holder,
            operation: { actionRequestId: 'startup-operation', signal: new AbortController().signal,
                operationProgress: { update() {} }, operationOwnerUpdate: { update() {} } },
        })).resolves.toMatchObject({ id: `managed:${row.id}` });
        expect(fetch).not.toHaveBeenCalled();
        expect(post).not.toHaveBeenCalled();
        expect(row.bootstrapInstalled).toBeUndefined();
    });

    it.skipIf(process.platform === 'win32')('replaces the bundled CLI for a selected warm image even without deferred Setup or enrollment', async () => {
        const timing = vi.spyOn(logger, 'infoFile');
        onTestFinished(() => timing.mockRestore());
        const { guestHome, binaryPath, guestEnvironment } = await installableGuestCliPayload();
        await mkdir(join(binaryPath, '..'), { recursive: true });
        await writeFile(binaryPath, '#!/bin/sh\n# old-prepared-cli\nprintf \'%s\\n\' \'0.3.0-alpha.1\'\n');
        await chmod(binaryPath, 0o755);
        const h = harness({ targetExec: async body => {
            const request = body as { argv: string[]; inputBase64?: string };
            if (request.argv[2]!.includes('uname -s')) return { ...guestExec(body), stdoutBase64: Buffer.from(`Linux\naarch64\n${guestHome}\n`).toString('base64') };
            if (request.argv[2]!.includes('sha256sum') && request.argv[2]!.includes('happier-session-holder')) return guestExec(body);
            const child = promisify(execFile)('/bin/sh', ['-c', request.argv[2]!], { cwd: guestHome, env: { ...process.env, ...guestEnvironment } });
            child.child.stdin?.on('error', () => {});
            child.child.stdin?.end(request.inputBase64 ? Buffer.from(request.inputBase64, 'base64') : '');
            const result = await child;
            return { ...guestExec(body), stdoutBase64: Buffer.from(result.stdout).toString('base64') };
        }, targetPutFile: async body => {
            const request = body as { guestPath: string; bytesBase64: string };
            await writeFile(request.guestPath, Buffer.from(request.bytesBase64, 'base64'));
        } });
        const provisioner = h.native.manifest.contributes.machineProvisioners[0]!;
        let row = ManagedOpaquePresetMachineV1Schema.parse({ id: machine.id, homeId, custodianAccountId: 'owner',
            controller: machine.controller, preset: { id: 'preset', revision: 1, contentEncryptionMode: 'plain' },
            acquisitionMode: 'resource-bound', bootstrapInstalled: true, allocation: 'bound', creationState: 'active',
            desired: 'start', desiredWhen: 'now', intentRevision: 3, retention: machine.retention, wakeOnAcceptedMessage: false });
        const launch = machine.launch!;
        const content = { t: 'plain' as const, v: ManagedMachinePresetContentV1Schema.parse({ v: 1, name: 'Prepared target', launch,
            preparationExecution: { launch, binaryPath, updateCli: true },
            reviewedFacts: { launch, provisioner, optionStatus: 'current', prerequisites: [], billing: provisioner.billing,
                retentionCapabilities: provisioner.retention, retention: row.retention, wakeOnAcceptedMessage: false },
            nativeResult: { kind: 'bound', resource: machine.resource } }) };
        const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
        const reports: unknown[] = [];
        const post = vi.spyOn(axios, 'post').mockImplementation(async (url, wire) => {
            if (String(url).endsWith('/context')) return { status: 200, data: { machine: row,
                presetContent: { content, recipients: [] }, requestId: 'creation' } };
            expect(String(url)).toBe('https://home.example/v1/machines/setup/report');
            const body = decodeExternalActionHttpBodyV1(wire)?.body ?? wire;
            reports.push(body);
            row = ManagedOpaquePresetMachineV1Schema.parse({ ...row, bootstrapInstalled: true });
            return { status: 200, data: { machine: row } };
        });
        onTestFinished(() => post.mockRestore());
        const driver = createManagedMachineAcquisitionDriver({ ...h.input, token, credentials: { token, encryption: null },
            readTargetCurrent: async () => ({ machine: row, admitted: true, presetContent: { content, recipients: [] } }) });
        const target = await driver.openSessionTarget({ managedId: row.id, sessionId: 'holder-nonce', committedSessionId: 'committed-session',
            requesterAccountId: 'owner', lifetime: new AbortController().signal, holder,
            operation: { actionRequestId: 'startup-operation', signal: new AbortController().signal,
                operationProgress: { update() {} }, operationOwnerUpdate: { update() {} } } });
        expect(target.id).toBe(`managed:${row.id}`);
        expect(await readFile(binaryPath, 'utf8')).toContain('self __install-payload');
        expect(timing).toHaveBeenCalledWith('[Session launch] Phase timing', expect.objectContaining({
            phase: 'guest_happier_cli_promote', status: 'completed', promotionBranch: 'embedded', managedId: row.id,
        }));
        expect(await target.exec(`${safeBashSingleQuote(binaryPath)} --version`, new AbortController().signal)).toMatchObject({ status: 0, stdout: '0.3.0-dev\n' });
        // Reopening an already-placed Session does not repeat finite startup work.
        await driver.openSessionTarget({ managedId: row.id, sessionId: 'holder-nonce', requesterAccountId: 'owner',
            lifetime: new AbortController().signal, holder });
        expect(reports).toEqual([expect.objectContaining({ bootstrapInstalled: true,
            target: { kind: 'bound', controller: machine.controller, sessionId: 'committed-session' } })]);
        expect(row.machineSetup).toBeUndefined();
        expect(h.calls).not.toContain('acquire');
    }, 120_000);

    it.skipIf(process.platform === 'win32')('installs the Setup interpreter without enrollment, retains failed Setup and reuses installation on Retry', async () => {
        const { PassThrough } = await import('node:stream');
        const { runMachineSetupEffectInternal } = await import('../setup/effectInternal');
        const { MachineRecipeV1Schema } = await import('@happier-dev/protocol/machines/setup/machineRecipeV1');
        const recipe = MachineRecipeV1Schema.parse({ id: 'tool', revision: '1', title: 'Guest tool',
            inputSchema: { type: 'object', properties: {}, additionalProperties: false },
            steps: [{ id: 'tool', kind: 'command', executable: 'true', args: [],
                check: { executable: 'true', args: [], unsatisfiedExitCodes: [1] } }] });
        const { guestHome, binaryPath, guestEnvironment } = await installableGuestCliPayload();
        const h = harness({ targetExec: async body => {
            const request = body as { argv: string[]; inputBase64?: string };
            if (request.argv[2]!.includes('uname -s')) return { ...guestExec(body), stdoutBase64: Buffer.from(`Linux\naarch64\n${guestHome}\n`).toString('base64') };
            if (request.argv[2]!.includes('sha256sum') && request.argv[2]!.includes('happier-session-holder')) return guestExec(body);
            if (request.argv[2]!.includes('effect-internal')) {
                expect(await readFile(binaryPath, 'utf8')).toContain('self __install-payload');
                const stdin = new PassThrough(), stdout = new PassThrough();
                let text = '';
                stdout.on('data', (chunk: Buffer) => { text += chunk.toString(); });
                stdin.end(Buffer.from(request.inputBase64!, 'base64'));
                // OS boundary: the interpreter executes in the guest's root
                // context; actual recipe resolution, Check and Apply stay real.
                const status = await runMachineSetupEffectInternal(['--operation-id=startup-operation'], { stdin, stdout, readUid: () => 0,
                    runNative: async command => {
                        const result = await promisify(execFile)(command.executable, command.args);
                        return { code: 0, stdout: result.stdout, stderr: result.stderr };
                    } });
                return { ...guestExec(body), stdoutBase64: Buffer.from(text).toString('base64'),
                    termination: { observed: { kind: 'exit', exitCode: status }, requestedBy: { kind: 'none' } } };
            }
            const child = promisify(execFile)('/bin/sh', ['-c', request.argv[2]!], { cwd: guestHome, env: { ...process.env, ...guestEnvironment } });
            child.child.stdin?.on('error', () => {}); // Commands that never read stdin close it early; execFile still owns their exit result.
            child.child.stdin?.end(request.inputBase64 ? Buffer.from(request.inputBase64, 'base64') : '');
            try {
                const result = await child;
                return { ...guestExec(body), stdoutBase64: Buffer.from(result.stdout).toString('base64') };
            } catch (error) {
                if (!(error instanceof Error) || !('code' in error) || typeof error.code !== 'number') throw error;
                return { ...guestExec(body), termination: { observed: { kind: 'exit', exitCode: error.code }, requestedBy: { kind: 'none' } } };
            }
        }, targetPutFile: async body => {
            const request = body as { guestPath: string; bytesBase64: string };
            await writeFile(request.guestPath, Buffer.from(request.bytesBase64, 'base64'));
        } });
        const keys = installationKeyPairFixture(new Uint8Array(32).fill(21));
        const target = { kind: 'machine' as const, machineId: machine.controller!.machineId };
        const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'original-session-admission', binding: {
            accountId: 'owner', custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 0 }, accountEncryptionMode: 'plain',
            serverIdentityId: homeId, actionId: 'session.spawn_new', requestId: 'creation', machineId: target.machineId,
            installationId: machine.controller!.installationId, target, requestEnvelopeDigest: 'a'.repeat(43),
        } });
        let retained = ManagedMachineFullV1Schema.parse({ ...machine, acquisitionMode: 'resource-bound', preset: { id: 'preset', revision: 1, contentEncryptionMode: 'plain' },
            machineSetup: { setup: { items: [{ kind: 'setupRecipe', selection: {
                ref: { pluginId: 'guest.tools', recipeId: recipe.id, revision: recipe.revision }, inputs: {} } }],
                scripts: [{ body: 'exit 19' }] }, state: 'pending' } });
        let reports = 0;
        const post = vi.spyOn(axios, 'post').mockImplementation(async (url, wire, config) => {
            expect(url).toBe('https://home.example/v1/machines/setup/report');
            const body = decodeExternalActionHttpBodyV1(wire)?.body ?? wire;
            expect(body).toMatchObject({ homeId, managedId: retained.id, presetId: 'preset', presetRevision: 1,
                target: { kind: 'bound', controller: machine.controller, sessionId: 'committed-session' } });
            expect(verifyExternalActionMachineRequestV1({ authorizationToken: authorization.token, target,
                installationId: machine.controller!.installationId, requestId: 'creation', effectActionId: 'session.spawn_new',
                method: 'POST', path: '/v1/machines/setup/report', body,
                signature: String(config?.headers?.[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]), publicKey: keys.publicKey })).toBe(true);
            if (typeof body === 'object' && body !== null && 'bootstrapInstalled' in body) {
                retained = ManagedMachineFullV1Schema.parse({ ...retained, bootstrapInstalled: true }); reports++;
            } else {
                const report = body as { state: 'running' | 'succeeded' | 'failed' };
                retained = ManagedMachineFullV1Schema.parse({ ...retained, machineSetup: { ...retained.machineSetup!, state: report.state } });
            }
            return { status: 200, data: { machine: retained } };
        });
        onTestFinished(() => post.mockRestore());
        const driver = createManagedMachineAcquisitionDriver({ ...h.input,
            runtimeRegistry: { ...h.input.runtimeRegistry, contributes: { ...h.input.runtimeRegistry.contributes,
                machineRecipes: [{
                    provenance: 'external', source: { kind: 'path' }, pluginId: 'guest.tools',
                    identity: { pluginId: 'guest.tools', localId: recipe.id },
                    manifestPath: join(guestHome, 'plugin.json'), definition: recipe,
                }] } }, externalActionMachineRequestPrivateKey: keys.secretKey,
            readTargetCurrent: async () => ({ machine: retained, admitted: true }) });
        const operations = createHostActionOperationRuntime({ machineId: target.machineId, resolveAccountId: async () => 'owner', generateOperationId: () => 'startup-operation' });
        const outcome = await operations.observeExecution({ actionId: 'session.spawn_new', input: { creationKey: 'manual:setup',
            executionTarget: { serverId: homeId, machineId: target.machineId }, directory: { kind: 'path', path: '/repo' },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } }, execute: async operation => {
            const request = { managedId: machine.id, sessionId: 'holder-nonce', committedSessionId: 'committed-session', requesterAccountId: 'owner',
                lifetime: new AbortController().signal, holder, operation: { ...operation, externalActionExecutionAuthorization: authorization, externalActionTarget: target } };
            await expect(driver.openSessionTarget(request)).rejects.toMatchObject({ code: 'machine_setup_setup_failed' });
            expect(retained.bootstrapInstalled).toBe(true);
            expect(await readFile(binaryPath, 'utf8')).toContain('self __install-payload');
            const installedVersion = await realpath(binaryPath);
            await expect(driver.openSessionTarget(request)).rejects.toMatchObject({ code: 'machine_setup_setup_failed' });
            const { operation: _, ...recovery } = request;
            await driver.openSessionTarget(recovery);
            expect(await realpath(binaryPath)).toBe(installedVersion);
            return { ok: true, result: {} };
        } });
        expect(outcome).toMatchObject({ ok: true });
        expect(reports).toBe(1);
        expect(h.calls).not.toContain('acquire');
    }, 120_000);

    it.skipIf(process.platform === 'win32')('runs bound scripts without installing an unused interpreter and retries only unfinished scripts on the same resource', async () => {
        const guestHome = await mkdtemp(join(tmpdir(), 'bound-script-retry-'));
        onTestFinished(() => rm(guestHome, { recursive: true, force: true }));
        const h = harness({ targetExec: async body => {
            const request = body as { argv: string[]; inputBase64?: string };
            if (request.argv[2]!.includes('uname -s')) return { ...guestExec(body), stdoutBase64: Buffer.from(`Linux\naarch64\n${guestHome}\n`).toString('base64') };
            if (request.argv[2]!.includes('sha256sum')) return guestExec(body);
            try {
                const child = promisify(execFile)('/bin/sh', ['-c', request.argv[2]!], { cwd: guestHome, env: { ...process.env, HOME: guestHome } });
                child.child.stdin?.on('error', () => {});
                child.child.stdin?.end(request.inputBase64 ? Buffer.from(request.inputBase64, 'base64') : '');
                const result = await child;
                return { ...guestExec(body), stdoutBase64: Buffer.from(result.stdout).toString('base64') };
            } catch (error) {
                if (!(error instanceof Error) || !('code' in error) || typeof error.code !== 'number') throw error;
                return { ...guestExec(body), termination: { observed: { kind: 'exit', exitCode: error.code }, requestedBy: { kind: 'none' } } };
            }
        } });
        const provisioner = h.native.manifest.contributes.machineProvisioners[0]!;
        const { launch: _launch, resource: _resource, enrollmentIdentity: _identity, ...structuralMachine } = machine;
        let row = ManagedOpaquePresetMachineV1Schema.parse({ ...structuralMachine,
            acquisitionMode: 'resource-bound',
            preset: { id: 'preset', revision: 1, contentEncryptionMode: 'plain' }, machineSetup: { state: 'pending' } });
        const launch = machine.launch!;
        const setup = { scripts: [{ body: 'printf a >> "$HOME/effects"' },
            { body: '[ -f "$HOME/allow-b" ] || exit 19; printf b >> "$HOME/effects"' }] };
        let content = { t: 'plain' as const, v: ManagedMachinePresetContentV1Schema.parse({ v: 1, name: 'script target', launch, setup,
            reviewedFacts: { launch, provisioner, optionStatus: 'current', prerequisites: [], billing: provisioner.billing,
                retentionCapabilities: provisioner.retention, retention: row.retention, wakeOnAcceptedMessage: false },
            nativeResult: { kind: 'bound', resource: machine.resource } }) };
        const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
        const states: string[] = [];
        vi.spyOn(axios, 'post').mockImplementation(async (url, wire) => {
            if (String(url).endsWith('/context')) return { status: 200, data: { machine: row,
                presetContent: { content, recipients: [] }, requestId: 'creation' } };
            expect(String(url)).toBe('https://home.example/v1/machines/setup/report');
            const body = (decodeExternalActionHttpBodyV1(wire)?.body ?? wire) as {
                state: 'running' | 'succeeded' | 'failed'; target: { sessionId: string }; presetContent: { content: typeof content };
            };
            expect(body.target.sessionId).toBe('committed-session');
            states.push(body.state);
            content = body.presetContent.content;
            row = ManagedOpaquePresetMachineV1Schema.parse({ ...row, machineSetup: { state: body.state } });
            return { status: 200, data: { machine: row } };
        });
        const fetch = vi.fn(async () => { throw new Error('Scripts do not use the CLI interpreter'); });
        vi.stubGlobal('fetch', fetch);
        onTestFinished(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
        const driver = createManagedMachineAcquisitionDriver({ ...h.input, token, credentials: { token, encryption: null },
            readTargetCurrent: async () => ({ machine: row, admitted: true, presetContent: { content, recipients: [] } }) });
        const request = { managedId: row.id, sessionId: 'holder-nonce', committedSessionId: 'committed-session', requesterAccountId: 'owner',
            lifetime: new AbortController().signal, holder, operation: { actionRequestId: 'setup-operation',
                signal: new AbortController().signal, operationProgress: { update() {} }, operationOwnerUpdate: { update() {} } } };
        await expect(driver.openSessionTarget(request)).rejects.toMatchObject({ code: 'machine_setup_setup_failed' });
        expect(await readFile(join(guestHome, 'effects'), 'utf8')).toBe('a');
        expect(content.v.setupSourceFacts).toMatchObject({ 'account:preset': { pendingScripts: [1] } });
        await writeFile(join(guestHome, 'allow-b'), '');
        await expect(driver.openSessionTarget(request)).resolves.toMatchObject({ id: `managed:${row.id}` });
        expect(await readFile(join(guestHome, 'effects'), 'utf8')).toBe('ab');
        expect(states).toEqual(['running', 'failed', 'running', 'succeeded']);
        expect(fetch).not.toHaveBeenCalled();
        expect(row.bootstrapInstalled).toBeUndefined();
        expect(h.calls).not.toContain('acquire');
    });

    it('refuses unfinished Setup before admitting an Agent target and preserves whole-success reuse', async () => {
        const h = harness({ guest: true });
        const row = ManagedMachineFullV1Schema.parse({ ...machine, acquisitionMode: 'resource-bound', bootstrapInstalled: true,
            preset: { id: 'preset', revision: 1, contentEncryptionMode: 'plain' },
            machineSetup: { setup: { scripts: [{ body: 'required-setup-script' }] }, state: 'pending' } });
        const driver = createManagedMachineAcquisitionDriver({ ...h.input, readTargetCurrent: async () => ({ machine: row, admitted: true }) });
        const request = { managedId: row.id, sessionId: 'holder-nonce', committedSessionId: 'committed-session', requesterAccountId: 'owner',
            lifetime: new AbortController().signal, holder, operation: { actionRequestId: 'startup-operation',
                signal: new AbortController().signal, operationProgress: { update() {} }, operationOwnerUpdate: { update() {} } } };
        const post = vi.spyOn(axios, 'post').mockRejectedValue(new Error('Network boundary unavailable'));
        onTestFinished(() => post.mockRestore());
        await expect(driver.openSessionTarget(request)).rejects.toMatchObject({ code: 'managed_controller_request_failed',
            details: { kind: 'managedControllerRequest', path: '/v1/machines/setup/report', category: 'transport' } });
        const prepared = createManagedMachineAcquisitionDriver({ ...h.input, readTargetCurrent: async () => ({ admitted: true, machine: { ...row,
            machineSetup: { ...row.machineSetup!, state: 'succeeded' } } }) });
        await expect(prepared.openSessionTarget(request)).resolves.toMatchObject({ id: `managed:${row.id}` });
        const { operation: _, ...heldRecovery } = request;
        await expect(driver.openSessionTarget(heldRecovery)).resolves.toMatchObject({ id: `managed:${row.id}` });
    });

    it('requires the committed Session carrier before preparing a fresh bound target', async () => {
        const h = harness({ guest: true });
        const row = ManagedMachineFullV1Schema.parse({ ...machine, acquisitionMode: 'resource-bound' });
        const driver = createManagedMachineAcquisitionDriver({ ...h.input, readTargetCurrent: async () => ({ machine: row, admitted: true }) });
        await expect(driver.openSessionTarget({ managedId: row.id, sessionId: 'holder-nonce', requesterAccountId: 'owner',
            lifetime: new AbortController().signal, holder, operation: { actionRequestId: 'startup-operation',
                signal: new AbortController().signal, operationProgress: { update() {} }, operationOwnerUpdate: { update() {} } },
        })).rejects.toMatchObject({ code: 'admission_unavailable' });
        expect(h.calls).toEqual([]);
    });

    it('cancels finite preparation with its Session operation before any guest effect', async () => {
        const h = harness({ guest: true });
        const driver = createManagedMachineAcquisitionDriver({ ...h.input, readTargetCurrent: async () => ({ machine, admitted: true }) });
        const stopped = new AbortController();
        stopped.abort();
        const request = { managedId: machine.id, sessionId: 's1', requesterAccountId: 'owner',
            lifetime: new AbortController().signal, holder,
            operation: { actionRequestId: 'spawn-operation', signal: stopped.signal,
                operationProgress: { update() {} }, operationOwnerUpdate: { update() {} } } };
        await expect(driver.openSessionTarget(request)).rejects.toThrow();
        expect(h.calls).toEqual([]);
    });

    it('keeps live target authority after finite preparation ends and supports held recovery without another preparation operation', async () => {
        const h = harness({ guest: true });
        const driver = createManagedMachineAcquisitionDriver({ ...h.input, readTargetCurrent: async () => ({ machine, admitted: true }) });
        const finished = new AbortController();
        const request = { managedId: machine.id, sessionId: 's1', requesterAccountId: 'owner',
            lifetime: new AbortController().signal, holder,
            operation: { actionRequestId: 'spawn-operation', signal: finished.signal,
                operationProgress: { update() {} }, operationOwnerUpdate: { update() {} } } };
        const target = await driver.openSessionTarget(request);
        finished.abort();
        await expect(target.exec('true', new AbortController().signal)).resolves.toMatchObject({ status: 0 });
        const { operation: _, ...recovery } = request;
        await expect(driver.openSessionTarget(recovery)).resolves.toMatchObject({ id: target.id });
    });

    it.each(['admitted', 'uncommitted', 'different-requester', 'unbound'] as const)(
      'places only the committed resource-bound creator Session across controller custody (%s)', async scenario => {
        const h = harness({ guest: true });
        const row = ManagedMachineFullV1Schema.parse({ ...machine, enrollmentAccountId: 'member',
            ...(scenario === 'unbound' ? {} : { acquisitionMode: 'resource-bound' }),
            preset: { id: 'team-preset', revision: 3, contentEncryptionMode: 'plain' } });
        const driver = createManagedMachineAcquisitionDriver({ ...h.input, readTargetCurrent: async () => ({ machine: row, admitted: scenario === 'admitted' }) });
        const lifetime = new AbortController();
        onTestFinished(() => lifetime.abort());
        const opening = driver.openSessionTarget({ managedId: row.id, sessionId: 'holder-nonce',
            ...(scenario === 'uncommitted' ? {} : { committedSessionId: 'home-committed-session' }),
            requesterAccountId: scenario === 'different-requester' ? 'another-member' : 'member',
            lifetime: lifetime.signal, holder });
        if (scenario === 'admitted') {
            const target = await opening;
            await expect(target.exec('true', lifetime.signal)).resolves.toMatchObject({ status: 0 });
            expect(h.calls).toContain('bootstrap');
        } else {
            await expect(opening).rejects.toMatchObject({ code: 'managed_target_access_unavailable' });
            expect(h.calls).toEqual([]);
        }
    });

    it('uses Home admission for an ordinary target before any native IO', async () => {
        const h = harness();
        const driver = createManagedMachineAcquisitionDriver({ ...h.input, readTargetCurrent: async (_id, target) => ({ machine, admitted: target.requesterAccountId === 'team-member' }) });
        const session = new AbortController();
        await expect(driver.openSessionTarget({ managedId: machine.id, sessionId: 's1', requesterAccountId: 'owner',
            lifetime: session.signal, holder })).rejects.toMatchObject({ code: 'managed_target_access_unavailable' });
        expect(h.calls).toEqual([]);
        // The admitted Team member uses the transport before the holder's platform probe.
        await driver.openSessionTarget({ managedId: machine.id, sessionId: 's1', requesterAccountId: 'team-member',
            lifetime: session.signal, holder }).catch(() => undefined);
        expect(h.calls.slice(0, 2)).toEqual(['bootstrap', 'exec']);
    });

    it('offers a retained repository root only on the requester-owned native resource', async () => {
        const base = fixture({ credentialPurposes: [] }).manifest;
        const identityManifest = normalizePluginManifestV2({ ...base, contributes: { ...base.contributes,
            machineProvisioners: base.contributes.machineProvisioners.map(provisioner => ({ ...provisioner,
                resourceIdentityPath: 'guest' })) } });
        const h = harness({ guest: true, nativeOptions: { fixtureManifest: identityManifest } });
        const owner = 'installed-custodian';
        const requester = 'team-requester';
        const row = ManagedMachineFullV1Schema.parse({ ...machine, custodianAccountId: owner,
            enrollmentAccountId: requester, acquisitionMode: 'resource-bound',
            resource: { ...machine.resource!, value: { guest: 'requester-resource' } } });
        const driver = createManagedMachineAcquisitionDriver({ ...h.input,
            readTargetCurrent: async (_id, target) => ({ machine: row, repositoryCacheSafe: true,
                admitted: target.requesterAccountId === requester && (target.committedSessionId === 'requester-session'
                    || target.repositoryPresence === true) }) });
        const lifetime = new AbortController();
        onTestFinished(() => lifetime.abort());
        const request = { managedId: row.id, sessionId: 'requester-session', committedSessionId: 'requester-session',
            requesterAccountId: requester, lifetime: lifetime.signal, holder };
        const target = await driver.openSessionTarget(request);
        expect(target).toMatchObject({ repositoryCacheRoot: '/home/u/.happier/repositories' });
        await expect(driver.openSessionTarget({ ...request, requesterAccountId: 'other-team-member' }))
            .rejects.toMatchObject({ code: 'managed_target_access_unavailable' });
        const probe = await driver.openRepositoryPresenceTarget({ managedId: row.id, requesterAccountId: requester,
            lifetime: lifetime.signal, repositoryPresence: true });
        expect(probe.repositoryCacheRoot).toBe(target.repositoryCacheRoot);
        expect((await probe.exec('test -d /home/u/.happier/repositories', lifetime.signal)).status).toBe(0);
        await expect(driver.openRepositoryPresenceTarget({ managedId: row.id, requesterAccountId: 'other-team-member',
            lifetime: lifetime.signal, repositoryPresence: true })).rejects.toMatchObject({ code: 'managed_target_access_unavailable' });
        expect(h.calls).not.toContain('stream');

        const duplicate = createManagedMachineAcquisitionDriver({ ...h.input,
            readTargetCurrent: async () => ({ machine: row, admitted: true, repositoryCacheSafe: false }) });
        expect(await duplicate.openSessionTarget(request)).not.toHaveProperty('repositoryCacheRoot');

        const unsupported = harness({ guest: true });
        const fallback = createManagedMachineAcquisitionDriver({ ...unsupported.input,
            readTargetCurrent: async () => ({ machine: row, admitted: true }) });
        expect(await fallback.openSessionTarget(request)).not.toHaveProperty('repositoryCacheRoot');
        await expect(fallback.openRepositoryPresenceTarget({ managedId: row.id, requesterAccountId: requester,
            lifetime: lifetime.signal, repositoryPresence: true })).rejects.toMatchObject({ code: 'provider_unavailable' });
    });

    it('answers a repository presence request through the installed controller adapter', async () => {
        const runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
            runtimeOptions: { pluginIds: [githubManifest.id],
                accountStorageDependencies: { readCredentials: async () => null } } });
        onTestFinished(async () => {
            try { await runtime.dispose(); }
            finally { await pluginReloadController.shutdown(); }
        });
        await withConfiguredDaemonTestHome({ prefix: 'repository-presence-' }, async () => {
            await seedTestServerProfile({ id: configuration.activeServerId, homeId, serverUrl: 'https://home.example' });
            const base = fixture({ credentialPurposes: [] }).manifest;
            const h = harness({ guest: true, nativeOptions: { fixtureManifest: normalizePluginManifestV2({ ...base,
                contributes: { ...base.contributes, machineProvisioners: base.contributes.machineProvisioners.map(provisioner => ({
                    ...provisioner, resourceIdentityPath: 'guest' })) } }) },
                targetExec: async body => {
                    const { argv, inputBase64 } = body as { argv?: string[]; inputBase64?: string };
                    const command = inputBase64 ? Buffer.from(inputBase64, 'base64').toString() : String(argv?.at(-1) ?? '');
                    return command.includes('remote get-url origin') ? { ...guestExec(body),
                        stdoutBase64: Buffer.from('https://github.com/acme/repo.git\n').toString('base64') } : guestExec(body);
                } });
            const requester = 'team-requester';
            const row = ManagedMachineFullV1Schema.parse({ ...machine, custodianAccountId: 'installed-custodian',
                enrollmentAccountId: requester, acquisitionMode: 'resource-bound',
                resource: { ...machine.resource!, value: { guest: 'requester-resource' } } });
            const releaseRegistry = vi.fn(async () => {});
            const adapter = createDaemonManagedMachineActionAdapter({ credentials: h.input.credentials!, serverBaseUrl: h.input.serverUrl,
                machineId: h.input.controller.machineId, serverId: configuration.activeServerId,
                installationIdentity: { installationId: h.input.controller.installationId, privateKey: 'unused-by-target-reads' },
                managedProviderOperationAuthority: h.input.managedProviderOperationAuthority,
                resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: h.input.controller.machineId, serverIdentityId: homeId }),
                acquireRuntimeRegistryLease: async () => ({ registry: h.input.runtimeRegistry, source: 'active', durableRevision: 1,
                    release: releaseRegistry }),
                readTargetCurrent: async (_id, target) => ({ machine: row, repositoryCacheSafe: true,
                    admitted: target.requesterAccountId === requester && target.repositoryPresence === true }) });
            const rpc = new RpcHandlerManager({ scopePrefix: 'controller', encryptionMode: 'plain', logger: () => {} });
            registerManagedRepositoryPresence(rpc, { machineId: h.input.controller.machineId, openTarget: adapter.openRepositoryPresenceTarget });
            const ask = (requesterAccountId: string) => rpc.handleRequest({
                method: `controller:${MANAGED_REPOSITORY_PRESENCE_RPC_METHOD_V1}`, authorization: ACTION_API_SERVER_ORIGIN,
                params: { machineId: h.input.controller.machineId, managedId: row.id, requesterAccountId,
                    repository: { kind: 'github', deployment: 'https://github.com', repository: 'acme/repo' } } });
            expect(await ask(requester)).toEqual({ status: 'present' });
            // The answered request ends the target's lifetime and with it the borrowed runtime.
            await vi.waitFor(() => expect(releaseRegistry).toHaveBeenCalledTimes(1));
            expect(await ask('other-team-member')).toEqual({ status: 'unavailable' });
            await vi.waitFor(() => expect(releaseRegistry).toHaveBeenCalledTimes(2));
        });
    });

    it('refuses a row this controller does not currently hold', async () => {
        const h = harness();
        const driver = createManagedMachineAcquisitionDriver({ ...h.input, readTargetCurrent: async () => null });
        await expect(driver.openSessionTarget({ managedId: machine.id, sessionId: 's1', requesterAccountId: 'owner',
            lifetime: new AbortController().signal, holder })).rejects.toMatchObject({ code: 'admission_unavailable' });
        expect(h.calls).toEqual([]);
    });

    it('delivers accepted work without reopening retained Session, Project and Sync targets', async () => {
        const h = harness({ guest: true });
        const client = new ApiMachineClient(h.input.token, { id: h.input.controller.machineId, encryptionMode: 'plain',
            metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 });
        const feed = client as unknown as {
            dispatchUpdate(update: Update): boolean;
            notifyManagedMachinePolicyInvalidated(signal: undefined, change: ManagedMachinePolicyInvalidation): Promise<void>;
        };
        const lifetime = new AbortController();
        onTestFinished(async () => { lifetime.abort(); await client.shutdown(); });
        const row = ManagedMachineFullV1Schema.parse({ ...machine, bootstrapInstalled: true });
        let reads = 0;
        const driver = createManagedMachineAcquisitionDriver({ ...h.input,
            subscribeManagedMachineChanges: listener => client.onManagedMachinePolicyInvalidated(listener),
            readTargetCurrent: async () => { reads++; return { machine: row, admitted: true }; },
        });
        const request = { requesterAccountId: 'owner', lifetime: lifetime.signal, holder };
        await driver.openSessionTarget({ ...request, managedId: row.id, sessionId: 'held-session' });
        await driver.openProjectWorkspaceTarget({ ...request, workspace: syncWorkspace });
        await driver.openWorkspaceSyncTarget({ ...request, managedId: row.id, workspace: syncWorkspace, relationshipId: 'held-sync' });
        expect(reads).toBe(3);
        reads = 0;

        const wakes: string[] = [];
        client.onUpdate((_update, managedWakeId) => { if (managedWakeId) wakes.push(managedWakeId); });
        for (let seq = 1; seq <= 4; seq += 1) {
            feed.dispatchUpdate(UpdateSchema.parse({ id: `wake-${seq}`, seq, createdAt: seq,
                body: { t: 'pending-changed', sid: 'other-session', pendingVersion: seq, pendingCount: 1,
                    managedWakeTargetV1: { homeId: h.input.homeId, managedId: 'other-target', enrolledMachineId: 'other-guest',
                        expectedIntentRevision: 1, controller: h.input.controller, reason: 'admitted-work',
                        origin: { kind: 'session-input', session: { homeId: h.input.homeId, sessionId: 'other-session' },
                            pendingRequestId: 'pending', requestedAt: seq } } } }));
        }
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(wakes).toEqual(Array(4).fill('other-target'));
        expect(reads).toBe(0);
        await feed.notifyManagedMachinePolicyInvalidated(undefined, { kind: 'managed', managedIds: [row.id] });
        expect(reads).toBe(3);
        await feed.notifyManagedMachinePolicyInvalidated(undefined, { kind: 'currentness' });
        expect(reads).toBe(6);
    });

    it('revokes a running managed Session while an unrelated target policy read is pending', async () => {
        const h = harness({ holdStream: true, guest: true });
        const client = new ApiMachineClient(h.input.token, { id: h.input.controller.machineId, encryptionMode: 'plain',
            metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 });
        const feed = client as unknown as {
            notifyManagedMachinePolicyInvalidated(signal: undefined, change: ManagedMachinePolicyInvalidation): Promise<void>;
        };
        const notify = (change: ManagedMachinePolicyInvalidation) => feed.notifyManagedMachinePolicyInvalidated(undefined, change);
        const slowSession = new AbortController();
        const memberSession = new AbortController();
        onTestFinished(async () => { slowSession.abort(); memberSession.abort(); await client.shutdown(); });
        const otherRow = { ...machine, id: 'other-target' };
        const row = { ...machine, enrolledMachineId: 'guest' };
        const finishSlowRead = createDeferred();
        const reads: Array<{ id: string; requester: string }> = [];
        let memberAllowed = true;
        const driver = createManagedMachineAcquisitionDriver({ ...h.input,
            subscribeManagedMachineChanges: listener => client.onManagedMachinePolicyInvalidated(listener),
            readTargetCurrent: async (id, target) => {
                reads.push({ id, requester: target.requesterAccountId });
                if (id === otherRow.id) {
                    if (!memberAllowed) await finishSlowRead.promise;
                    return { machine: otherRow, admitted: target.requesterAccountId === 'owner' };
                }
                return { machine: row, admitted: memberAllowed && target.requesterAccountId === 'team-member' };
            },
        });
        const memberRequest = { managedId: row.id, sessionId: 'member-session', lifetime: memberSession.signal, holder };
        await expect(driver.openSessionTarget({ ...memberRequest, requesterAccountId: 'foreign-account' }))
            .rejects.toMatchObject({ code: 'managed_target_access_unavailable' });
        expect(h.calls).toEqual([]);
        const slow = await driver.openSessionTarget({ managedId: otherRow.id, sessionId: 'owner-session',
            requesterAccountId: 'owner', lifetime: slowSession.signal, holder });
        const target = await driver.openSessionTarget({ ...memberRequest, requesterAccountId: 'team-member' });
        const admissions = [{ id: row.id, requester: 'foreign-account' }, { id: otherRow.id, requester: 'owner' },
            { id: row.id, requester: 'team-member' }];
        await target.exec('true', memberSession.signal);
        await target.putFile('/g/config', new Uint8Array([1]), memberSession.signal);
        const channel = target.openChannel(['holder', 'attach'], memberSession.signal);
        const closed = new Promise(resolve => channel.once('close', resolve));
        channel.resume();
        await expect.poll(() => h.calls.includes('stream')).toBe(true);
        await notify({ kind: 'managed', managedIds: ['unrelated-target'] });
        await notify({ kind: 'machines', machineIds: ['unrelated-machine'] });
        expect(reads).toEqual(admissions);

        memberAllowed = false;
        const applying = notify({ kind: 'managed', managedIds: [otherRow.id, row.id] });
        try {
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(target.lifetime.aborted).toBe(true);
            await closed;
            expect(slow.lifetime.aborted).toBe(false);
            const before = h.calls.length;
            await expect(target.exec('true', memberSession.signal)).rejects.toMatchObject({ code: 'intent_changed' });
            expect(h.calls.length).toBe(before);
            expect(reads).toEqual([...admissions, ...admissions.slice(1)]);
        } finally {
            finishSlowRead.resolve();
            await applying;
        }
        expect(reads).toEqual([...admissions, ...admissions.slice(1)]);
    });

    it.each(['connection reset', 503, 401, 403, 404, 409, 410, 429, 'unchanged'] as const)(
        'settles a target policy read with %s without losing the next Account changes page',
        async failure => {
            const h = harness({ holdStream: true, guest: true });
            const client = new ApiMachineClient(h.input.token, { id: h.input.controller.machineId, encryptionMode: 'plain',
                metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 });
            const feed = client as unknown as {
                startChangesSyncWithRetry(demand: { reason: 'live'; requestedCursor: number }): void;
            };
            const session = new AbortController();
            onTestFinished(async () => { session.abort(); await client.shutdown(); });
            const otherRow = { ...machine, id: 'other-target' };
            const retryable = failure === 'connection reset' || failure === 503;
            const keepsChannel = failure === 'unchanged' || failure === 429;
            let storedCursor = 0;
            let availableCursor = 0;
            const requestedCursors: number[] = [];
            const policyReads: string[] = [];
            vi.spyOn(persistence, 'readAccountChangesCursor').mockImplementation(async () => storedCursor);
            vi.spyOn(persistence, 'writeAccountChangesCursor').mockImplementation(async (_account, cursor) => { storedCursor = cursor; });
            vi.spyOn(axios, 'get').mockImplementation(async url => {
                const route = new URL(url);
                if (route.pathname === '/v1/account/profile') return { status: 200, data: { id: 'owner' } };
                if (route.pathname !== '/v2/changes') throw new Error(`Unexpected Home read ${url}`);
                const after = Number(route.searchParams.get('after'));
                requestedCursors.push(after);
                const changes = [machine, otherRow].flatMap((row, index) => {
                    const cursor = index + 1;
                    return cursor > after && cursor <= availableCursor
                        ? [{ cursor, kind: 'account', entityId: row.id, changedAt: cursor, hint: { managedMachinePolicy: true } }]
                        : [];
                });
                return { status: 200, data: { changes, nextCursor: changes.at(-1)?.cursor ?? after } };
            });
            vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
                if (!url.endsWith('/v1/machines/managed/controller/policies')) throw new Error(`Unexpected Home write ${url}`);
                const { managedId, target } = ManagedPolicyCensusInputV1Schema.parse(body);
                const row = managedId === machine.id ? machine : otherRow;
                if (availableCursor > 0) policyReads.push(row.id);
                if (availableCursor > 0 && row === machine && policyReads.length === 1) {
                    if (failure === 'connection reset') throw Object.assign(new Error('Connection reset'), { code: 'ECONNRESET' });
                    if (typeof failure === 'number') {
                        const data = failure === 403 ? { code: 'permission_denied' }
                            : failure === 404 ? { code: 'managed_not_found' }
                                : failure === 409 ? { code: 'controller_retired' } : {};
                        return { status: failure, data };
                    }
                }
                return { status: 200, data: { machines: [row], targets: [], targetAdmitted: row === machine
                    ? target?.requesterAccountId === 'team-member' && (availableCursor === 0 || failure === 'unchanged')
                    : target?.requesterAccountId === 'owner' } };
            });
            const privateKey = installationKeyPairFixture().secretKey;
            const driver = createManagedMachineAcquisitionDriver({ ...h.input,
                subscribeManagedMachineChanges: listener => client.onManagedMachinePolicyInvalidated(listener),
                readTargetCurrent: async (managedId, target, signal) => {
                    const { machines: [row], targetAdmitted } = await readManagedMachinePolicyCensus({
                        ...h.input, custodianAccountId: 'owner', privateKey, managedId, target, signal });
                    return row && targetAdmitted !== undefined ? { machine: row, admitted: targetAdmitted } : null;
                },
            });
            const open = async (id: string, requesterAccountId: string) => {
                const target = await driver.openSessionTarget({ managedId: id, sessionId: id, requesterAccountId,
                    lifetime: session.signal, holder });
                const channel = target.openChannel(['holder', 'attach'], session.signal);
                channel.resume();
                return { target, channel };
            };
            const member = await open(machine.id, 'team-member');
            const owner = await open(otherRow.id, 'owner');
            await expect.poll(() => h.calls.filter(role => role === 'stream')).toHaveLength(2);

            availableCursor = 1;
            feed.startChangesSyncWithRetry({ reason: 'live', requestedCursor: 1 });
            await vi.waitFor(() => expect(storedCursor).toBe(1), { timeout: 3500 });
            expect(requestedCursors).toEqual(retryable ? [0, 0] : [0]);
            expect(policyReads).toEqual(retryable ? [machine.id, machine.id] : [machine.id]);
            expect(member.target.lifetime.aborted).toBe(!keepsChannel);
            if (keepsChannel) expect(member.channel.destroyed).toBe(false);
            else await expect.poll(() => member.channel.closed).toBe(true);
            expect(owner.channel.destroyed).toBe(false);

            availableCursor = 2;
            feed.startChangesSyncWithRetry({ reason: 'live', requestedCursor: 2 });
            await vi.waitFor(() => expect(storedCursor).toBe(2));
            expect(requestedCursors.at(-1)).toBe(1);
            expect(policyReads.at(-1)).toBe(otherRow.id);
            expect(owner.channel.destroyed).toBe(false);
        },
    );

    it('keeps an admitted owner Session transport available for Stop after Forget archives its attachment', async () => {
        const h = harness({ holdStream: true, guest: true });
        const session = new AbortController();
        onTestFinished(() => session.abort());
        let row = ManagedMachineFullV1Schema.parse({ ...machine,
            workspaceAttachment: { os: 'linux', arch: process.arch, home: '/g' },
        });
        let notify: ((change?: ManagedMachinePolicyInvalidation) => void | Promise<void>) | undefined;
        const driver = createManagedMachineAcquisitionDriver({ ...h.input,
            readTargetCurrent: async () => ({ machine: row, admitted: row.archivedAt === undefined }),
            subscribeManagedMachineChanges: listener => { notify = listener; return () => { notify = undefined; }; },
        });
        const target = await driver.openSessionTarget({ managedId: row.id, sessionId: 's1',
            requesterAccountId: row.custodianAccountId, lifetime: session.signal, holder });
        const active = target.openChannel(['holder', 'attach'], session.signal);
        const closed = new Promise(resolve => active.once('close', resolve));
        active.resume();
        await expect.poll(() => h.calls.includes('stream')).toBe(true);

        row = { ...row, archivedAt: 123, intentRevision: row.intentRevision + 1,
            cleanup: { disposition: 'unavailable', reason: 'manual_responsibility' } };
        await notify!({ kind: 'managed', managedIds: [row.id] });
        expect(target.lifetime.aborted).toBe(false);
        await expect(target.exec('true', session.signal)).resolves.toMatchObject({ status: 0 });
        await expect(driver.openSessionTarget({ managedId: row.id, sessionId: 'new-session',
            requesterAccountId: row.custodianAccountId, lifetime: session.signal, holder }))
            .rejects.toMatchObject({ code: 'managed_target_access_unavailable' });

        session.abort();
        await closed;
        expect(target.lifetime.aborted).toBe(true);
    });

    it('settles only the placed Session on confirmed native absence, after delete intent has revoked its channel', async () => {
        const h = harness({ holdStream: true, guest: true });
        const session = new AbortController();
        onTestFinished(() => session.abort());
        let row = machine;
        const survivor = { ...machine, id: 'surviving-target' };
        const survivingSession = new AbortController();
        onTestFinished(() => survivingSession.abort());
        let reads = 0;
        let unavailable = false;
        let settlementAvailable = false;
        const ended: string[] = [];
        const listeners = new Set<(change?: ManagedMachinePolicyInvalidation) => void | Promise<void>>();
        const driver = createManagedMachineAcquisitionDriver({ ...h.input, readTargetCurrent: async id => {
            reads++;
            if (unavailable) throw new Error('Home transport disconnected');
            return { machine: id === survivor.id ? survivor : row, admitted: true };
        }, subscribeManagedMachineChanges: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; } });
        const target = await driver.openSessionTarget({ managedId: machine.id, sessionId: 'holder-nonce', committedSessionId: 'placed-session',
            requesterAccountId: 'owner', lifetime: session.signal, holder,
            onNativeAbsent: async () => {
                if (!settlementAvailable) throw new Error('Session Stop settlement unavailable');
                ended.push('placed-session');
                session.abort();
            } });
        const survivingTarget = await driver.openSessionTarget({ managedId: survivor.id, sessionId: 'surviving-holder',
            committedSessionId: 'surviving-session', requesterAccountId: 'owner', lifetime: survivingSession.signal, holder,
            onNativeAbsent: async () => { ended.push('surviving-session'); } });
        const notify = async (managedId = machine.id) => {
            await Promise.all([...listeners].map(listener => listener({ kind: 'managed', managedIds: [managedId] })));
        };
        const channel = target.openChannel(['holder', 'attach'], session.signal);
        const closed = new Promise(resolve => channel.once('close', resolve));
        channel.resume();
        await expect.poll(() => h.calls.includes('stream')).toBe(true);
        expect(reads).toBe(2);
        await notify('unrelated-target');
        expect(reads).toBe(2);
        unavailable = true;
        await notify();
        expect(ended).toEqual([]);
        expect(target.lifetime.aborted).toBe(false);

        unavailable = false;
        row = { ...machine, desired: 'delete', intentRevision: machine.intentRevision + 1 };
        await notify();
        await closed;
        expect(target.lifetime.aborted).toBe(true);
        expect(ended).toEqual([]);
        expect(session.signal.aborted).toBe(false);

        // The allocation fact arrives later than admission revocation. A different guest's push is irrelevant.
        row = { ...row, allocation: 'confirmed-absent', resource: undefined,
            observation: { observedAt: 123, availability: 'absent' } };
        const beforeUnrelated = reads;
        await notify('unrelated-target');
        expect(reads).toBe(beforeUnrelated);
        await expect(notify()).rejects.toThrow('Session Stop settlement unavailable');
        expect(ended).toEqual([]);
        expect(listeners.size).toBe(2);
        // A reconnect's existing owner notification may complete a failed Stop; no local retry is scheduled.
        settlementAvailable = true;
        await notify();
        expect(ended).toEqual(['placed-session']);
        const settledReads = reads;
        await notify();
        expect(ended).toEqual(['placed-session']);
        expect(reads).toBe(settledReads);
        expect(survivingTarget.lifetime.aborted).toBe(false);
        await expect(survivingTarget.exec('true', survivingSession.signal)).resolves.toMatchObject({ status: 0 });
        expect(listeners.size).toBe(1);
        survivingSession.abort();
        expect(listeners.size).toBe(0);
    });

    it('routes an unscoped workspace request to the live Session after deletion revokes the earlier target at the same root', async () => {
        const h = harness({ guest: true });
        const replacement = { ...machine, id: 'replacement-target' };
        const rows = new Map([[machine.id, machine], [replacement.id, replacement]]);
        const listeners = new Set<(change?: ManagedMachinePolicyInvalidation) => void | Promise<void>>();
        const driver = createManagedMachineAcquisitionDriver({ ...h.input, readTargetCurrent: async id => {
            const row = rows.get(id);
            return row ? { machine: row, admitted: true } : null;
        },
            subscribeManagedMachineChanges: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; } });
        const root = await mkdtemp(join(tmpdir(), 'placed-workspace-source-'));
        onTestFinished(() => rm(root, { recursive: true, force: true }));
        const place = async (managedId: string, sessionId: string) => {
            const session = new AbortController();
            onTestFinished(() => session.abort());
            const target = await driver.openSessionTarget({ managedId, sessionId, requesterAccountId: 'owner',
                lifetime: session.signal, holder });
            registerSessionTargetWorkspace({ sessionId, lifetime: session.signal, primarySocketPath: join(target.socketDirectory, `${sessionId}.sock`),
                target: { ...target, exec: command => target.exec(command, session.signal),
                    openChannel: argv => target.openChannel(argv, session.signal) },
                workspace: { hostRoot: root, targetRoot: '/g/project' } });
            return { session, target };
        };
        const old = await place(machine.id, 'old-session');
        const admission = createFilesystemEffectAdmission({ resolveWorkspaceTarget: resolveSessionTargetWorkspace });
        const selectByDirectory = () => admission.selectWorkspaceSource(undefined, { cwd: root });
        const oldSource = await selectByDirectory();
        expect(oldSource.id).toBe('managed:managed-target:old-session');

        rows.set(machine.id, { ...machine, desired: 'delete', intentRevision: machine.intentRevision + 1 });
        await Promise.all([...listeners].map(async listener => await listener({ kind: 'managed', managedIds: [machine.id] })));
        expect(old.session.signal.aborted).toBe(false);
        await expect(old.target.exec('true', old.session.signal)).rejects.toMatchObject({ code: 'intent_changed' });
        expect(await selectByDirectory()).toBe(oldSource); // A revoked-only root must still refuse through the target.
        const live = await place(replacement.id, 'live-session');
        await expect(live.target.exec('true', live.session.signal)).resolves.toMatchObject({ status: 0 });
        const liveScope = { authorization: { kind: 'session.write', sessionId: 'live-session' } } as const;
        const liveSource = await admission.selectWorkspaceSource(liveScope, { cwd: root });
        expect(liveSource.id).toBe('managed:replacement-target:live-session');
        expect(await selectByDirectory()).toBe(liveSource);
        expect(await admission.selectWorkspaceSource({ authorization: { kind: 'session.write', sessionId: 'old-session' } }, { cwd: root })).toBe(oldSource);
    });

    it.each([false, true, 'baked', 'deferred', 'project'] as const)('opens an admitted opaque target and preserves required Session Setup (%s)', async requiredSetup => {
        const h = harness({ guest: true });
        const provisioner = h.native.manifest.contributes.machineProvisioners[0]!;
        const launch = machine.launch!;
        let row = ManagedOpaquePresetMachineV1Schema.parse({ id: machine.id, homeId, custodianAccountId: 'owner',
            controller: machine.controller, preset: { id: 'preset', revision: 1, contentEncryptionMode: 'plain' },
            acquisitionMode: 'resource-bound', ...(requiredSetup === 'deferred' ? {} : { bootstrapInstalled: true }),
            allocation: 'bound', creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 3,
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false });
        let content = { t: 'plain' as const, v: ManagedMachinePresetContentV1Schema.parse({ v: 1, name: 'private-target', launch,
            ...(requiredSetup && requiredSetup !== 'project' ? { setup: { scripts: [{ body: 'required-setup-script' }] } } : {}),
            ...(requiredSetup === 'baked' || requiredSetup === 'deferred' ? { preparationExecution: { launch, binaryPath: '/prepared/happier',
                ...(requiredSetup === 'deferred' ? { deferredSetup: { scripts: [{ body: 'required-setup-script' }] } } : {}) } } : {}),
            reviewedFacts: { launch, provisioner, optionStatus: 'current', prerequisites: [], billing: provisioner.billing,
                retentionCapabilities: provisioner.retention, retention: row.retention, wakeOnAcceptedMessage: false },
            nativeResult: { kind: 'bound', resource: machine.resource } }) };
        const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
        const keys = installationKeyPairFixture(new Uint8Array(32).fill(22));
        const admittedTarget = { kind: 'machine' as const, machineId: machine.controller!.machineId };
        const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'session-context-admission', binding: {
            accountId: 'owner', custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 0 }, accountEncryptionMode: 'plain',
            serverIdentityId: homeId, actionId: 'session.spawn_new', requestId: 'creation', machineId: admittedTarget.machineId,
            installationId: machine.controller!.installationId, target: admittedTarget, requestEnvelopeDigest: 'a'.repeat(43),
        } });
        const post = vi.spyOn(axios, 'post').mockImplementation(async (url, wire) => {
            if (String(url).endsWith('/machines/setup/report')) {
                const report = (decodeExternalActionHttpBodyV1(wire)?.body ?? wire) as {
                    state: 'running' | 'succeeded' | 'failed'; presetContent: { content: typeof content };
                };
                content = report.presetContent.content;
                row = ManagedOpaquePresetMachineV1Schema.parse({ ...row, machineSetup: { state: report.state } });
                return { status: 200, data: { machine: row } };
            }
            expect(String(url)).toBe('https://home.example/v1/machines/managed/controller/context');
            // Target admission already supplies private preset content.
            // An ambient bearer cannot open this separate signed Action edge.
            return { status: 403, data: { code: 'permission_denied' } };
        });
        try {
            const driver = createManagedMachineAcquisitionDriver({ ...h.input, token, credentials: { token, encryption: null },
                externalActionMachineRequestPrivateKey: keys.secretKey,
                readTargetCurrent: async (_id, target) => ({
                    machine: row, admitted: true, ...('includePresetContent' in target && target.includePresetContent === true
                        ? { presetContent: { content, recipients: [] } } : {}),
                }) });
            if (requiredSetup === 'project') {
                const lifetime = new AbortController();
                onTestFinished(() => { lifetime.abort(); });
                const target = await driver.openProjectWorkspaceTarget({
                    workspace: { serverId: homeId, managedId: row.id, controller: machine.controller!, rootPath: '/g/project' },
                    requesterAccountId: 'owner', lifetime: lifetime.signal, holder,
                });
                await expect(target.exec('true', lifetime.signal)).resolves.toMatchObject({ status: 0 });
                expect(post).not.toHaveBeenCalled();
                return;
            }
            const opening = driver.openSessionTarget({ managedId: row.id, sessionId: 's1', committedSessionId: 'committed-session', requesterAccountId: 'owner',
                lifetime: new AbortController().signal, holder,
                operation: { actionRequestId: 'startup-operation', signal: new AbortController().signal,
                    externalActionExecutionAuthorization: authorization, externalActionTarget: admittedTarget,
                    operationProgress: { update() {} }, operationOwnerUpdate: { update() {} } } });
            if (requiredSetup === true || requiredSetup === 'deferred') {
                await expect(opening).resolves.toMatchObject({ id: `managed:${row.id}` });
                expect(row).toHaveProperty('machineSetup.state', 'succeeded');
                if (requiredSetup === 'deferred') {
                    expect(row.bootstrapInstalled).not.toBe(true);
                    expect(h.calls).not.toContain('putFile');
                    expect(h.inputs.some(input => {
                        const payload = input as { inputBase64?: string };
                        return payload.inputBase64 && Buffer.from(payload.inputBase64, 'base64').toString('utf8').includes('required-setup-script');
                    })).toBe(true);
                }
                return;
            }
            await expect(opening).resolves.toMatchObject({ id: `managed:${row.id}` });
            const target = await opening;
            expect(target.platform.os).toBe('linux');
            expect(h.calls).toContain('exec');
            await target.exec('true', new AbortController().signal);
            await target.putFile('/g/config', new Uint8Array([1]), new AbortController().signal);
            expect(post).not.toHaveBeenCalled();
            expect(row).not.toHaveProperty('launch');
            expect(row).not.toHaveProperty('resource');
        } finally { post.mockRestore(); }
    });

    it('sends target commands as the provider exec input, never in its argv (host and guest process lists)', async () => {
        const h = harness({ guest: true });
        const driver = createManagedMachineAcquisitionDriver({ ...h.input, readTargetCurrent: async () => ({ machine, admitted: true }) });
        const target = await driver.openSessionTarget({ managedId: machine.id, sessionId: 's1', requesterAccountId: 'owner',
            lifetime: new AbortController().signal, holder });
        await target.exec("printf '%s' fixture-agent-arg", new AbortController().signal);
        const last = h.inputs.at(-1) as { argv: string[]; inputBase64?: string };
        expect(JSON.stringify(last.argv)).not.toContain('fixture-agent-arg');
        expect(Buffer.from(last.inputBase64 ?? '', 'base64').toString()).toContain('fixture-agent-arg');
    });
});
