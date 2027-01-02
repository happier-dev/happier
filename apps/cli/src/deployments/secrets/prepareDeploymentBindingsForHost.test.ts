import { resolveCliAccountScopedCryptoMaterial } from '@/auth/accountScopedCryptoMaterial';
import { machineSecretGrantTestIssuer } from '@/deployments/secrets/machineSecretGrant.testkit';
import { selectDeploymentReviewedChildPlanV1 } from '@happier-dev/protocol/actions/specs/deploymentPreparationScope';
import { readActionOutputDiagnostic } from '@happier-dev/protocol/actions/executor/actionFailureDiagnostic';
import { logger } from '@/ui/logger';
import axios from 'axios';
import nacl from 'tweetnacl';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent, accountSettingsParse,
    DeploymentBindingsSetResultV1Schema, DeploymentEnvironmentGetResultV1Schema, DeploymentEnvironmentUpdateInputV1Schema,
    type ActionExecutorContext, type DeploymentBindingsSetInputV1 } from '@happier-dev/protocol';
import { sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { createEnvironmentSecretAnchorForHost, runningDeploymentDigestForEnvironment } from './environmentSecretAnchor';
import { environmentSecretMarkV1 } from '@happier-dev/protocol/deployments/environmentSecretAnchorV1';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol';
import { type EnvironmentSecretBindingV1 } from '@happier-dev/deployments/contracts/v1';
import { DeploymentBindingsSetStorageInputV1Schema, DeploymentEnvironmentUpdateStorageInputV1Schema } from '@happier-dev/protocol/deployments/deploymentStorageInputsV1';
import { EnvironmentSecretAdmissionRequestV1Schema, EnvironmentSecretLaunchAdmissionResultV1Schema } from '@happier-dev/protocol/deployments/environmentSecretLaunchAdmissionV1';
import { type MachineSecretGrantV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import * as identityStore from '@/daemon/identity/store';
import * as machineRegistrationStore from '@/daemon/machineIdentity/machineRegistrationStore';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { prepareEnvironmentSecretBindingsForLaunch } from './prepareEnvironmentSecretBindingsForLaunch';
import { readEnvironmentSecretLaunchAdmissionForHost } from './readEnvironmentSecretLaunchAdmissionForHost';
import { createPrepareDeploymentBindingsForHost } from './prepareDeploymentBindingsForHost';
import { createDaemonDeploymentActionDeps } from '../createDaemonDeploymentActionDeps';
import { createOwnServerDeploymentRuntimeForHost } from '../targets/ownServer/ownServerDeploymentHostRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createResourceDataKey } from '@/api/encryption/resourceDataKey';
import { encodeBase64, encryptWithDataKey, getRandomBytes } from '@/api/encryption';
import { createAccountEncryptionCurrentnessFixture, createAccountSealCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { readDeploymentEnvironmentArtifactV1 } from '@happier-dev/deployments';
import type { StoredCredentials } from '@/persistence';
import { selectHostRequesterExecutionIdentity } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { loadInstalledPlugins } from '@/plugins/discovery/load/installed';
import { admitRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { requesterActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { ExternalActionExecutionAuthorizationV1Schema, createDeploymentEnvironmentContentArtifactIdV1,
    projectDeploymentPreparationAdmissionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { invokeHostReviewedChildV1 } from '@happier-dev/protocol/actions/executor/deploymentRoleChild';
import { projectExternalActionRequesterHttpAuthorization } from '@/api/externalActionExecutionAuthorization';
import { normalizeStoredComposeDefinitionInput } from '@/workspaces/projectSetup/nativeComposeSource';
import { openMachineSecretGrant, sealMachineSecretGrant } from './machineSecretGrant';
import { captureDeploymentBindingSavedSecretRevisionsV1 } from '@happier-dev/protocol';
import { projectDeploymentReadAdmissionV1 } from '@happier-dev/protocol/deployments/deploymentReadAdmissionV1';
import { machineSecretGrantTestKeys, publishedMachineInstallationRow, readMachineSecretGrantTestSeedForIdentity, serveHomeIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

const sourceFixtures: Awaited<ReturnType<typeof createAuthoredAdmittedPluginRuntimeFixture>>[] = [];
const bindingGrantRef = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.all(sourceFixtures.splice(0).map(fixture => fixture.dispose()));
});

it.each([
    { placementChange: false, mode: 'plain' as const, external: false, preTarget: true, deferredBuild: true,
        name: 'saves plain-account Build variables before placement and delivers them to the later builder' },
    { placementChange: false, mode: 'e2ee' as const, external: false, preTarget: true, deferredBuild: true,
        name: 'saves encrypted-account Build variables before placement and delivers them to the later builder' },
    { placementChange: false, mode: 'plain' as const, external: false, uncodedReadFailure: true,
        name: 'keeps an uncoded bindings read failure private and diagnosable through daemon preparation' },
    { placementChange: false, mode: 'e2ee' as const, external: false, removeOwnDataRole: true,
        name: 'removes the own-server write role without acquiring the retained read role' },
    { placementChange: false, mode: 'plain' as const, external: false, removeOwnDataRole: true, unregisteredCli: true,
        name: 'removes an enrolled native database writer from an Account CLI without a local Machine registration' },
    { placementChange: false, mode: 'plain' as const, external: false, ownDataRole: true, name: 'refuses read-role setup without an active deployment before acquiring its password' },
    { placementChange: false, mode: 'plain' as const, external: false, preTarget: true, name: 'authors plain backup credential references before any target exists' },
    { placementChange: false, mode: 'e2ee' as const, external: false, preTarget: true, name: 'authors E2EE backup credential references before any target exists' },
    { placementChange: false, mode: 'plain' as const, external: false, preTarget: true, preTargetWithBuilder: true,
        name: 'authors backup credential references with retained builder grants before any target exists' },
    { placementChange: false, mode: 'plain' as const, external: false, preTarget: true, replay: true, configureChild: true,
        name: 'publishes the reviewed configure binding child with its distinct admitted artifact identity' },
    { placementChange: false, mode: 'plain' as const, external: false, preTarget: true, replay: true, configureChild: true, templateChild: true,
        name: 'publishes the reviewed template binding child with its distinct admitted artifact identity' },
    { placementChange: false, mode: 'plain' as const, external: false, registrySignIn: true, name: 'prepares plain authored and prepared bindings through the default daemon factory' },
    { placementChange: false, mode: 'e2ee' as const, external: false, registrySignIn: true, name: 'prepares E2EE authored and prepared bindings through the default daemon factory' },
    { placementChange: false, mode: 'plain' as const, external: false, replay: true, name: 'uses the reacquired root requester custody for approved copy bindings' },
    { placementChange: false, mode: 'e2ee' as const, external: false, replay: true, name: 'uses the reacquired E2EE root requester custody for approved copy bindings' },
    { placementChange: false, mode: 'plain' as const, external: false, replay: true, missingCustody: true,
        name: 'refuses missing requester custody before plain owner material can be acquired' },
    { placementChange: false, mode: 'plain' as const, external: false, managedDataRole: true,
        name: 'seals a managed read role only to its admitted controller' },
    { placementChange: false, mode: 'plain' as const, external: false, managedDataRole: true, providerRuntime: true,
        name: 'saves an authored managed writer role next to a Railway runtime without publishing provider Variables' },
    { placementChange: false, mode: 'plain' as const, external: false, managedDataRole: true, providerRuntime: true, readAccessChild: true,
        name: 'binds the generated read login inside its reviewed read setup next to a Railway runtime and its writer' },
    { placementChange: false, mode: 'e2ee' as const, external: false, managedDataRole: true, providerRuntime: true, readAccessChild: true,
        name: 'binds the generated E2EE read login inside its reviewed read setup next to a Railway runtime and its writer' },
    { placementChange: false, mode: 'e2ee' as const, external: false, managedDataRole: true, providerRuntime: true, readAccessChild: true, replay: true,
        name: 'binds the read login under the signed E2EE read-setup root it was reviewed in' },
    { placementChange: false, mode: 'e2ee' as const, external: false, managedDataRole: true, providerRuntime: true, readAccessChild: true, replay: true,
        metadataRollback: true, name: 'preserves Home snapshot rollback during signed E2EE read-access bindings preparation' },
    { placementChange: false, mode: 'plain' as const, external: false, preTarget: true, managedDataRole: true,
        name: 'seals a managed read role to its admitted controller without a runtime target' },
    { placementChange: false, mode: 'plain' as const, external: false, preTarget: true, managedDataRole: true, replaceManagedDataRole: true,
        name: 'replaces a saved managed database login on a data-only Environment and seals only the new Saved Secret' },
    { placementChange: false, mode: 'e2ee' as const, external: false, replay: true, missingCustody: true,
        name: 'refuses missing requester custody before E2EE owner material can be acquired' },
    { placementChange: false, mode: 'plain' as const, external: false, atomicMove: true, name: 'saves reviewed database connection definition and ordinary secret bindings in one Environment update' },
    { placementChange: false, mode: 'e2ee' as const, external: false, atomicMove: true, name: 'saves the reviewed database connection and ordinary secret bindings atomically for E2EE' },
    { placementChange: true, mode: 'plain' as const, external: false, name: 'refreshes exact shared-resource uses after the current placement writer moves builder C to runtime A' },
    { placementChange: true, mode: 'plain' as const, external: true, name: 'acquires one selected vault field for build and runtime through real deployment preparation' },
    { placementChange: false, mode: 'plain' as const, external: true, name: 'refreshes a linked vault value only on an explicit same-revision variable save' },
    { placementChange: false, mode: 'e2ee' as const, external: true, name: 'keeps encrypted grants during a vault outage and reseals earlier grants on Variables save' },
])('$name', async ({ placementChange, mode, external, replay, atomicMove, preTarget, preTargetWithBuilder, deferredBuild, configureChild, templateChild, missingCustody, managedDataRole, replaceManagedDataRole, readAccessChild, ownDataRole, removeOwnDataRole, unregisteredCli, uncodedReadFailure, providerRuntime, metadataRollback, registrySignIn }) => {
    const linkedDeploy = external && !placementChange;
    const detail = createDeploymentEnvironmentDetailV1();
    if (ownDataRole) delete detail.targetLinks[0]!.targetLink.activeDeploymentId;
    if (atomicMove) detail.content.definition = await normalizeStoredComposeDefinitionInput({ from: 'compose',
        document: 'services: {app: {image: "example/app:1"}, database: {image: "postgres:17", volumes: ["data:/var/lib/postgresql/data"]}}\nvolumes: {data: {}}',
        profiles: [], services: ['app', 'database'] });
    const fixture = { mode, preTarget, preTargetWithBuilder, configureChild, replay, missingCustody, atomicMove, placementChange, external };
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner', fixture })).toString('base64url')}.signature`;
    const requesterToken = `header.${Buffer.from(JSON.stringify({ sub: 'requester', fixture })).toString('base64url')}.signature`;
    const machineKey = new Uint8Array(32).fill(47);
    const enrolledReadAccess = readAccessChild && mode === 'e2ee';
    // Every encrypted Account proves its own key at its Home; content is only sealed to that key.
    const encrypted = mode === 'e2ee';
    const serverId = encrypted ? 'srv_deployment_bindings' : 'home';
    if (encrypted) serveHomeIdentity(serverId);
    const credentials: StoredCredentials = { token, encryption: mode === 'plain' ? null : {
        type: 'dataKey', machineKey, publicKey: nacl.box.keyPair.fromSecretKey(machineKey).publicKey,
        contentRoot: deriveAccountContentRootV2(machineKey) } };
    const currentness = encrypted ? await createAccountSealCurrentnessFixture(credentials, serverId)
        : createAccountEncryptionCurrentnessFixture({ mode });
    const resource = await createResourceDataKey({ suite: 'legacy', purpose: 'saved-secret', credentials, mode });
    const encode = (value: unknown) => resource.mode === 'plain' ? encodePlainArtifactStoredContent(value)
        : encodeBase64(encryptWithDataKey(value, resource.dataKey));
    const serverHttpBaseUrl = 'https://home.test';
    let nativeVaultReads = 0;
    let vaultValue = linkedDeploy ? 'one' : 'private-runtime-value';
    let vaultUnavailable = false;
    const sourcePlugin = definePlugin({ id: 'acme.deploy-vault', version: '1.0.0', displayName: 'Deployment vault',
        entrypoints: { daemon: './daemon.mjs' }, secretSources: { field: {
            declaration: { title: 'Deployment vault field' }, runtime: { async acquire(input) {
                const response = await axios.get<{ value: string }>('https://vault.test/field', {
                    params: { account: input.account, reference: input.reference },
                });
                return response.status === 503 ? { ok: false, code: 'source_unavailable' } : { ok: true, value: response.data.value };
            } },
        } } });
    const sourceFixture = external ? await createAuthoredAdmittedPluginRuntimeFixture({
        plugins: [{ manifest: sourcePlugin.manifest, files: { 'daemon.mjs': 'export function activate() {}' },
            instantiateCommittedModule: () => ({ activate: sourcePlugin.activate }) }], coldStart: true,
        async resolveContributes(happyHomeDir) {
            return createResolvedContributionRegistry(projectLoadedPluginContributes({
                loadResult: await loadInstalledPlugins({ happyHomeDir }), provenance: 'external',
            }));
        },
    }) : undefined;
    if (sourceFixture) sourceFixtures.push(sourceFixture);
    const seed = new Uint8Array(32).fill(31), keys = nacl.sign.keyPair.fromSeed(seed);
    const installation = { machineId: 'machine-a', installationId: 'installation-a', ...(await machineSecretGrantTestKeys(seed)).wire };
    const requesterIdentity = selectHostRequesterExecutionIdentity({ hostHomeServerIdentityId: serverId,
        hostAccountAutomation: { accountId: 'owner', custodianAccountId: 'owner', machineId: installation.machineId,
            installationId: installation.installationId } });
    const builderKeys = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(32));
    const builder = { machineId: 'machine-c', installationId: 'installation-c', ...(await machineSecretGrantTestKeys(builderKeys.secretKey)).wire };
    const controllerSeed = new Uint8Array(32).fill(33);
    const controllerKeys = nacl.sign.keyPair.fromSeed(controllerSeed);
    const controller = { machineId: 'machine-controller', installationId: 'installation-controller',
        ...(await machineSecretGrantTestKeys(controllerSeed)).wire };
    const managedDataLink = managedDataRole ? createDeploymentTargetLinkHeaderV1({ id: 'managed-data-link',
        environmentId: detail.environment.id, role: 'data', targetKind: 'database', machines: [], members: [],
        source: { kind: 'plugin', contribution: { pluginId: 'fixture.data', localId: 'database' } } }) : undefined;
    if (providerRuntime) {
        const row = detail.targetLinks[0]!;
        row.targetLink = createDeploymentTargetLinkHeaderV1({ ...row.targetLink, role: 'runtime',
            targetKind: 'platform', machines: [], members: [],
            source: { kind: 'plugin', contribution: { pluginId: 'happier.deploy.railway', localId: 'railway' } } });
    }
    if (managedDataLink) detail.targetLinks.push({ targetLink: managedDataLink, content: detail.targetLinks[0]!.content });
    // The reviewed read setup (one Apply) whose binding child consumes that admission.
    const readSetupParent = managedDataLink ? { actionId: 'action.invoke' as const, input: {
        action: { pluginId: 'happier.database', localId: 'read-access/create' }, input: { target: { kind: 'managed_deployment',
            environment: { serverId, environmentId: detail.environment.id, projectSourceId: detail.environment.projectSourceId },
            targetLinkId: managedDataLink.id, contribution: { pluginId: 'fixture.data', contributionId: 'database' },
            platformProjectId: 'project', branchId: 'branch', database: 'app' },
            mode: 'apply', role: 'happier_ro_fixture', statements: ['CREATE ROLE happier_ro_fixture'] } } } : undefined;
    let environment = { ...detail.environment, serverId, revision: configureChild ? 2 : detail.environment.revision, buildMachineId: preTarget && !preTargetWithBuilder ? undefined : placementChange ? builder.machineId : installation.machineId,
        runtimeTargetLinkId: preTarget ? undefined : detail.environment.runtimeTargetLinkId };
    vi.spyOn(identityStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({ version: 1,
        installationId: installation.installationId, publicKey: Buffer.from(keys.publicKey).toString('base64url'),
        privateKey: Buffer.from(keys.secretKey).toString('base64url'), createdAt: 1 });
    vi.spyOn(identityStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
    const ref = formatSharedSavedSecretRefV1('credential');
    const operational: EnvironmentSecretBindingV1[] = atomicMove ? [
        { purpose: 'backupDestination', configKey: 'destination', role: 'repositoryPassword',
            source: { kind: 'secret', ref, resourceRevision: 1 } },
        { purpose: 'dataRole', service: 'retained-cache', role: 'readOnlyPassword',
            source: { kind: 'secret', ref, resourceRevision: 1 } },
        { purpose: 'domainCredential', domainId: 'retained-domain', role: 'privateKey',
            source: { kind: 'secret', ref, resourceRevision: 1 } },
    ] : [];
    if (atomicMove) detail.content.bindings = operational;
    if (removeOwnDataRole) detail.content.bindings = [
        { purpose: 'dataRole', service: 'database', role: 'readOnlyPassword',
            source: { kind: 'secret', ref, resourceRevision: 1 } },
        { purpose: 'dataRole', service: 'database', role: 'write',
            source: { kind: 'secret', ref: formatSharedSavedSecretRefV1('write-credential'), resourceRevision: 1 } },
    ];
    const bindings: EnvironmentSecretBindingV1[] = ownDataRole ? [{ purpose: 'dataRole', service: 'database', role: 'readOnlyPassword',
            source: { kind: 'secret', ref, resourceRevision: 1 } }] : managedDataLink ? [{ purpose: 'dataRole', targetLinkId: managedDataLink.id, role: providerRuntime && !readAccessChild ? 'write' : 'readOnlyPassword',
            source: { kind: 'secret', ref, resourceRevision: 1 } }]
        : preTarget ? [{ purpose: 'backupDestination', configKey: 'destination',
            role: 'repositoryPassword', source: { kind: 'secret', ref, resourceRevision: 1 } }]
            : [{ purpose: 'variable', phase: 'runtime', name: 'SECRET', grantRef: bindingGrantRef(1),
                source: { kind: 'secret', ref, resourceRevision: 1 } }];
    const providerVariable = { purpose: 'variable', phase: 'build', name: 'RAILWAY_PROFILE',
        source: { kind: 'value', value: 'fixture-provider-value' } } as const;
    if (providerRuntime) detail.content.bindings = [providerVariable];
    // The Environment already holds its reviewed writer login; read setup adds only the limited login.
    const incumbentWriter: EnvironmentSecretBindingV1 | undefined = readAccessChild && managedDataLink ? { purpose: 'dataRole',
        targetLinkId: managedDataLink.id, role: 'write', source: { kind: 'secret', ref: formatSharedSavedSecretRefV1('credential'), resourceRevision: 1 } } : undefined;
    if (incumbentWriter) detail.content.bindings = [providerVariable, incumbentWriter];
    // The incumbent login is another Saved Secret for the same Link and role; the person replaces it.
    if (replaceManagedDataRole && managedDataLink) detail.content.bindings = [{ purpose: 'dataRole', targetLinkId: managedDataLink.id,
        role: 'readOnlyPassword', source: { kind: 'secret', ref: formatSharedSavedSecretRefV1('previous-credential'), resourceRevision: 1 } }];
    if (preTargetWithBuilder) {
        const build: EnvironmentSecretBindingV1 = { purpose: 'variable', phase: 'build', name: 'BUILD_SECRET',
            grantRef: bindingGrantRef(2), source: { kind: 'secret', ref, resourceRevision: 1 } };
        bindings.push(build);
        detail.content.bindings = [build];
    }
    if (placementChange) bindings.push({ purpose: 'variable', phase: 'build', name: 'BUILD_SECRET',
        grantRef: bindingGrantRef(3), source: { kind: 'secret', ref, resourceRevision: 1 } });
    const otherRef = formatSharedSavedSecretRefV1('other-credential');
    const secretAnchor = linkedDeploy && encrypted ? createEnvironmentSecretAnchorForHost({ credentials, mode,
        owner: environment.owner, environmentId: environment.id }) : undefined;
    if (secretAnchor) detail.content.secretAnchor = secretAnchor;
    const secretMark = secretAnchor && environmentSecretMarkV1(secretAnchor, 'grant');
    const otherGrant = linkedDeploy ? await sealMachineSecretGrant({ issuer: { ...machineSecretGrantTestIssuer, homeId: serverId },
        subject: { v: 1, kind: 'secret', environmentId: environment.id, machineId: installation.machineId,
            installationId: installation.installationId, resourceId: 'other-credential', resourceRevision: 1 },
        installationXWingPublicKey: Buffer.from(installation.xWingPublicKey, 'base64url'),
        environmentAnchor: secretAnchor, secretMark,
        content: { kind: 'secret', value: 'other-prepared-value' },
    }) : undefined;
    if (otherGrant) detail.content.bindings.push({ purpose: 'variable', phase: 'runtime', name: 'OTHER_SECRET',
        grantRef: bindingGrantRef(4), source: { kind: 'secret', ref: otherRef, resourceRevision: 1 } });
    const futureSettings = { limits: [null, { enabled: true }] };
    detail.content = { ...detail.content, futureSettings };
    const content = { ...detail.content, bindings };
    const incumbentOperationalGrants = atomicMove || preTargetWithBuilder ? await Promise.all((preTargetWithBuilder ? [installation] : [installation, builder]).map(async recipient => sealMachineSecretGrant({ issuer: { ...machineSecretGrantTestIssuer, homeId: serverId },
        subject: { v: 1, kind: 'secret', environmentId: environment.id, machineId: recipient.machineId,
            installationId: recipient.installationId, resourceId: 'credential', resourceRevision: 1 },
        installationXWingPublicKey: Buffer.from(recipient.xWingPublicKey, 'base64url'),
        content: { kind: 'secret', value: 'private-runtime-value' },
    }))) : [];
    let grants: readonly MachineSecretGrantV1[] = otherGrant ? [...incumbentOperationalGrants, otherGrant] : incumbentOperationalGrants;
    const documents = new Map<string, unknown>();
    const put = (id: string, value: unknown) => documents.set(id, { id, ownerAccountId: 'owner', access: 'owner',
        publicAudience: 'none', encryptionMode: mode, dataEncryptionKey: resource.mode === 'plain'
            ? ARTIFACT_PLAIN_DATA_KEY_MARKER : resource.dataEncryptionKey,
        header: encode({ kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Staging' }),
        body: encode({ body: JSON.stringify(value) }), headerVersion: 1, bodyVersion: 1,
        seq: 1, createdAt: 1, updatedAt: 1 });
    put(detail.environment.contentArtifactId, detail.content);
    put('candidate', content);
    let materialReads = 0;
    const requestedResourceIds: string[][] = [];
    let environmentReads = 0;
    const boundaryIssues: unknown[] = [];
    let bindingAdmissionReads = 0;
    const dataRoleTargetLinkIdsByAdmission: string[][] = [];
    let current = true;
    let bindingSecretMissing = false;
    let omitController = false;
    const artifactWrites: string[] = [];
    const secretContent = external
        ? { v: 2 as const, name: 'Credential', kind: 'token' as const, source: { kind: 'external' as const,
            contribution: { pluginId: 'acme.deploy-vault', localId: 'field' }, account: 'vault-owner', reference: 'op://selected/field' } }
        : { v: 1 as const, name: 'Credential', kind: 'token' as const, value: 'private-runtime-value' };
    const storedSecret = resource.mode === 'plain'
        ? sealSavedSecretResourceStoredContentV1({ resourceId: 'credential', mode: 'plain', content: secretContent })
        : sealSavedSecretResourceStoredContentV1({ resourceId: 'credential', mode: 'e2ee', content: secretContent,
            resourceDataKey: resource.dataKey, randomBytes: getRandomBytes });
    const material = resolveCliAccountScopedCryptoMaterial(credentials);
    const writes: ReturnType<typeof DeploymentBindingsSetStorageInputV1Schema.parse>[] = [];
    const placementWrites: unknown[] = [];
    vi.spyOn(axios, 'get').mockImplementation(async (url, options) => {
        if (url.endsWith('/v1/account/profile')) return { status: 200,
            data: { id: options?.headers?.Authorization === `Bearer ${requesterToken}` ? 'requester' : 'owner' } };
        if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content: material?.type === 'dataKey'
            ? { t: 'encrypted', c: sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'account_settings', material,
                payload: {}, randomBytes: getRandomBytes }) } : { t: 'plain', v: {} }, version: 1 } };
        if (url === 'https://vault.test/field') {
            nativeVaultReads++;
            expect(options?.params).toEqual({ account: 'vault-owner', reference: 'op://selected/field' });
            return vaultUnavailable ? { status: 503, data: {} } : { status: 200, data: { value: vaultValue } };
        }
        if (new URL(url, serverHttpBaseUrl).pathname === '/v1/account/encryption/currentness') return { status: 200, data: currentness };
        if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode, updatedAt: 0 } };
        if (url.endsWith('/v1/account/saved-secrets/resources/materials')) {
            materialReads++;
            const selected = { resourceId: 'credential', encryptionMode: mode,
                recipientEnvelope: resource.mode === 'plain' ? null : { encryptedDataKey: resource.dataEncryptionKey,
                    recipientContentPublicKeyFingerprint: 'owner-content-key' },
                entry: { ref, source: 'shared_resource', relationship: 'owner', name: 'Credential', kind: 'token',
                    ownerAccountId: 'owner', revision: 1, materialStatus: 'ready',
                    capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
                storedContent: storedSecret };
            const unselected = linkedDeploy && secretContent.v === 2 ? (() => {
                const resourceId = 'other-credential';
                const content = { ...secretContent, source: { ...secretContent.source, reference: 'op://unselected/field' } };
                const storedContent = resource.mode === 'plain'
                    ? sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain', content })
                    : sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'e2ee', content,
                        resourceDataKey: resource.dataKey, randomBytes: getRandomBytes });
                return [{ ...selected, resourceId, entry: { ...selected.entry, ref: otherRef }, storedContent }];
            })() : [];
            const params = options?.params;
            const resourceIds = params && typeof params === 'object' && 'resourceIds' in params ? params.resourceIds : undefined;
            if (resourceIds !== undefined && (!Array.isArray(resourceIds) || !resourceIds.every((id: unknown) => typeof id === 'string'))) {
                throw new Error('Expected saved secret resource IDs');
            }
            if (resourceIds) requestedResourceIds.push(resourceIds);
            return { status: 200, data: { resources: [selected, ...unselected]
                .filter(row => !resourceIds || resourceIds.includes(row.resourceId)) } };
        }
        if (url.includes('/v1/artifacts/')) {
            const document = documents.get(decodeURIComponent(new URL(url).pathname.split('/').at(-1)!));
            return { status: document ? 200 : 404, data: document ?? {} };
        }
        return { status: 404, data: {} };
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown) => {
        if (url === `${serverHttpBaseUrl}/v1/machines/read-batch` && encrypted) return { status: 200, data: {
            results: (body as { machineIds: string[] }).machineIds.map(machineId => ({ machineId, status: 'found',
                machine: publishedMachineInstallationRow({ installation: [installation, builder, controller].find(item => item.machineId === machineId)!,
                    owner: { accountId: 'owner', displayName: 'Owner' },
                    boundBy: { homeId: serverId, accountId: 'owner', contentRoot: deriveAccountContentRootV2(machineKey) } }) })) } };
        expect(url).toBe(`${serverHttpBaseUrl}/v1/artifacts`);
        if (!body || typeof body !== 'object' || !('id' in body) || typeof body.id !== 'string') throw new Error('Expected protected Artifact');
        artifactWrites.push(body.id);
        documents.set(body.id, { ...body, ownerAccountId: 'owner', access: 'owner', publicAudience: 'none', encryptionMode: mode,
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 });
        return { status: 200, data: { id: body.id, headerVersion: 1, bodyVersion: 1 } };
    });
    vi.spyOn(axios, 'request').mockImplementation(async config => {
        if (config.method === 'POST' && config.url?.endsWith('/bindings')) {
            const written = DeploymentBindingsSetStorageInputV1Schema.parse(config.data);
            writes.push(written);
            if (linkedDeploy || deferredBuild) {
                const { contentArtifactId, contentHeaderVersion, contentBodyVersion } = written;
                environment = { ...environment, contentArtifactId, contentHeaderVersion, contentBodyVersion, revision: environment.revision + 1 };
                grants = written.grants;
            }
            return { status: 200, data: { ok: true, environmentId: environment.id, revision: environment.revision } };
        }
        if (config.method === 'PATCH') {
            placementWrites.push(config.data);
            const update = DeploymentEnvironmentUpdateStorageInputV1Schema.parse(config.data);
            if (update.preparedBindings !== undefined) {
                const prepared = DeploymentBindingsSetStorageInputV1Schema.parse({ serverId, environmentId: environment.id,
                    expectedRevision: environment.revision, contentArtifactId: environment.contentArtifactId,
                    contentHeaderVersion: environment.contentHeaderVersion, contentBodyVersion: environment.contentBodyVersion,
                    ...update.preparedBindings });
                grants = prepared.grants;
            }
            environment = { ...environment, buildMachineId: installation.machineId, revision: environment.revision + 1 };
            return { status: 200, data: { ok: true, environmentId: environment.id, revision: environment.revision } };
        }
        if (config.url?.endsWith('/secret-launch-admission')) bindingAdmissionReads++;
        if (config.url?.endsWith('/secret-launch-admission') && removeOwnDataRole)
            return { status: 403, data: { ok: false, error: 'deployment_access_denied' } };
        if (config.url?.endsWith('/secret-launch-admission') && bindingSecretMissing)
            return { status: 404, data: EnvironmentSecretLaunchAdmissionResultV1Schema.parse({ ok: false, error: 'secret_missing' }) };
        if (config.url?.endsWith('/secret-launch-admission')) {
            const admission = EnvironmentSecretAdmissionRequestV1Schema.parse(config.data);
            if (!('kind' in admission) && admission.materialization.kind === 'deployment') {
                return { status: 200, data: { ok: true, grants: grants.filter(grant =>
                    grant.machineId === admission.machineId && grant.installationId === admission.installationId) } };
            }
            if (atomicMove && !('kind' in admission) && admission.materialization.kind === 'bindings'
                && admission.materialization.domainIds?.length)
                return { status: 403, data: { ok: false, error: 'deployment_access_denied' } };
            const buildMachineId = 'kind' in admission ? admission.buildMachineId
                : admission.materialization.kind === 'bindings' ? admission.materialization.buildMachineId : undefined;
            const dataRoleTargetLinkIds = 'kind' in admission
                ? admission.kind === 'clientBindings' ? admission.dataRoleTargetLinkIds ?? [] : []
                : admission.materialization.kind === 'bindings' ? admission.materialization.dataRoleTargetLinkIds ?? [] : [];
            if ('kind' in admission ? admission.kind === 'clientBindings' : admission.materialization.kind === 'bindings') {
                dataRoleTargetLinkIdsByAdmission.push([...dataRoleTargetLinkIds]);
            }
            if (dataRoleTargetLinkIds.some(targetLinkId => targetLinkId !== managedDataLink?.id))
                return { status: 403, data: EnvironmentSecretLaunchAdmissionResultV1Schema.parse({ ok: false, error: 'deployment_access_denied' }) };
            return { status: 200, data: { ok: true, grants,
            bindingPreparation: { runtimeInstallations: preTarget || providerRuntime ? [] : [installation],
                ...(environment.buildMachineId ? { buildInstallation: environment.buildMachineId === builder.machineId ? builder : installation } : {}),
                ...(buildMachineId === installation.machineId ? { proposedBuildInstallation: installation } : {}),
                ...(dataRoleTargetLinkIds.length && !omitController ? { controllerInstallation: controller } : {}) } } };
        }
        if (uncodedReadFailure) throw new Error('binding_read_unavailable token=private-boundary-token');
        environmentReads++;
        if (metadataRollback) {
            expect(config.method).toBe('GET');
            expect(new URL(config.url!).pathname).toBe(`/v1/deployments/environments/${environment.id}`);
            return { status: 503, data: { error: 'database_transaction_timeout', statusCode: 503, transactionOutcome: 'rolled_back' } };
        }
        const data = { ok: true, environment, targetLinks: detail.targetLinks.map(item => item.targetLink) };
        const parsed = DeploymentEnvironmentGetResultV1Schema.safeParse(data);
        if (!parsed.success) boundaryIssues.push(parsed.error.issues.map(issue => ({ code: issue.code, path: issue.path })));
        return { status: 200, data };
    });
    await runWithServerHttpBaseUrl(serverHttpBaseUrl, async () => {
        const operation = createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl,
            ...(sourceFixture ? { secretSources: sourceFixture.registry.secretSources } : {}),
            snapshot: { source: 'network', settings: accountSettingsParse({}), settingsVersion: 1,
                loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey({ token: token }) },
            async isCurrent() { return current; } });
        let replayContext: ActionExecutorContext = {};
        if (replay) {
            const refusalDiagnostics = vi.spyOn(logger, 'warnLocalFile');
            const channel = await createRequesterCurrentnessSocketHarness();
            onTestFinished(() => channel.close());
            const requester = await admitRequesterAccountActionContext({ credentials: missingCustody ? { ...credentials, token: requesterToken } : credentials,
                serverId, serverIdentityId: serverId,
                serverHttpBaseUrl, isCurrent: async () => current,
                authorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'approved-copy-root', binding: {
                    accountId: missingCustody ? 'requester' : 'owner', custodianAccountId: 'owner', accountEncryptionMode: mode, serverIdentityId: serverId,
                    machineId: installation.machineId, installationId: installation.installationId,
                    actionId: readAccessChild ? 'action.invoke' : templateChild ? 'deployments.templates.instantiate' : configureChild ? 'deployments.environments.create' : 'deployments.bindings.set',
                    ...(readAccessChild && readSetupParent ? {
                        deploymentReadAdmission: projectDeploymentReadAdmissionV1('action.invoke', readSetupParent.input),
                        // Home binds the database read root's reviewed child plan at mint.
                        deploymentReviewedChildPlan: selectDeploymentReviewedChildPlanV1({ actionId: 'action.invoke',
                            deploymentReadAdmission: projectDeploymentReadAdmissionV1('action.invoke', readSetupParent.input) }) } : {}),
                    requestId: 'copy-request', requestEnvelopeDigest: 'a'.repeat(43),
                    target: { kind: 'machine', machineId: installation.machineId }, authentication: { kind: 'account', tokenEpoch: 1 },
                    ...(templateChild ? { deploymentPreparationAdmission: projectDeploymentPreparationAdmissionV1('deployments.templates.instantiate', {
                        mode: 'apply', serverId, machineId: installation.machineId, projectSourceId: 'project',
                        templateRef: { sourceId: 'apps', itemId: 'app', version: 'one', ref: { kind: 'version', version: 'one' } },
                        environment: { kind: 'existing', environmentId: environment.id, expectedRevision: environment.revision },
                        target: { kind: 'new', installationId: installation.installationId }, destination: { kind: 'stored' },
                        bindings: [] }) } : {}),
                } }) });
            expect(requester, JSON.stringify(refusalDiagnostics.mock.calls
                .filter(([message]) => message === '[external-action-phase]'))).not.toBeNull();
            if (!requester) throw new Error('The root requester must be admitted');
            onTestFinished(() => requester.dispose());
            const authorization = await projectExternalActionRequesterHttpAuthorization({ authorization: requester.authorization,
                serverId, serverIdentityId: serverId, serverHttpBaseUrl, target: requester.authorization.binding.target,
                installationId: installation.installationId, privateKey: keys.secretKey, rootAdmitted: true });
            if (!authorization) throw new Error('The root requester HTTP custody must be projected');
            replayContext = { externalActionExecutionAuthorization: authorization,
                ...(configureChild || readAccessChild ? { runtimeAccountId: 'owner', externalActionTarget: authorization.binding.target,
                    surface: 'api' as const, actionCaller: { kind: 'host' as const } } : {}) };
            if (missingCustody) {
                // A valid signed requester projection can outlive its private
                // author packet; it must never borrow the daemon owner's packet.
                const projection = { ...authorization.requesterAccountProjection! };
                Reflect.deleteProperty(projection, requesterActionContext);
                replayContext = { externalActionExecutionAuthorization: { ...authorization,
                    requesterAccountProjection: projection, requesterHttpProjection: authorization.requesterHttpProjection } };
            }
        }
        const host = { credentials, serverId, serverHttpBaseUrl,
            ...(encrypted ? { accountArtifacts: createCredentialedAccountArtifactStore(credentials, { serverIdentityId: serverId }) } : {}),
            machineId: installation.machineId, ...(replay && !missingCustody ? {} : { savedSecretOperationContext: operation }) };
        const runtime = createOwnServerDeploymentRuntimeForHost({
            resolveRequesterIdentity: async () => requesterIdentity,
            ...host,
            async acquirePluginRuntimeRegistryLease() {
                const lease = pluginReloadController.tryAcquireRuntimeRegistry();
                if (!lease) throw new Error('No installed native plugin runtime');
                return lease;
            } });
        const daemon = createDaemonDeploymentActionDeps({
            resolveRequesterIdentity: async () => requesterIdentity,
            ...host, runtime });
        if (uncodedReadFailure) {
            const warnings = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
            const result = await daemon.deploymentAction!('deployments.bindings.set', { serverId,
                environmentId: environment.id, expectedRevision: environment.revision, set: bindings, remove: [] }, {});
            expect(result).toMatchObject({ ok: false, errorCode: 'action_failed', error: 'action_failed',
                failureCause: { phase: 'deployment.bindings.prepare', errorClass: 'Error', errorCode: null, httpStatus: null } });
            const diagnostic = readActionOutputDiagnostic(result);
            expect(diagnostic).toMatchObject({ phase: 'deployment.bindings.prepare',
                exception: { errorClass: 'Error' } });
            expect(diagnostic?.exception?.message).toContain('binding_read_unavailable');
            expect(warnings).toHaveBeenCalledWith('[Deployment] Unavailable', diagnostic);
            expect(warnings).toHaveBeenCalledTimes(1);
            expect(JSON.stringify([diagnostic, warnings.mock.calls])).not.toContain('private-boundary-token');
            expect(JSON.stringify(result)).not.toContain('binding_read_unavailable');
            expect(writes).toHaveLength(0);
            expect(materialReads).toBe(0);
            return;
        }
        if (removeOwnDataRole) {
            if (unregisteredCli) vi.spyOn(machineRegistrationStore, 'readActiveMachineId').mockResolvedValue(null);
            const action = unregisteredCli
                ? createCliActionDeps({ token, credentials, sessionId: 'cli-global', mode, ctx: null,
                    serverId, serverHttpBaseUrl, savedSecretOperationContext: operation }).deploymentAction!
                : daemon.deploymentAction!;
            const result = await action(DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1, { serverId,
                environmentId: environment.id, expectedRevision: environment.revision, set: [],
                remove: [{ purpose: 'dataRole', service: 'database', role: 'write' }] },
            { surface: 'cli', authority: 'present_user', runtimeAccountId: 'owner' });
            expect(result, result && 'errorCode' in result ? result.errorCode : undefined).toMatchObject({ ok: true });
            expect(bindingAdmissionReads).toBe(0);
            expect(materialReads).toBe(0);
            expect(writes).toHaveLength(1);
            expect(writes[0]).toMatchObject({ grants: [], retainGrantsForOwnServerDataRoleRemoval: true,
                referencedSavedSecretRevisions: [{ resourceId: 'credential', revision: 1,
                    requiredBindings: [{ purpose: 'dataRole' }] }] });
            return;
        }
        if (ownDataRole) {
            const result = await daemon.deploymentAction!('deployments.bindings.set', { serverId,
                environmentId: environment.id, expectedRevision: environment.revision, set: bindings, remove: [] }, {});
            expect(result).toMatchObject({ ok: false, errorCode: 'service_unavailable' });
            expect(materialReads).toBe(0);
            expect(writes).toHaveLength(0);
            return;
        }
        if (missingCustody) {
            const result = await daemon.deploymentAction!('deployments.bindings.set', { serverId,
                environmentId: environment.id, expectedRevision: environment.revision, set: bindings, remove: [] }, replayContext);
            expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: 'client_required' });
            expect(materialReads).toBe(0);
            expect(writes).toHaveLength(0);
            return;
        }
        if (deferredBuild) {
            const saved = await daemon.deploymentAction!('deployments.bindings.set', { serverId,
                environmentId: environment.id, expectedRevision: environment.revision, remove: [], set: [
                    { purpose: 'variable', phase: 'build', name: 'BUILD_MODE', source: { kind: 'value', value: 'production' } },
                    { purpose: 'variable', phase: 'build', name: 'BUILD_TOKEN', source: { kind: 'secret', ref, resourceRevision: 1 } },
                ] }, {});
            expect(saved, JSON.stringify(saved)).toMatchObject({ ok: true });
            expect(writes).toHaveLength(1);
            expect(grants).toEqual([]);
            expect(materialReads).toBe(0);
            const opened = readDeploymentEnvironmentArtifactV1(environment,
                await createCredentialedAccountArtifactStore(credentials).read(environment.contentArtifactId,
                    { prepareRecipients: false, includeSharedAudience: false }));
            if (!opened.ok) throw new Error(opened.error);
            const launch = async (buildGrants: readonly MachineSecretGrantV1[]) => prepareEnvironmentSecretBindingsForLaunch({
                environmentId: environment.id, machineId: installation.machineId, installationId: installation.installationId,
                installationXWingSeed: (await machineSecretGrantTestKeys(seed)).xWingSeed,
                phase: 'build', bindings: opened.content.bindings, grants: buildGrants, async assertCurrent() {},
            });
            await expect(launch(grants)).rejects.toMatchObject({ code: 'secret_missing' });
            const placed = await daemon.deploymentAction!('deployments.environments.update', { serverId,
                environmentId: environment.id, expectedRevision: environment.revision,
                contentArtifactId: environment.contentArtifactId, contentHeaderVersion: environment.contentHeaderVersion,
                contentBodyVersion: environment.contentBodyVersion, patch: { buildMachineId: installation.machineId } }, {});
            expect(placed, JSON.stringify(placed)).toMatchObject({ ok: true });
            expect(placementWrites).toHaveLength(1);
            const build = await launch(grants);
            try {
                expect(build.env).toEqual({ BUILD_MODE: 'production', BUILD_TOKEN: 'private-runtime-value' });
            } finally { build.dispose(); }
            return;
        }
        if (preTarget) {
            if (replaceManagedDataRole) {
                // Without an admitted controller the new login has no recipient: nothing is read or written,
                // and the refusal names its branch.
                omitController = true;
                expect(await daemon.deploymentAction!('deployments.bindings.set', { serverId, environmentId: environment.id,
                    expectedRevision: environment.revision, set: bindings, remove: [] }, {})).toMatchObject({ ok: false,
                    errorCode: 'secret_missing', failureCause: { phase: 'deployment.bindings.prepare.destination' } });
                expect({ materialReads, writes: writes.length }).toEqual({ materialReads: 0, writes: 0 });
                omitController = false;
                dataRoleTargetLinkIdsByAdmission.length = 0;
                bindingAdmissionReads = 0;
            }
            for (let attempt = 0; attempt < (configureChild ? 1 : 2); attempt++) {
                const bindingInput = { serverId, environmentId: environment.id,
                    expectedRevision: environment.revision, set: bindings, remove: [] };
                const configure = { action: 'deployments.backups.configure' as const, role: 'preview.backup',
                    input: { serverId, environmentId: environment.id, expectedRevision: environment.revision - 1,
                        intent: 'save', configuration: { configRevision: 1,
                            destinationRef: { pluginId: 'happier.backup.local', localId: 'local' }, occurrenceId: 'destination',
                            config: { path: '/private/repository' }, credentialBindings: [],
                            sources: [{ kind: 'dump', sourceId: 'database', service: 'postgres', consistency: 'logical' }],
                            ownership: { environmentId: environment.id, prefix: '' }, retention: { kind: 'keepEverything' } } } };
                const bindingChild = { action: 'deployments.bindings.set' as const,
                    role: templateChild ? 'template.bindings' : 'backup.bindings', input: bindingInput };
                const result = templateChild ? await invokeHostReviewedChildV1({
                    parent: { actionId: 'deployments.templates.instantiate', input: { serverId } }, child: bindingChild,
                    context: replayContext, admittedReview: { action: bindingChild.action, role: bindingChild.role, surface: 'api' },
                    execute: async (_input, bindingContext) => daemon.deploymentAction!('deployments.bindings.set', bindingInput, bindingContext),
                }) : configureChild ? await invokeHostReviewedChildV1({
                    parent: { actionId: 'deployments.environments.create', input: { serverId } },
                    child: configure, context: replayContext,
                    admittedReview: { action: configure.action, role: configure.role, surface: 'api' },
                    execute: async (_input, configureContext) => invokeHostReviewedChildV1({
                        parent: { actionId: configure.action, input: configure.input }, child: bindingChild,
                        context: configureContext,
                        admittedReview: { action: bindingChild.action, role: bindingChild.role, surface: 'api' },
                        execute: async (_input, bindingContext) => daemon.deploymentAction!('deployments.bindings.set', bindingInput, bindingContext),
                    }),
                }) : await daemon.deploymentAction!('deployments.bindings.set', bindingInput, {});
                if (managedDataLink) expect(dataRoleTargetLinkIdsByAdmission).toEqual(
                    Array.from({ length: attempt + 1 }, () => [managedDataLink.id]));
                expect(result, JSON.stringify({ result, attempt, artifactWrites, bindingAdmissionReads, environmentReads, boundaryIssues })).toMatchObject({ ok: true });
                const written = writes.at(-1)!;
                if (configureChild) expect(written.contentArtifactId).toBe(createDeploymentEnvironmentContentArtifactIdV1({
                    ...replayContext.externalActionExecutionAuthorization!.binding,
                    actionId: 'deployments.bindings.set', environmentId: environment.id }));
                if (managedDataLink) {
                    expect(written.grants).toHaveLength(1);
                    expect(await openMachineSecretGrant({ grant: written.grants[0]!, machineId: controller.machineId,
                        installationId: controller.installationId, installationXWingSeed: (await machineSecretGrantTestKeys(controllerSeed)).xWingSeed }))
                        .toEqual({ kind: 'secret', value: 'private-runtime-value' });
                } else expect(written).toMatchObject({ grants: incumbentOperationalGrants,
                    referencedSavedSecretRevisions: [{ resourceId: 'credential', revision: 1 }] });
                const opened = readDeploymentEnvironmentArtifactV1(written,
                    await createCredentialedAccountArtifactStore(credentials).read(written.contentArtifactId, {
                        prepareRecipients: false, includeSharedAudience: false }));
                expect(opened).toMatchObject({ ok: true, content: { bindings: expect.arrayContaining(bindings) } });
                if (opened.ok) expect(opened.content.bindings).toHaveLength(bindings.length);
                put(environment.contentArtifactId, { ...detail.content, bindings });
            }
            expect(writes).toHaveLength(configureChild ? 1 : 2);
            expect(materialReads).toBe(managedDataLink ? 2 : 0);
            expect(bindingAdmissionReads).toBe(managedDataLink || preTargetWithBuilder ? 2 : 0);
            return;
        }
        if (atomicMove) {
            const definition = { from: 'compose' as const, profiles: [], services: ['app'],
                document: 'services: {app: {image: "example/app:1", environment: {DATABASE_URL: "postgres://user:${SECRET}@${DB_HOST}:${DB_PORT}/app"}}}' };
            const update = { serverId, environmentId: environment.id, expectedRevision: environment.revision,
                contentArtifactId: environment.contentArtifactId, contentHeaderVersion: environment.contentHeaderVersion,
                contentBodyVersion: environment.contentBodyVersion,
                patch: { definition, bindings: { set: bindings, remove: [] } } };
            DeploymentEnvironmentUpdateInputV1Schema.parse(update);
            bindingSecretMissing = true;
            expect(await daemon.deploymentAction!('deployments.environments.update', update, {}))
                .toMatchObject({ ok: false, errorCode: 'secret_missing' });
            expect(placementWrites).toHaveLength(0);
            expect(writes).toHaveLength(0);
            bindingSecretMissing = false;
            for (const patch of [
                { set: [...bindings, { purpose: 'domainCredential' as const, domainId: 'new-domain', role: 'privateKey' as const,
                    source: { kind: 'secret' as const, ref, resourceRevision: 1 } }], remove: [] },
                { set: [...bindings, { purpose: 'backupDestination' as const, configKey: 'destination' as const,
                    role: 'repositoryPassword' as const, source: { kind: 'secret' as const, ref, resourceRevision: 2 } }], remove: [] },
                { set: bindings, remove: [{ purpose: 'backupDestination' as const, configKey: 'destination' as const,
                    role: 'repositoryPassword' as const }] },
            ]) {
                expect(await daemon.deploymentAction!('deployments.environments.update', {
                    ...update, patch: { definition, bindings: patch },
                }, {})).toMatchObject({ ok: false, errorCode: 'deployment_invalid' });
                expect(placementWrites).toHaveLength(0);
            }
            const updated = await daemon.deploymentAction!('deployments.environments.update', update, {});
            expect(updated, JSON.stringify(updated)).toMatchObject({ ok: true });
            expect(placementWrites).toHaveLength(1);
            expect(writes).toHaveLength(0);
            const written = DeploymentEnvironmentUpdateStorageInputV1Schema.parse(placementWrites[0]);
            expect(written.preparedBindings?.referencedSavedSecretRevisions)
                .toEqual(captureDeploymentBindingSavedSecretRevisionsV1([...operational, ...bindings]));
            expect(written.preparedBindings?.grants).toEqual(incumbentOperationalGrants);
            expect(materialReads).toBe(0);
            const opened = readDeploymentEnvironmentArtifactV1(written,
                await createCredentialedAccountArtifactStore(credentials).read(written.contentArtifactId, {
                    prepareRecipients: false, includeSharedAudience: false,
                }));
            expect(opened.ok).toBe(true);
            if (!opened.ok) throw new Error(opened.error);
            expect(opened.content.definition).toMatchObject({ kind: 'stored', document: definition.document });
            expect(opened.content.bindings.slice(0, operational.length)).toEqual(operational);
            const materializedVariables = opened.content.bindings.slice(operational.length);
            expect(materializedVariables).toMatchObject(bindings.map(binding => {
                if ('grantRef' in binding) {
                    const { grantRef: _grantRef, ...rest } = binding;
                    return rest;
                }
                return binding;
            }));
            expect(materializedVariables.every(binding => binding.purpose !== 'variable' || binding.grantRef !== bindingGrantRef(1))).toBe(true);
            expect(JSON.stringify(written)).not.toContain('private-runtime-value');
            expect(written.patch).toEqual({});
            return;
        }
        const prepare = async (request: Readonly<{ input: DeploymentBindingsSetInputV1; context: ActionExecutorContext }>) => {
            request = { ...request, context: { ...replayContext, ...request.context } };
            const before = writes.length;
            const beforeAdmission = bindingAdmissionReads;
            const actionResult = await daemon.deploymentAction!('deployments.bindings.set', request.input, request.context);
            if (actionResult && 'errorCode' in actionResult) return actionResult;
            const result = DeploymentBindingsSetResultV1Schema.parse(actionResult);
            if (!result.ok) return { ok: false as const, errorCode: result.error, error: result.error };
            expect(writes.length, 'the real Action must reach the sole binding storage transport').toBe(before + 1);
            expect(bindingAdmissionReads - beforeAdmission, 'one owned-secret link admits preparation once, not per sealed use').toBe(1);
            const written = writes.at(-1)!;
            expect(result).toMatchObject({ preparedArtifact: { contentArtifactId: written.contentArtifactId,
                contentHeaderVersion: written.contentHeaderVersion, contentBodyVersion: written.contentBodyVersion } });
            expect(JSON.stringify(result)).not.toContain('sealedContent');
            return written;
        };
        const input = { serverId, environmentId: detail.environment.id, expectedRevision: detail.environment.revision,
            contentArtifactId: 'candidate', contentHeaderVersion: 1, contentBodyVersion: 1,
            referencedSavedSecretRevisions: [{ resourceId: 'credential', revision: 1 }] };
        const authored = { serverId: input.serverId, environmentId: input.environmentId,
            expectedRevision: input.expectedRevision, set: bindings, remove: [] };
        if (linkedDeploy) {
            const save = async () => {
                expect(await prepare({ input: { ...authored, expectedRevision: environment.revision }, context: {} }))
                    .not.toHaveProperty('errorCode');
            };
            const deploy = async (deploymentId: string, authority: 'account_automation' | 'present_user' = 'account_automation') => {
                const artifact = await createCredentialedAccountArtifactStore(credentials)
                    .read(environment.contentArtifactId, { prepareRecipients: false, includeSharedAudience: false });
                const opened = readDeploymentEnvironmentArtifactV1(environment, artifact);
                if (!opened.ok) throw new Error(opened.error);
                const targetLinkId = environment.runtimeTargetLinkId;
                if (!targetLinkId) throw new Error('Expected an own-server target');
                const signal = new AbortController().signal;
                const installationXWingSeed = (await machineSecretGrantTestKeys(seed)).xWingSeed;
                const admitted = await readEnvironmentSecretLaunchAdmissionForHost({ credentials, serverId, serverHttpBaseUrl,
                    machineId: installation.machineId, installationId: installation.installationId,
                    environmentId: environment.id, environment: { content: opened.content, ...(!encrypted ? { plainContent: true } : {}) },
                    materialization: { kind: 'deployment', deploymentId }, actionOperationId: `operation-${deploymentId}`,
                    targetLinkId, context: { authority }, signal });
                try {
                    const launch = await prepareEnvironmentSecretBindingsForLaunch({ ...admitted,
                        environmentId: environment.id, machineId: installation.machineId, installationId: installation.installationId,
                        installationXWingSeed, phase: 'runtime', bindings: opened.content.bindings });
                    try {
                        expect(launch.env.OTHER_SECRET).toBe('other-prepared-value');
                        return launch.env.SECRET;
                    } finally { launch.dispose(); }
                } finally { await admitted.release?.(); }
            };
            await save();
            expect(await deploy('first')).toBe('one');
            vaultValue = 'two';
            expect(await deploy('second')).toBe('one');
            expect(await prepare({ input: { ...authored, expectedRevision: environment.revision,
                set: [{ purpose: 'variable', name: 'OTHER', phase: 'runtime', source: { kind: 'value', value: 'other' } }] }, context: {} }))
                .not.toHaveProperty('errorCode');
            expect(nativeVaultReads).toBe(1);
            await save();
            expect(await deploy('after-resave'), 'saving the same linked Saved Secret reads the changed vault value').toBe('two');
            expect(nativeVaultReads).toBe(2);
            expect(grants).toContainEqual(otherGrant);
            vaultUnavailable = true;
            const beforeFailure = { grants, writes: writes.length, artifacts: artifactWrites.length };
            expect(await prepare({ input: { ...authored, expectedRevision: environment.revision }, context: {} })).toMatchObject({
                ok: false, errorCode: 'secret_missing', failureCause: { phase: 'secrets.vault_read', errorCode: 'source_unavailable' },
            });
            expect({ grants, writes: writes.length, artifacts: artifactWrites.length }).toEqual(beforeFailure);
            expect(await deploy('after-refused-save')).toBe('two');
            expect(nativeVaultReads).toBe(3);
            if (secretAnchor) {
                const earlierGrant = await sealMachineSecretGrant({ issuer: { ...machineSecretGrantTestIssuer, homeId: serverId },
                    subject: { v: 1, kind: 'secret', environmentId: environment.id, machineId: installation.machineId,
                        installationId: installation.installationId, resourceId: 'credential', resourceRevision: 1 },
                    installationXWingPublicKey: Buffer.from(installation.xWingPublicKey, 'base64url'), secretMark,
                    content: { kind: 'secret', value: 'earlier-saved-value' } });
                grants = grants.map(grant => grant.kind === 'secret' && grant.resourceId === 'credential' ? earlierGrant : grant);
                expect(await deploy('pressed-with-earlier-grant', 'present_user')).toBe('earlier-saved-value');
                await expect(deploy('unattended-with-earlier-grant')).rejects.toMatchObject({ errorCode: 'client_required',
                    details: { requiredFact: 'environmentVariablesSavedForContent' } });
                expect(await prepare({ input: { ...authored, expectedRevision: environment.revision }, context: {} })).toMatchObject({
                    ok: false, errorCode: 'secret_missing', failureCause: { phase: 'secrets.vault_read', errorCode: 'source_unavailable' },
                });
                expect(grants).toContainEqual(earlierGrant);
                vaultUnavailable = false;
                await save();
                expect(await deploy('unattended-after-saving-earlier-grant-again')).toBe('two');
            }
            const artifact = await createCredentialedAccountArtifactStore(credentials)
                .read(environment.contentArtifactId, { prepareRecipients: false, includeSharedAudience: false });
            const opened = readDeploymentEnvironmentArtifactV1(environment, artifact);
            if (!opened.ok) throw new Error(opened.error);
            put('candidate', opened.content);
            const referencedSavedSecretRevisions = captureDeploymentBindingSavedSecretRevisionsV1(opened.content.bindings);
            const preparedSave = { ...input, expectedRevision: environment.revision, referencedSavedSecretRevisions };
            // Only the binding without a grant needs material from the native vault.
            grants = grants.filter(grant => grant.kind !== 'secret' || grant.resourceId !== 'credential');
            vaultUnavailable = true;
            const beforePreparedFailure = { grants, writes: writes.length, artifacts: artifactWrites.length };
            expect(await prepare({ input: preparedSave, context: {} })).toMatchObject({
                ok: false, errorCode: 'secret_missing', failureCause: { phase: 'secrets.vault_read', errorCode: 'source_unavailable' },
            });
            expect({ grants, writes: writes.length, artifacts: artifactWrites.length }).toEqual(beforePreparedFailure);
            vaultUnavailable = false;
            vaultValue = 'three';
            const saved = await prepare({ input: preparedSave, context: {} });
            expect(saved).toMatchObject({ referencedSavedSecretRevisions, grants: expect.arrayContaining([otherGrant]) });
            expect(await deploy('after-prepared-save')).toBe('three');
            expect(requestedResourceIds.slice(-2)).toEqual([['credential'], ['credential']]);
            return;
        }
        if (readAccessChild && managedDataLink) {
            const parent = readSetupParent!;
            const child = { action: 'deployments.bindings.set' as const, role: 'database.readAccess.bindings', input: authored };
            const settled = await invokeHostReviewedChildV1({ parent, child, context: replayContext,
                admittedReview: { action: child.action, role: child.role, surface: 'api' },
                execute: async (_input, childContext) => daemon.deploymentAction!('deployments.bindings.set', authored, childContext) });
            if (metadataRollback) {
                expect(environmentReads).toBe(1);
                expect(settled).toMatchObject({ ok: false, errorCode: 'database_transaction_timeout', effectAttempted: false,
                    failureCause: { phase: 'home.database.transaction', errorCode: 'database_transaction_timeout', httpStatus: 503 } });
                expect(bindingAdmissionReads).toBe(0);
                expect(materialReads).toBe(0);
                expect(writes).toHaveLength(0);
                return;
            }
            expect(settled, JSON.stringify({ settled, writes: writes.map(write => ({ ...write, grants: write.grants.map(grant => grant.kind) })) }))
                .toMatchObject({ ok: true });
            const written = writes.at(-1)!;
            const opened = readDeploymentEnvironmentArtifactV1(written, await createCredentialedAccountArtifactStore(credentials)
                .read(written.contentArtifactId, { prepareRecipients: false, includeSharedAudience: false }));
            // Provider Variables and the writer stay byte for byte; only the limited login is added.
            if (!opened.ok) throw new Error(opened.error);
            expect(opened.content.bindings).toEqual([providerVariable, incumbentWriter, ...bindings]);
            expect(written.targetLinkContent).toBeUndefined();
            // Only the controller receives the new login; provider Variables gain no Machine grant.
            expect(written.grants.map(grant => grant.kind)).toEqual(['secret']);
            return;
        }
        if (providerRuntime) {
            expect(await daemon.prepareHostReviewedChildren!({ actionId: 'deployments.bindings.set', input: authored, context: {} }))
                .toBeNull();
        }
        const result = await prepare({ input: providerRuntime ? authored : input, context: {} });
        if (managedDataLink) expect(dataRoleTargetLinkIdsByAdmission).toEqual([[managedDataLink.id]]);
        expect(result, JSON.stringify(result)).not.toHaveProperty('errorCode');
        if ('errorCode' in result) throw new Error(result.errorCode);
        if (providerRuntime) {
            expect(result.targetLinkContent).toBeUndefined();
            expect(result.referencedSavedSecretRevisions).toEqual([{ resourceId: 'credential', revision: 1,
                requiredBindings: [{ purpose: 'dataRole' }] }]);
            const opened = readDeploymentEnvironmentArtifactV1(result,
                await createCredentialedAccountArtifactStore(credentials).read(result.contentArtifactId, {
                    prepareRecipients: false, includeSharedAudience: false,
                }));
            expect(opened).toMatchObject({ ok: true, content: { bindings: [providerVariable, ...bindings] } });
        }
        grants = result.grants;
        expect(materialReads).toBe(1);
        expect(nativeVaultReads).toBe(external ? 1 : 0);
        expect(JSON.stringify(result).includes('private-runtime-value')).toBe(false);
        if (managedDataLink) {
            expect(result.grants).toHaveLength(1);
            expect(await openMachineSecretGrant({ grant: result.grants[0]!, machineId: controller.machineId,
                installationId: controller.installationId, installationXWingSeed: (await machineSecretGrantTestKeys(controllerSeed)).xWingSeed }))
                .toEqual({ kind: 'secret', value: 'private-runtime-value' });
        } else {
            const prepared = readDeploymentEnvironmentArtifactV1(result,
                await createCredentialedAccountArtifactStore(credentials).read(result.contentArtifactId, {
                    prepareRecipients: false, includeSharedAudience: false }));
            if (!prepared.ok) throw new Error(prepared.error);
            expect(prepared.content).toHaveProperty('futureSettings', futureSettings);
            const launch = await prepareEnvironmentSecretBindingsForLaunch({ environmentId: detail.environment.id,
                machineId: installation.machineId, installationId: installation.installationId,
                installationXWingSeed: (await machineSecretGrantTestKeys(seed)).xWingSeed, phase: 'runtime', bindings: prepared.content.bindings, grants,

                async assertCurrent() {} });
            expect(launch.env.SECRET === 'private-runtime-value').toBe(true);
            launch.dispose();
        }
        if (managedDataLink) return;
        // The CAS now points to the prepared content, still using the same installed subjects.
        put(detail.environment.contentArtifactId, content);
        const retained = await prepare({ input, context: {} });
        expect(retained).not.toHaveProperty('errorCode');
        if ('errorCode' in retained) throw new Error(retained.errorCode);
        expect(retained.grants.every((grant: MachineSecretGrantV1, index: number) => grant.sealedContent === grants[index].sealedContent)).toBe(true);
        expect(materialReads).toBe(1);
        expect(nativeVaultReads).toBe(external ? 1 : 0);
        const beforeIncomplete = materialReads;
        const beforeIncompleteWrites = writes.length;
        expect(await prepare({ input: { ...input, referencedSavedSecretRevisions: [] }, context: {} }))
            .toMatchObject({ ok: false, errorCode: 'deployment_invalid' });
        expect(materialReads).toBe(beforeIncomplete);
        expect(writes).toHaveLength(beforeIncompleteWrites);
        expect(await prepare({ input: { ...input, expectedRevision: environment.revision + 1 }, context: {} }))
            .toMatchObject({ ok: false, errorCode: 'deployment_conflict' });
        expect(materialReads).toBe(beforeIncomplete);
        expect(writes).toHaveLength(beforeIncompleteWrites);
        if (!placementChange) {
            // The encrypted host must enforce the same bindings-only writer
            // boundary that the server can inspect for plain content.
            for (const candidate of [
                { ...content, name: 'Configuration changed outside bindings' },
                { ...content, futureSettings: { limits: [null, { enabled: false }] } },
                { ...content, ownServer: { rollout: 'startFirst' as const, autoRestorePreviousRelease: false } },
            ]) {
                put('candidate', candidate);
                expect(await prepare({ input, context: {} })).toMatchObject({ ok: false, errorCode: 'deployment_invalid' });
                expect(materialReads).toBe(beforeIncomplete);
                expect(writes).toHaveLength(beforeIncompleteWrites);
            }
            put('candidate', content);
            // Sharing a retained runtime envelope is not admission for an
            // operational owner or its addressed slot.
            const source = { kind: 'secret' as const, ref, resourceRevision: 1 };
            const unadmitted: { binding: EnvironmentSecretBindingV1; errorCode: string }[] = [
                { binding: { purpose: 'domainCredential', domainId: 'unadmitted-domain', role: 'privateKey', source },
                    errorCode: 'secret_missing' },
                { binding: { purpose: 'dataRole', service: 'unadmitted-database', role: 'readOnlyPassword', source },
                    errorCode: 'target_mismatch' },
                { binding: { purpose: 'dataRole', targetLinkId: 'unadmitted-managed-database', role: 'readOnlyPassword', source },
                    errorCode: 'deployment_access_denied' },
            ];
            for (const { binding, errorCode } of unadmitted) {
                put('candidate', { ...content, bindings: [...bindings, binding] });
                expect(await prepare({ input, context: {} })).toMatchObject({ ok: false, errorCode });
                expect(materialReads).toBe(beforeIncomplete);
                expect(writes).toHaveLength(beforeIncompleteWrites);
            }
            put('candidate', content);
            const backupBindings = (['repositoryPassword', 'accessKeyId', 'secretAccessKey'] as const).map(role => ({
                purpose: 'backupDestination' as const, configKey: 'destination' as const, role,
                source: { kind: 'secret' as const, ref, resourceRevision: 1 },
            }));
            const backupResult = await prepare({ input: { serverId, environmentId: environment.id,
                expectedRevision: environment.revision, set: backupBindings,
                remove: [{ purpose: 'variable', name: 'SECRET', phase: 'runtime' }] }, context: {} });
            expect(backupResult).not.toHaveProperty('errorCode');
            if ('errorCode' in backupResult) throw new Error(backupResult.errorCode);
            expect(readDeploymentEnvironmentArtifactV1(backupResult,
                await createCredentialedAccountArtifactStore(credentials).read(backupResult.contentArtifactId,
                    { prepareRecipients: false, includeSharedAudience: false })))
                .toMatchObject({ ok: true, content: { bindings: backupBindings } });
            expect(backupResult.grants).toHaveLength(1);
            const authored = { serverId, environmentId: environment.id, expectedRevision: environment.revision,
                set: [{ purpose: 'variable' as const, name: 'SELECTED', phase: 'runtime' as const,
                    source: { kind: 'secret' as const, ref: 'person_selects' as const } }], remove: [] };
            const beforePendingSelectionWrites = writes.length;
            expect(await prepare({ input: authored, context: {} })).toMatchObject({ ok: false, errorCode: 'client_required' });
            expect(materialReads).toBe(beforeIncomplete);
            expect(writes).toHaveLength(beforePendingSelectionWrites);
            const exact = { ...authored, set: [{ purpose: 'variable' as const, name: 'COPIED', phase: 'runtime' as const,
                source: { kind: 'secret' as const, ref, resourceRevision: 1 } }],
                remove: [{ purpose: 'variable' as const, name: 'SECRET', phase: 'runtime' as const }] };
            const beforeAuthoredReads = environmentReads;
            const authoredResult = await prepare({ input: exact, context: {} });
            expect(authoredResult).not.toHaveProperty('errorCode');
            if ('errorCode' in authoredResult) throw new Error(authoredResult.errorCode);
            expect(environmentReads - beforeAuthoredReads).toBe(1);
            expect(artifactWrites).toHaveLength(2);
            expect(authoredResult.contentArtifactId).toBe(artifactWrites.at(-1));
            expect(authoredResult.contentArtifactId).not.toBe(environment.contentArtifactId);
            const opened = readDeploymentEnvironmentArtifactV1(authoredResult,
                await createCredentialedAccountArtifactStore(credentials).read(authoredResult.contentArtifactId,
                    { prepareRecipients: false, includeSharedAudience: false }));
            expect(opened).toMatchObject({ ok: true, content: { ...content,
                bindings: [{ ...exact.set[0], grantRef: expect.any(String) }] } });
            if (!opened.ok) throw new Error(opened.error);
            const copied = await prepareEnvironmentSecretBindingsForLaunch({ environmentId: environment.id,
                machineId: installation.machineId, installationId: installation.installationId,
                installationXWingSeed: (await machineSecretGrantTestKeys(seed)).xWingSeed, phase: 'runtime', bindings: opened.content.bindings, grants: authoredResult.grants,

                async assertCurrent() {} });
            expect(copied.env.COPIED).toBe('private-runtime-value');
            copied.dispose();
            expect(materialReads).toBe(beforeIncomplete);
            expect(JSON.stringify(authoredResult)).not.toContain('private-runtime-value');
            if (registrySignIn) {
                const targetLinkId = environment.runtimeTargetLinkId;
                if (!targetLinkId) throw new Error('Expected the saved runtime link');
                const registry = { purpose: 'registry', targetLinkId, registryOrigin: 'https://ghcr.io', access: 'pull',
                    source: { kind: 'secret', ref, resourceRevision: 1 } } as const;
                const written = await prepare({ input: { serverId, environmentId: environment.id,
                    expectedRevision: environment.revision, set: [registry], remove: [] }, context: {} });
                if ('errorCode' in written) {
                    const phase = 'failureCause' in written ? written.failureCause?.phase : undefined;
                    throw new Error(`${written.errorCode} (${phase ?? 'no phase'})`);
                }
                const artifact = await createCredentialedAccountArtifactStore(credentials).read(written.contentArtifactId,
                    { prepareRecipients: false, includeSharedAudience: false });
                expect(readDeploymentEnvironmentArtifactV1(written, artifact)).toMatchObject({
                    ok: true, content: { bindings: expect.arrayContaining([registry]) },
                });
                expect(documents.get(written.contentArtifactId)).toMatchObject({ encryptionMode: mode,
                    dataEncryptionKey: encrypted ? expect.not.stringMatching(ARTIFACT_PLAIN_DATA_KEY_MARKER) : ARTIFACT_PLAIN_DATA_KEY_MARKER });
                expect(JSON.stringify(written)).not.toContain('private-runtime-value');
            }
            const beforeRefusal = { artifacts: artifactWrites.length, writes: writes.length, materials: materialReads };
            expect(await prepare({ input: { ...exact, expectedRevision: environment.revision + 1 }, context: {} }))
                .toMatchObject({ ok: false, errorCode: 'deployment_conflict' });
            const capabilities = environment.capabilities;
            environment = { ...environment, capabilities: { ...capabilities, manageBindings: false } };
            expect(await prepare({ input: exact, context: {} }))
                .toMatchObject({ ok: false, errorCode: 'deployment_access_denied' });
            environment = { ...environment, capabilities };
            bindingSecretMissing = true;
            expect(await prepare({ input: exact, context: {} })).toMatchObject({ ok: false, errorCode: 'secret_missing',
                failureCause: { phase: 'deployment.secret_launch.admission', httpStatus: 404 } });
            bindingSecretMissing = false;
            current = false;
            expect(await prepare({ input: exact, context: {} })).toMatchObject({ ok: false, errorCode: 'action_forbidden' });
            current = true;
            const cancelled = new AbortController();
            cancelled.abort();
            expect(await prepare({ input: exact, context: { signal: cancelled.signal } }))
                .toMatchObject({ ok: false, errorCode: 'cancelled' });
            expect({ artifacts: artifactWrites.length, writes: writes.length, materials: materialReads }).toEqual(beforeRefusal);
            return;
        }

        const placementResult = await daemon.deploymentAction!('deployments.environments.update', { serverId,
            environmentId: environment.id, expectedRevision: environment.revision,
            contentArtifactId: environment.contentArtifactId, contentHeaderVersion: environment.contentHeaderVersion,
            contentBodyVersion: environment.contentBodyVersion, patch: { buildMachineId: installation.machineId } }, {});
        expect(placementResult, JSON.stringify(placementResult)).toMatchObject({ ok: true });
        expect(placementWrites).toHaveLength(1);
        expect(placementWrites[0], 'the default daemon must prepare future grants before its one placement CAS')
            .toMatchObject({ patch: { buildMachineId: installation.machineId },
                preparedBindings: { grants: expect.any(Array), referencedSavedSecretRevisions: [{ resourceId: 'credential', revision: 1 }] } });
        const moved = await prepare({ input: { ...input, expectedRevision: environment.revision }, context: {} });
        expect(moved).not.toHaveProperty('errorCode');
        if ('errorCode' in moved) throw new Error(moved.errorCode);
        const movedContent = readDeploymentEnvironmentArtifactV1(moved,
            await createCredentialedAccountArtifactStore(credentials).read(moved.contentArtifactId, {
                prepareRecipients: false, includeSharedAudience: false }));
        if (!movedContent.ok) throw new Error(movedContent.error);
        const build = await prepareEnvironmentSecretBindingsForLaunch({ environmentId: environment.id,
            machineId: installation.machineId, installationId: installation.installationId,
            installationXWingSeed: (await machineSecretGrantTestKeys(seed)).xWingSeed, phase: 'build', bindings: movedContent.content.bindings, grants: moved.grants,

            async assertCurrent() {} });
        expect(build.env.BUILD_SECRET).toBe('private-runtime-value');
        build.dispose();
    });
});

it('[R3]: overlaps platform link artifact read with environment read and overlaps target link + environment artifact creation', async () => {
    const detail = createDeploymentEnvironmentDetailV1();
    const service = { pluginId: 'com.example.railway', localId: 'railway' };
    const platformLink = createDeploymentTargetLinkHeaderV1({
        id: 'platform-runtime-link',
        environmentId: detail.environment.id,
        role: 'runtime',
        targetKind: 'railway',
        source: { kind: 'plugin', contribution: service },
        machines: [],
        members: [],
        contentArtifactId: 'platform-link-artifact-id',
        contentHeaderVersion: 1,
        contentBodyVersion: 1,
    });
    const environment = { ...detail.environment, runtimeTargetLinkId: platformLink.id, capabilities: { ...detail.environment.capabilities, manageBindings: true } };
    const linkContent = {
        providerIdentity: { providerAccountId: 'team', providerResourceId: 'project', providerEnvironment: 'main' },
        providerEnvironment: { kind: 'native' as const, selection: { branchId: 'main' } },
        credentialPrincipal: {
            kind: 'account' as const,
            accountId: 'owner',
            purpose: { consumer: { ...service, localId: 'projects-link' }, purpose: 'deploy' as const },
            target: { kind: 'account' as const, account: { service, accountId: 'token' } },
        },
        futureTargetLinkField: { settings: ['keep', null] },
        ownedVariables: [] as Array<{ key: string; providerId: string; desiredRevision: number }>,
    };

    const axiosSpy = vi.spyOn(axios, 'request').mockResolvedValue({
        status: 200,
        data: { ok: true, environment, targetLinks: [platformLink] },
    } as never);
    onTestFinished(() => axiosSpy.mockRestore());

    let releaseEnvRead!: () => void;
    let envReadPending = false;
    let linkReadStartedWhileEnvPending = false;
    const envReadGate = new Promise<void>(resolve => { releaseEnvRead = resolve; });

    let releaseFirstCreate!: () => void;
    let firstCreatePending = false;
    let secondCreateStartedWhileFirstPending = false;
    const firstCreateGate = new Promise<void>(resolve => { releaseFirstCreate = resolve; });
    let createSeq = 0;
    let savedLink: unknown;

    const accountArtifacts = {
        async read(id: string) {
            if (id === environment.contentArtifactId) {
                envReadPending = true;
                await envReadGate;
                envReadPending = false;
                return {
                    artifactId: id,
                    revision: { headerVersion: 1, bodyVersion: 1 },
                    header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: detail.content.name },
                    body: JSON.stringify(detail.content),
                    storageMode: 'plain' as const,
                };
            }
            if (id === platformLink.contentArtifactId) {
                linkReadStartedWhileEnvPending = envReadPending;
                releaseEnvRead();
                return {
                    artifactId: id,
                    revision: { headerVersion: 1, bodyVersion: 1 },
                    header: { kind: DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, title: detail.content.name },
                    body: JSON.stringify(linkContent),
                    storageMode: 'plain' as const,
                };
            }
            throw new Error(`unexpected artifact read: ${id}`);
        },
        async create(req: { header: { kind: string }; body: string }) {
            if (req.header.kind === DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1) savedLink = JSON.parse(req.body);
            const seq = ++createSeq;
            if (seq === 1) {
                firstCreatePending = true;
                await firstCreateGate;
                firstCreatePending = false;
            } else if (seq === 2) {
                secondCreateStartedWhileFirstPending = firstCreatePending;
                releaseFirstCreate();
            }
            return {
                artifactId: `created-${seq}-${req.header.kind}`,
                revision: { headerVersion: 1, bodyVersion: 1 },
            };
        },
    };

    const prepare = createPrepareDeploymentBindingsForHost({
        credentials: { token: 'test-token', encryption: { type: 'legacy', secret: new Uint8Array(32) } } as StoredCredentials,
        accountArtifacts: accountArtifacts as never,
        serverId: 'home',
        serverHttpBaseUrl: 'http://127.0.0.1:1',
        machineId: 'machine-1',
        resolveRequestHeaders: () => ({ Authorization: 'Bearer test-token' }),
        preparePlatformBindings: async ({ linkContent: opened }) => ({
            linkContent: { ...opened, ownedVariables: [{ key: 'APP_URL', providerId: 'env_app_url', desiredRevision: 2 }] },
            providerVariables: { v: 1, variables: [{ key: 'APP_URL', providerId: 'env_app_url', present: true, secret: false, owned: true, drift: 'current' }], failures: [], persisted: false },
        }),
    });

    const pending = prepare({
        input: {
            serverId: 'home',
            environmentId: environment.id,
            expectedRevision: environment.revision,
            set: [{ purpose: 'variable', name: 'APP_URL', phase: 'runtime', source: { kind: 'value', value: 'https://example.com' } }],
            remove: [],
        },
        context: {},
    });

    // Fallback releases so RED test fails cleanly on assertion instead of timing out.
    setTimeout(() => {
        if (!linkReadStartedWhileEnvPending) releaseEnvRead();
    }, 30);
    setTimeout(() => {
        if (!secondCreateStartedWhileFirstPending) releaseFirstCreate();
    }, 60);

    const prepared = await pending;
    expect(prepared, JSON.stringify(prepared)).not.toHaveProperty('errorCode');
    expect(linkReadStartedWhileEnvPending).toBe(true);
    expect(secondCreateStartedWhileFirstPending).toBe(true);
    expect(savedLink).toMatchObject({ futureTargetLinkField: linkContent.futureTargetLinkField,
        ownedVariables: [{ key: 'APP_URL', providerId: 'env_app_url', desiredRevision: 2 }] });
});

it('allows a PAT with admitted accountArtifacts to prepare non-secret bindings without borrowing daemon Saved Secret custody, while refusing secret bindings with client_required', async () => {
    const detail = createDeploymentEnvironmentDetailV1();
    const environment = { ...detail.environment, buildMachineId: undefined };
    const { targetLinks, content } = detail;
    const targetLinkHeaders = targetLinks.map(entry => entry.targetLink);
    const seed = new Uint8Array(32).fill(41);
    const keys = nacl.sign.keyPair.fromSeed(seed);
    const installation = {
        machineId: 'machine-1',
        installationId: 'installation-1',
        ...(await machineSecretGrantTestKeys(seed)).wire,
    };
    vi.spyOn(identityStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({
        version: 1,
        installationId: installation.installationId,
        publicKey: Buffer.from(keys.publicKey).toString('base64url'),
        privateKey: Buffer.from(keys.secretKey).toString('base64url'),
        createdAt: 1,
    });
    const patArtifacts = {
        read: async (artifactId: string) => {
            if (artifactId !== environment.contentArtifactId) throw new Error(`unexpected artifact read: ${artifactId}`);
            return {
                artifactId,
                header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Staging' },
                body: JSON.stringify(content),
                revision: { headerVersion: 1, bodyVersion: 1 },
            };
        },
        create: async () => ({ artifactId: 'created-pat-env', revision: { headerVersion: 1, bodyVersion: 1 } }),
    };
    const patAuthorization = {
        v: 1 as const,
        token: 'pat-root-token',
        binding: {
            serverIdentityId: 'home',
            accountId: 'requester-pat',
            custodianAccountId: 'owner',
            machineId: 'machine-1',
            installationId: 'installation-1',
            actionId: 'deployments.bindings.set',
            requestId: 'req-pat-bindings',
            requestEnvelopeDigest: 'A'.repeat(43),
            target: { kind: 'machine' as const, machineId: 'machine-1' },
            credentialId: '00000000-0000-4000-8000-000000000042',
            grant: { v: 1 as const, mode: 'full' as const },
            accountEncryptionMode: 'plain' as const,
        },
    };
    Object.defineProperty(patAuthorization, 'requesterHttpProjection', {
        value: {
            accountId: 'requester-pat',
            serverId: 'home',
            serverIdentityId: 'home',
            serverHttpBaseUrl: 'http://127.0.0.1:1',
            accountEncryptionMode: 'plain',
            isCurrent: async () => true,
            createRequestHeaders: async () => ({ Authorization: 'Bearer pat-signed' }),
        },
        enumerable: false,
    });
    const preparedPat = await import('@/daemon/sessionEncryption/requesterAccountActionProjection')
        .then(mod => mod.prepareApiTokenDeploymentAccountProjection(patAuthorization as never));
    expect(preparedPat).not.toBeNull();

    vi.spyOn(axios, 'request').mockImplementation(async config => {
        if (config.url?.includes('/secret-launch-admission')) {
            return {
                status: 200,
                data: EnvironmentSecretLaunchAdmissionResultV1Schema.parse({
                    ok: true,
                    grants: [],
                    bindingPreparation: {
                        runtimeInstallations: [installation],
                    },
                }),
            };
        }
        if (config.url?.includes(`/v1/deployments/environments/${environment.id}`)) {
            return { status: 200, data: { ok: true, environment, targetLinks: targetLinkHeaders } };
        }
        throw new Error(`Unexpected request ${config.method} ${config.url}`);
    });
    vi.spyOn(axios, 'get').mockImplementation(async url => {
        if (url.includes(`/v1/deployments/environments/${environment.id}`)) {
            return { status: 200, data: { ok: true, environment, targetLinks: targetLinkHeaders } };
        }
        if (url.includes('/v1/account/encryption/currentness')) return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
        if (url.includes('/v1/features/authenticated')) {
            return { status: 200, data: { features: {}, capabilities: {} } };
        }
        if (url.includes(`/v1/artifacts/${environment.contentArtifactId}`)) {
            return {
                status: 200,
                data: {
                    id: environment.contentArtifactId,
                    ownerAccountId: 'requester-pat',
                    access: 'owner',
                    publicAudience: 'none',
                    encryptionMode: 'plain',
                    dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                    header: encodePlainArtifactStoredContent({ kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Staging' }),
                    body: encodePlainArtifactStoredContent({ body: JSON.stringify(content) }),
                    headerVersion: 1,
                    bodyVersion: 1,
                    seq: 1,
                    createdAt: 1,
                    updatedAt: 1,
                },
            };
        }
        throw new Error(`Unexpected GET ${url}`);
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
        if (url.endsWith('/v1/artifacts')) {
            const payload = body as { id?: string };
            return { status: 200, data: { id: payload?.id ?? 'created-pat-env', headerVersion: 1, bodyVersion: 1 } };
        }
        throw new Error(`Unexpected POST ${url}`);
    });
    const daemonToken = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    const daemonSavedSecretSpy = vi.fn(() => { throw new Error('must not read daemon Saved Secret custody'); });
    const prepare = createPrepareDeploymentBindingsForHost({
        credentials: { token: daemonToken, encryption: null } as StoredCredentials,
        accountArtifacts: patArtifacts as never,
        savedSecretOperationContext: {
            credentials: { token: daemonToken, encryption: null } as StoredCredentials,
            serverHttpBaseUrl: 'http://127.0.0.1:1',
            isCurrent: async () => true,
            readSnapshot: daemonSavedSecretSpy,
        } as never,
        serverId: 'home',
        serverHttpBaseUrl: 'http://127.0.0.1:1',
        machineId: 'machine-1',
        resolveRequestHeaders: () => ({ Authorization: 'Bearer pat-signed' }),
    });

    try {
        // 1. Literal value binding (no Saved Secret materialization) succeeds for an admitted PAT.
        const literalResult = await prepare({
            input: {
                serverId: 'home',
                environmentId: environment.id,
                expectedRevision: environment.revision,
                set: [{ purpose: 'variable', name: 'PUBLIC_MODE', phase: 'runtime', source: { kind: 'value', value: 'demo' } }],
                remove: [],
            },
            context: { externalActionExecutionAuthorization: patAuthorization as never },
        });
        expect(literalResult, JSON.stringify(literalResult)).not.toHaveProperty('errorCode');
        expect(daemonSavedSecretSpy).not.toHaveBeenCalled();

        // 2. Saved Secret reference binding still fails closed with client_required (never borrows daemon custody).
        const secretResult = await prepare({
            input: {
                serverId: 'home',
                environmentId: environment.id,
                expectedRevision: environment.revision,
                set: [{ purpose: 'variable', name: 'SECRET_TOKEN', phase: 'runtime',
                    source: { kind: 'secret', ref: formatSharedSavedSecretRefV1('00000000-0000-4000-8000-000000000099'), resourceRevision: 1 } }],
                remove: [],
            },
            context: { externalActionExecutionAuthorization: patAuthorization as never },
        });
        expect(secretResult).toMatchObject({ ok: false, errorCode: 'client_required' });
        expect(daemonSavedSecretSpy).not.toHaveBeenCalled();
    } finally {
        preparedPat?.dispose();
    }
});

it.each(['plain', 'e2ee'] as const)(
    'drops retired managed data-role bindings during an ordinary %s bindings save while refusing explicit retired-link sets',
    async (mode) => {
        const detail = createDeploymentEnvironmentDetailV1();
        const serverId = `srv_ordinary_retired_${mode}`;
        const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner', mode })).toString('base64url')}.signature`;
        const machineKey = new Uint8Array(32).fill(49);
        const credentials: StoredCredentials = {
            token,
            encryption: mode === 'plain' ? null : {
                type: 'dataKey',
                machineKey,
                publicKey: nacl.box.keyPair.fromSecretKey(machineKey).publicKey,
                contentRoot: deriveAccountContentRootV2(machineKey),
            },
        };
        const currentness = mode === 'e2ee'
            ? await createAccountSealCurrentnessFixture(credentials, serverId)
            : createAccountEncryptionCurrentnessFixture({ mode });
        const resource = await createResourceDataKey({ suite: 'legacy', purpose: 'saved-secret', credentials, mode });
        const encode = (value: unknown) => resource.mode === 'plain'
            ? encodePlainArtifactStoredContent(value)
            : encodeBase64(encryptWithDataKey(value, resource.dataKey));
        const serverHttpBaseUrl = 'https://home.test';
        const seed = new Uint8Array(32).fill(35);
        const keys = nacl.sign.keyPair.fromSeed(seed);
        const installation = {
            machineId: 'machine-a',
            installationId: 'installation-a',
            ...(await machineSecretGrantTestKeys(seed)).wire,
        };
        const controllerSeed = new Uint8Array(32).fill(36);
        const controllerKeys = nacl.sign.keyPair.fromSeed(controllerSeed);
        const controller = {
            machineId: 'machine-controller',
            installationId: 'installation-controller',
            ...(await machineSecretGrantTestKeys(controllerSeed)).wire,
        };
        vi.spyOn(identityStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({
            version: 1,
            installationId: installation.installationId,
            publicKey: Buffer.from(keys.publicKey).toString('base64url'),
            privateKey: Buffer.from(keys.secretKey).toString('base64url'),
            createdAt: 1,
        });
        vi.spyOn(identityStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
        const retiredDataLink = createDeploymentTargetLinkHeaderV1({
            id: 'retired-neon-link',
            environmentId: detail.environment.id,
            role: 'data',
            targetKind: 'neon',
            machines: [],
            members: [],
            detachedAtMs: 1_700_000_000_000,
            source: { kind: 'plugin', contribution: { pluginId: 'happier.deploy.neon', localId: 'database' } },
        });
        const activeDataLink = createDeploymentTargetLinkHeaderV1({
            id: 'active-neon-link',
            environmentId: detail.environment.id,
            role: 'data',
            targetKind: 'neon',
            machines: [],
            members: [],
            source: { kind: 'plugin', contribution: { pluginId: 'happier.deploy.neon', localId: 'database' } },
        });
        const environment = {
            ...detail.environment,
            serverId,
            buildMachineId: undefined,
            runtimeTargetLinkId: undefined,
        };
        const ref = formatSharedSavedSecretRefV1('saved-reader');
        detail.content.bindings = [{
            purpose: 'dataRole',
            targetLinkId: retiredDataLink.id,
            role: 'readOnlyPassword',
            source: { kind: 'secret', ref, resourceRevision: 1 },
        }];
        const existingGrant = await sealMachineSecretGrant({
            issuer: { homeId: serverId, accountId: 'owner' },
            subject: {
                v: 1,
                kind: 'secret',
                environmentId: environment.id,
                machineId: controller.machineId,
                installationId: controller.installationId,
                resourceId: 'saved-reader',
                resourceRevision: 1,
            },
            installationXWingPublicKey: Buffer.from(controller.xWingPublicKey, 'base64url'),
            content: { kind: 'secret', value: 'postgresql://reader:secret@neon.test/app' },
        });
        const storedSecret = resource.mode === 'plain'
            ? sealSavedSecretResourceStoredContentV1({
                resourceId: 'saved-reader',
                mode: 'plain',
                content: { v: 1, name: 'Saved Reader', kind: 'password', value: 'postgresql://reader:secret@neon.test/app' },
            })
            : sealSavedSecretResourceStoredContentV1({
                resourceId: 'saved-reader',
                mode: 'e2ee',
                content: { v: 1, name: 'Saved Reader', kind: 'password', value: 'postgresql://reader:secret@neon.test/app' },
                resourceDataKey: resource.dataKey,
                randomBytes: getRandomBytes,
            });
        const documents = new Map<string, unknown>();
        documents.set(detail.environment.contentArtifactId, {
            id: detail.environment.contentArtifactId,
            ownerAccountId: 'owner',
            access: 'owner',
            publicAudience: 'none',
            encryptionMode: mode,
            dataEncryptionKey: resource.mode === 'plain' ? ARTIFACT_PLAIN_DATA_KEY_MARKER : resource.dataEncryptionKey,
            header: encode({ kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Staging' }),
            body: encode({ body: JSON.stringify(detail.content) }),
            headerVersion: 1,
            bodyVersion: 1,
            seq: 1,
            createdAt: 1,
            updatedAt: 1,
        });
        const admittedDataRoleLinkIds: string[][] = [];
        vi.spyOn(axios, 'get').mockImplementation(async (url) => {
            if (new URL(url, serverHttpBaseUrl).pathname === '/v1/account/encryption/currentness') return { status: 200, data: currentness };
            if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode, updatedAt: 0 } };
            if (url.endsWith('/v1/account/saved-secrets/resources/materials')) {
                return {
                    status: 200,
                    data: {
                        resources: [{
                            resourceId: 'saved-reader',
                            encryptionMode: mode,
                            recipientEnvelope: resource.mode === 'plain' ? null : {
                                encryptedDataKey: resource.dataEncryptionKey,
                                recipientContentPublicKeyFingerprint: 'owner-content-key',
                            },
                            entry: {
                                ref,
                                source: 'shared_resource',
                                relationship: 'owner',
                                name: 'Saved Reader',
                                kind: 'password',
                                ownerAccountId: 'owner',
                                revision: 1,
                                materialStatus: 'ready',
                                capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true },
                            },
                            storedContent: storedSecret,
                        }],
                    },
                };
            }
            if (url.includes('/v1/artifacts/')) {
                const document = documents.get(decodeURIComponent(new URL(url).pathname.split('/').at(-1)!));
                return { status: document ? 200 : 404, data: document ?? {} };
            }
            return { status: 404, data: {} };
        });
        vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown) => {
            expect(url).toBe(`${serverHttpBaseUrl}/v1/artifacts`);
            const record = body as { id: string };
            documents.set(record.id, {
                ...record,
                ownerAccountId: 'owner',
                access: 'owner',
                publicAudience: 'none',
                encryptionMode: mode,
                headerVersion: 1,
                bodyVersion: 1,
                seq: 1,
                createdAt: 1,
                updatedAt: 1,
            });
            return { status: 200, data: { id: record.id, headerVersion: 1, bodyVersion: 1 } };
        });
        vi.spyOn(axios, 'request').mockImplementation(async (config) => {
            if (config.url?.endsWith('/secret-launch-admission')) {
                const admission = EnvironmentSecretAdmissionRequestV1Schema.parse(config.data);
                const linkIds = 'kind' in admission
                    ? admission.kind === 'clientBindings' ? admission.dataRoleTargetLinkIds ?? [] : []
                    : admission.materialization.kind === 'bindings' ? admission.materialization.dataRoleTargetLinkIds ?? [] : [];
                admittedDataRoleLinkIds.push([...linkIds]);
                if (linkIds.some(id => id !== activeDataLink.id)) {
                    return {
                        status: 403,
                        data: EnvironmentSecretLaunchAdmissionResultV1Schema.parse({ ok: false, error: 'deployment_access_denied' }),
                    };
                }
                return {
                    status: 200,
                    data: {
                        ok: true,
                        grants: [existingGrant],
                        bindingPreparation: {
                            runtimeInstallations: [],
                            controllerInstallation: controller,
                        },
                    },
                };
            }
            return {
                status: 200,
                data: { ok: true, environment, targetLinks: [retiredDataLink, activeDataLink] },
            };
        });
        const operation = createInvocationSavedSecretOperationContextV1({
            credentials,
            serverHttpBaseUrl,
            snapshot: {
                source: 'network',
                settings: accountSettingsParse({}),
                settingsVersion: 1,
                loadedAtMs: 1,
                settingsSecretsReadKeys: [],
                scopeKey: resolveAccountSettingsScopeKey({ token: token }),
            },
            async isCurrent() { return true; },
        });
        const prepare = createPrepareDeploymentBindingsForHost({
            credentials,
            ...(mode === 'e2ee' ? { accountArtifacts: createCredentialedAccountArtifactStore(credentials, { serverIdentityId: serverId }) } : {}),
            serverId,
            serverHttpBaseUrl,
            machineId: installation.machineId,
            savedSecretOperationContext: operation,
            resolveRequestHeaders: () => ({ Authorization: `Bearer ${token}` }),
        });
        const prepared = await prepare({
            input: {
                serverId,
                environmentId: environment.id,
                expectedRevision: environment.revision,
                set: [{
                    purpose: 'dataRole',
                    targetLinkId: activeDataLink.id,
                    role: 'readOnlyPassword',
                    source: { kind: 'secret', ref, resourceRevision: 1 },
                }],
                remove: [],
            },
            context: { surface: 'cli', authority: 'present_user' },
        });
        expect(prepared, JSON.stringify(prepared)).not.toHaveProperty('errorCode');
        expect(admittedDataRoleLinkIds).toEqual([[activeDataLink.id]]);

        const explicitRetired = await prepare({
            input: {
                serverId,
                environmentId: environment.id,
                expectedRevision: environment.revision,
                set: [{
                    purpose: 'dataRole',
                    targetLinkId: retiredDataLink.id,
                    role: 'readOnlyPassword',
                    source: { kind: 'secret', ref, resourceRevision: 1 },
                }],
                remove: [],
            },
            context: { surface: 'cli', authority: 'present_user' },
        });
        expect(explicitRetired).toMatchObject({ ok: false, errorCode: 'deployment_access_denied' });
        expect(admittedDataRoleLinkIds).toEqual([[activeDataLink.id], [retiredDataLink.id]]);
    },
);

it('starts the value an encrypted Environment\'s secrets are saved for with its variables, and keeps it', async () => {
    const detail = createDeploymentEnvironmentDetailV1();
    const serverId = 'srv_secret_anchor', serverHttpBaseUrl = 'https://home.test';
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    const machineKey = new Uint8Array(32).fill(49);
    const credentials: StoredCredentials = { token, encryption: { type: 'dataKey', machineKey,
        publicKey: nacl.box.keyPair.fromSecretKey(machineKey).publicKey, contentRoot: deriveAccountContentRootV2(machineKey) } };
    const currentness = await createAccountSealCurrentnessFixture(credentials, serverId);
    const documents = new Map<string, Record<string, unknown>>();
    let mode: 'e2ee' | 'plain' = 'e2ee';
    vi.spyOn(axios, 'get').mockImplementation(async url => {
        const { pathname } = new URL(url, serverHttpBaseUrl);
        if (pathname === '/v1/account/encryption/currentness') return { status: 200, data: mode === 'plain'
            ? createAccountEncryptionCurrentnessFixture({ mode }) : currentness };
        if (pathname === '/v1/account/encryption') return { status: 200, data: { mode, updatedAt: 0 } };
        const document = documents.get(pathname.split('/').at(-1)!);
        return document ? { status: 200, data: document } : { status: 404, data: {} };
    });
    vi.spyOn(axios, 'post').mockImplementation(async (_url, body: unknown) => {
        const record = body as { id: string };
        documents.set(record.id, { ...record, ownerAccountId: 'owner', access: 'owner', publicAudience: 'none', encryptionMode: mode,
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 });
        return { status: 200, data: { id: record.id, headerVersion: 1, bodyVersion: 1 } };
    });
    const storeFor = (person: StoredCredentials) => createCredentialedAccountArtifactStore(person, { serverIdentityId: serverId });
    let artifacts = storeFor(credentials);
    const environment = { ...detail.environment, serverId, owner: { kind: 'account' as const, accountId: 'owner' }, buildMachineId: undefined, runtimeTargetLinkId: undefined as string | undefined,
        contentHeaderVersion: 1, contentBodyVersion: 1 };
    const running = createDeploymentReceiptDetailV1();
    let readRunning = async (): Promise<typeof running | null | undefined> => running;
    let targetLinks: ReturnType<typeof createDeploymentTargetLinkHeaderV1>[] = [];
    vi.spyOn(axios, 'request').mockImplementation(async ({ url }) => ({ status: 200, data: url?.endsWith('/secret-launch-admission')
        ? { ok: true, grants: [], bindingPreparation: { runtimeInstallations: [] } } : { ok: true, environment, targetLinks } }));
    vi.spyOn(identityStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({ version: 1, createdAt: 1, installationId: 'installation-a',
        publicKey: Buffer.alloc(32).toString('base64url'), privateKey: Buffer.alloc(64).toString('base64url') });
    const repository = (nameWithOwner: string) => ({ provider: { id: 'happier.scm.forge.github/github', kind: 'github' as const, displayName: 'GitHub', baseUrl: 'https://github.com' },
        repository: { nameWithOwner, cloneUrl: `https://github.com/${nameWithOwner}.git` }, protocol: 'https' as const });
    let readRepository = async () => repository('owner/app');
    const prepareFor = (person: StoredCredentials) => createPrepareDeploymentBindingsForHost({ credentials: person, serverId, serverHttpBaseUrl, machineId: 'machine-a',
        accountArtifacts: storeFor(person), readProjectRepository: () => readRepository(), readRunningDeployment: () => readRunning(), resolveRequestHeaders: () => ({ Authorization: `Bearer ${token}` }) });
    let prepare = prepareFor(credentials);
    const seed = async (secretAnchor?: unknown) => {
        const created = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => artifacts.create({ body: JSON.stringify(secretAnchor ? { ...detail.content, secretAnchor } : detail.content),
            header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Staging', environmentId: environment.id } }));
        environment.contentArtifactId = created.artifactId;
    };
    const save = async (value: string) => {
        const result = await prepare({ input: { serverId, environmentId: environment.id, expectedRevision: environment.revision, remove: [],
            set: [{ purpose: 'variable', phase: 'runtime', name: 'LOG_LEVEL', source: { kind: 'value', value } }] },
        context: { surface: 'cli', authority: 'present_user' } });
        if (!('contentArtifactId' in result) || !result.contentArtifactId) throw new Error(JSON.stringify(result));
        environment.contentArtifactId = result.contentArtifactId;
        const opened = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => artifacts.read(environment.contentArtifactId,
            { prepareRecipients: false, includeSharedAudience: false }));
        return JSON.parse(String(opened?.body)).secretAnchor;
    };
    await seed();
    const first = await save('debug');
    expect(first).toEqual({ value: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/), repository: repository('owner/app') });
    // Saving again confirms the Project's repository; without an answer the last one stays.
    readRepository = async () => repository('owner/renamed');
    expect(await save('info')).toEqual({ value: first.value, repository: repository('owner/renamed') });
    readRepository = async () => { throw new Error('offline'); };
    expect(await save('warn')).toEqual({ value: first.value, repository: repository('owner/renamed') });
    // A platform target linked before can't show the value, so it waits instead of asking for the link again.
    targetLinks = [createDeploymentTargetLinkHeaderV1({ id: 'linked-database', environmentId: environment.id, role: 'data', targetKind: 'neon', machines: [], members: [],
        source: { kind: 'plugin', contribution: { pluginId: 'happier.deploy.neon', localId: 'database' } } })];
    await seed();
    expect(await save('debug')).toBeUndefined();
    // The deployment that is already running has no mark: it is recorded with the value. If that can't be said now, the value waits.
    environment.runtimeTargetLinkId = 'runtime';
    targetLinks = [createDeploymentTargetLinkHeaderV1({ id: 'runtime', environmentId: environment.id, activeDeploymentId: running.deployment.id })];
    readRepository = async () => repository('owner/app');
    for (const unknown of [async () => { throw new Error('offline'); }, async () => undefined]) {
        readRunning = unknown;
        expect(await save('info')).toBeUndefined();
    }
    readRunning = async () => null;
    expect(await save('info')).toEqual({ value: first.value, repository: repository('owner/app') });
    await seed();
    readRunning = async () => running;
    const recorded = { value: first.value, repository: repository('owner/app'), runningDeployment: runningDeploymentDigestForEnvironment(running.content) };
    expect(await save('warn')).toEqual(recorded);
    readRunning = async () => { throw new Error('An ordinary save asks nothing.'); };
    expect(await save('debug')).toEqual(recorded);
    // Encryption turned off: the Home accepts only the variables to change.
    mode = 'plain';
    artifacts = storeFor({ token, encryption: null });
    prepare = prepareFor({ token, encryption: null });
    for (const kept of [{ value: first.value }, { value: first.value, repository: repository('owner/before') }]) {
        await seed(kept);
        expect(await save('info')).toEqual(kept);
    }
});

it.each(['another_environment', 'unencrypted_content'] as const)('does not save the %s a Home answers with as this Environment\'s variables', async answer => {
    const detail = createDeploymentEnvironmentDetailV1();
    const serverId = 'srv_bindings_answer', serverHttpBaseUrl = 'https://home.test';
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    const machineKey = new Uint8Array(32).fill(49);
    const credentials: StoredCredentials = { token, encryption: { type: 'dataKey', machineKey,
        publicKey: nacl.box.keyPair.fromSecretKey(machineKey).publicKey, contentRoot: deriveAccountContentRootV2(machineKey) } };
    const currentness = await createAccountSealCurrentnessFixture(credentials, serverId);
    const resource = await createResourceDataKey({ suite: 'self', purpose: 'artifact', credentials, mode: 'e2ee' });
    if (resource.mode === 'plain') throw new Error('Expected an encrypted fixture');
    const environment = { ...detail.environment, serverId, owner: { kind: 'account' as const, accountId: 'owner' },
        buildMachineId: undefined, runtimeTargetLinkId: undefined,
        ...(answer === 'another_environment' ? { id: 'production' } : {}) };
    const encrypted = answer === 'another_environment';
    const encode = (value: unknown) => encrypted ? encodeBase64(encryptWithDataKey(value, resource.dataKey)) : encodePlainArtifactStoredContent(value);
    const content = { id: environment.contentArtifactId, ownerAccountId: 'owner', access: 'owner', publicAudience: 'none',
        encryptionMode: encrypted ? 'e2ee' : 'plain', dataEncryptionKey: encrypted ? resource.dataEncryptionKey : ARTIFACT_PLAIN_DATA_KEY_MARKER,
        header: encode({ kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Production', environmentId: environment.id }),
        body: encode({ body: JSON.stringify(detail.content) }), headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
    vi.spyOn(axios, 'get').mockImplementation(async url => {
        const { pathname } = new URL(url, serverHttpBaseUrl);
        if (pathname === '/v1/account/encryption/currentness') return { status: 200, data: currentness };
        if (pathname === '/v1/account/encryption') return { status: 200, data: { mode: 'e2ee', updatedAt: 0 } };
        return pathname === `/v1/artifacts/${content.id}` ? { status: 200, data: content } : { status: 404, data: {} };
    });
    const saved = vi.spyOn(axios, 'post').mockImplementation(async (_url, body: unknown) => {
        const id = body && typeof body === 'object' && 'id' in body ? body.id : undefined;
        return { status: 200, data: { id, headerVersion: 1, bodyVersion: 1 } };
    });
    vi.spyOn(axios, 'request').mockImplementation(async () => ({ status: 200, data: { ok: true, environment, targetLinks: [] } }));
    const prepare = createPrepareDeploymentBindingsForHost({ credentials, serverId, serverHttpBaseUrl, machineId: 'machine-a',
        accountArtifacts: createCredentialedAccountArtifactStore(credentials, { serverIdentityId: serverId }),
        resolveRequestHeaders: () => ({ Authorization: `Bearer ${token}` }) });
    const save = (authority: 'account_automation' | 'present_user') => prepare({ input: { serverId, environmentId: detail.environment.id,
        expectedRevision: environment.revision, set: [{ purpose: 'variable', phase: 'runtime', name: 'LOG_LEVEL',
            source: { kind: 'value', value: 'debug' } }], remove: [] }, context: { surface: 'cli', authority } });
    expect(await save('account_automation')).toMatchObject({ ok: false,
        errorCode: encrypted ? 'target_mismatch' : 'artifact_account_mode_mismatch' });
    expect(saved).not.toHaveBeenCalled();
    // A person can still edit content an Environment without a computer kept unencrypted.
    if (!encrypted) expect(await save('present_user')).toHaveProperty('contentArtifactId');
});
