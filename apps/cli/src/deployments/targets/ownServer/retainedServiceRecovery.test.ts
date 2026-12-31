import { execFile, spawn } from 'node:child_process';
import { createDeferred } from '@/testkit/async/deferred';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer, get } from 'node:http';
import { mkdir, mkdtemp, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import nacl from 'tweetnacl';
import { MachineServicesDetailResultV1Schema, MachineServicesListResultV1Schema,
    DeploymentChildRpcV1Schema, accountSettingsParse, type DeploymentChildRpcV1, type ActionExecutorContext } from '@happier-dev/protocol';
import { DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1,
    DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, decodePlainArtifactStoredContent, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { createDeploymentEnvironmentHeaderV1,
    createDeploymentReceiptHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { DeploymentTransitionInputV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { deploymentHealthServiceCauseV1, projectOpenedDeploymentHistoryEntryV1, readFailedDeploymentActivationV1,
    readOpenedDeploymentHistoryReceiptFactsV1, selectDeploymentReceiptRetainedHistoryV1 } from '@happier-dev/deployments';
import { projectDeploymentReviewRevisionV1 } from '@happier-dev/protocol/deployments/deploymentReviewV1';
import { DeploymentContentV1Schema } from '@happier-dev/deployments/contracts/v1';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { configuration } from '@/configuration';
import { encodeBase64, encryptWithDataKey } from '@/api/encryption';
import { createResourceDataKey } from '@/api/encryption/resourceDataKey';
import * as installationStore from '@/daemon/identity/store';
import { createMachineServicesRuntime } from '@/daemon/local/services/launch/machineServices';
import { openNativeComposeCopyFacts } from '@/daemon/local/services/launch/nativeComposeAutomaticCopies';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import type { StoredCredentials } from '@/persistence';
import type { DeploymentServiceExportV1 } from '@happier-dev/protocol/deployments/storedAppInputV1';
import { createScmBackendRegistry } from '@/scm/registry';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { machineNativeEffectAdmission } from '@/daemon/local/services/launch/machineNativeEffectAdmission';
import { addServerProfile, adoptServerProfileHomeConnectionDescriptor } from '@/server/serverProfiles';
import { createDeploymentSourceMaterializationPort } from './exactCommitRelease';
import { createOwnServerDeploymentReads } from './ownServerDeploymentReads';
import { createOwnServerDockerBoundary } from './ownServerDeployment.testkit';
import { resolveOwnServerDeploymentIdentityForHost } from './paths';
import { restoreOwnServerDeploymentServices, type RestoreOwnServerDeploymentServicesInput } from './restoreOwnServerDeploymentServices';
import { restoreOwnServerServicesForHost } from './restoreOwnServerServicesForHost';
import { readRelayHttpBody } from './privateServiceContainerBridge.testkit';
import { acquirePrivateServiceContainerBridge } from './privateServiceContainerBridge';
import { ownServerTelemetryRelayKey } from './localTelemetryRelay';
import { createDeploymentTelemetryHost } from '../../telemetry/collectorHost';
import { releaseRemovedServiceReferenceForwards } from './serviceReferenceForwardCustody';
import { captureOwnServerDeploymentSource } from './sourceProvenance';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import type { RpcHandler } from '@/api/rpc/types';
import { createDeploymentChildRequesterHarness } from '@/testkit/backends/deploymentChildRequesterHarness';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { resolveAdmittedRequesterAccountReadRuntime } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { registerDaemonDeploymentChildRpcHandler } from '@/deployments/daemonDeploymentChildRpc';
import type { RequesterEnvironmentAccessObservation } from '@/api/client/accountEncryptionCurrentnessObservation';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { selectHostRequesterExecutionIdentity } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { createDaemonDeploymentActionDeps } from '../../createDaemonDeploymentActionDeps';
import { createOwnServerDeploymentRuntimeForHost } from './ownServerDeploymentHostRuntime';
import { resolvePrivateServiceReferenceForHost } from './privateServiceReference';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { createArtifactOwnerRecipientFixture, readArtifactMutationKind, readCarrierMutation } from '@/api/artifacts/accountArtifactStore.testkit';
import { artifactListResponse, artifactReadResponse } from '@/testkit/http/artifactHome';
import { readOwnedNoticeArtifactV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { DeploymentActionInputSchemasV1 } from '@happier-dev/protocol';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { logger } from '@/ui/logger';
import * as temporaryRelayAccess from '@happier-dev/cli-common/relayAccess';
import { DeploymentDomainTemporaryChildResultV1Schema, DeploymentDomainTemporaryChildRpcV1Schema } from '@happier-dev/protocol/deployments/deploymentChildRpcV1';
import { formatProcessOwnerTag } from '@/processes/ownerTag';
import { waitForProcessExit } from '@/testkit/process/spawn';
import { executeOwnServerTemporaryDomainForHost, listOwnServerTemporaryDomainRoutesForHost } from './ownServerTemporaryDomainRoutes';
import { machineSecretGrantTestKeys, readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

async function createRestartedEnvironmentFixture(nativeState: 'running' | 'stopped' | 'removed' | 'partially-removed' | 'running-pair' | 'completed-job' = 'running',
    homeInventoryMode?: 'plain' | 'e2ee' | 'plainMoved' | 'plainInterruptedBuild' | 'plainInterruptedHealth' | 'plainInterruptedHealthAfterStop' | 'plainInterruptedBeforeSwitch' | 'plainInterruptedServiceRename', sourceCase?: 'reused-container' | 'foreign-environment' | 'mixed-service-sources' | 'scaled-service', publishedPorts = true, noHealthcheck = false,
    primaryService = 'app', appliedServiceExports: DeploymentServiceExportV1[] = [], restoration = false, prepareReadRole = false,
    referencePublication?: Readonly<{ host: string; port: string }>, includeUnreadableEnvironment = false, readTelemetryCollectorEndpoint?: () => string | null,
    nestedCompose = false, collectorDomain = false) {
    const root = await mkdtemp(join(tmpdir(), 'happier-retained-service-recovery-'));
    const home = createHash('sha256').update(root).digest('hex').slice(0, 12);
    const docker = await createOwnServerDockerBoundary(join(root, 'tools'), { engineId: `recovery-${home}`, accounting: { memoryBytes: 2097152 } });
    const images = [await docker.registerImage(primaryService, 'retained')];
    if (nativeState === 'partially-removed' || nativeState === 'running-pair' || nativeState === 'completed-job' || sourceCase === 'mixed-service-sources') images.push(await docker.registerImage('worker', 'retained'));
    const composeServices = images.map(image => image.service);
    vi.stubEnv('PATH', `${join(root, 'tools')}${delimiter}${process.env.PATH ?? ''}`);
    const serverUrl = `https://recovery-${home}.test`;
    const profile = await addServerProfile({ name: `recovery-${home}`, serverUrl, webappUrl: serverUrl });
    await adoptServerProfileHomeConnectionDescriptor({ expectedProfileId: profile.id, observation: 'exact', descriptor: {
        v: 1, homeServerIdentityId: `srv_recovery_${home}`, canonicalServerUrl: serverUrl, revision: 1,
        endpoints: [{ kind: 'https', url: serverUrl }],
    } });
    // Installed identity is an OS-file boundary; all source and service owners remain real.
    const interruptedBuild = homeInventoryMode === 'plainInterruptedBuild';
    const stopRequested = homeInventoryMode === 'plainInterruptedHealthAfterStop';
    const interruptedHealth = homeInventoryMode === 'plainInterruptedHealth' || stopRequested;
    const serviceRenamed = homeInventoryMode === 'plainInterruptedServiceRename';
    const interruptedBeforeSwitch = homeInventoryMode === 'plainInterruptedBeforeSwitch' || serviceRenamed;
    const interrupted = interruptedBuild || interruptedHealth || interruptedBeforeSwitch;
    const installationKeys = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(41));
    const installation = { machineId: 'machine-a', installationId: 'installation-a',
        publicKey: Buffer.from(installationKeys.publicKey).toString('base64url'),
        xWingPublicKey: (await machineSecretGrantTestKeys(installationKeys.secretKey)).wire.xWingPublicKey };
    vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
    vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({ version: 1,
        installationId: installation.installationId, createdAt: 1,
        publicKey: prepareReadRole || interrupted ? installation.publicKey : Buffer.alloc(32).toString('base64url'),
        privateKey: prepareReadRole || interrupted ? Buffer.from(installationKeys.secretKey).toString('base64url') : Buffer.alloc(64).toString('base64url') });
    const target = { serverId: profile.id, machineId: 'machine-a' };
    // Reload16: serving B reused the native container created from retained A.
    const sourceDeploymentId = sourceCase ? 'cmvxhjin9002amcvu7wok7vi1' : 'deployment-a';
    const servingDeploymentId = sourceCase === 'reused-container' || sourceCase === 'mixed-service-sources' ? 'cmvxhwoyw002imcvup262fnnk' : sourceDeploymentId;
    const identity = await resolveOwnServerDeploymentIdentityForHost({ happierHomeDir: configuration.happyHomeDir,
        serverId: target.serverId, environmentId: sourceCase ? 'cmvx1tgtc002fmc8mtjxkne1x' : `environment-recovery-${home}` });
    const sourceIdentity = sourceCase === 'foreign-environment'
        ? await resolveOwnServerDeploymentIdentityForHost({ happierHomeDir: configuration.happyHomeDir,
            serverId: target.serverId, environmentId: 'environment-foreign' }) : identity;
    const networkId = createHash('sha256').update(`${identity.projectName}_default`).digest('hex');
    const relayKey = ownServerTelemetryRelayKey(identity.environmentInstanceId, sourceDeploymentId, collectorDomain ? 'domain' : undefined);
    const exporterHost = readTelemetryCollectorEndpoint || collectorDomain ? 'happier-relay-' + createHash('sha256').update(JSON.stringify([
        process.getuid!(), `recovery-${home}`, networkId, relayKey,
    ])).digest('hex').slice(0, 32) : undefined;
    const document = JSON.stringify({ services: Object.fromEntries(images.map(image => [image.service,
        { image: image.registryReference, pull_policy: 'never',
            ...(nativeState === 'completed-job'
                ? image.service === 'worker' ? { restart: 'no' } : { depends_on: { worker: { condition: 'service_completed_successfully' } } }
                : { restart: 'unless-stopped' }),
            ...(exporterHost ? { environment: { OTEL_EXPORTER_OTLP_ENDPOINT: `http://${exporterHost}:8080` } } : {}),
            ...(noHealthcheck ? { healthcheck: { disable: true } } : {}),
            ports: image.service === primaryService && publishedPorts ? [{ target: 5432, published: referencePublication?.port ?? '25432', host_ip: referencePublication?.host ?? '100.64.0.7', protocol: 'tcp' },
                { target: 5432, published: '35432', host_ip: '127.0.0.1', protocol: 'udp' }] : [] }])) });
    const definition = { kind: 'stored' as const, contentRevision: 1, document,
        composeDigest: `sha256:${createHash('sha256').update(document).digest('hex')}`, profiles: [], services: composeServices };
    const runtimeBindings = prepareReadRole ? [{ purpose: 'variable' as const, phase: 'runtime' as const, name: 'DB_NAME',
        grantRef: '00000000-0000-4000-8000-000000000041', source: { kind: 'value' as const, value: 'fixture_database' } }] : [];
    const admission = { ...sourceIdentity, ...target, deploymentId: sourceDeploymentId, installationId: 'installation-a',
        artifactDirectory: join(root, 'artifacts'), definition,
        ...(restoration ? { restorationForDeploymentId: sourceDeploymentId } : {}), async assertCurrent() {} };
    const source = await createDeploymentSourceMaterializationPort({ registry: createScmBackendRegistry([]),
        async admit() { return admission; } }).materialize({ environmentId: sourceIdentity.environmentId, deploymentId: sourceDeploymentId });
    const composeDirectory = nestedCompose ? join(source.rootPath, 'ops') : source.rootPath;
    if (nestedCompose) {
        await mkdir(composeDirectory);
        await writeFile(join(composeDirectory, 'compose.yaml'), document);
    }
    const retained = await captureOwnServerDeploymentSource({ source, admission });
    await source.commit();
    // Create the pre-restart native inventory at the Docker boundary, without
    // registering any observation in the fresh runtime below.
    await promisify(execFile)(docker.executablePath, ['compose', '--project-name', identity.projectName,
        '--project-directory', composeDirectory, '--file', join(composeDirectory, 'compose.yaml'), 'up', '--detach', '--no-build', '--pull', 'never']);
    let servingSource = retained;
    let workerSourcePath: string | undefined;
    let scaleSourcePath: string | undefined;
    if (sourceCase === 'mixed-service-sources') {
        const nextAdmission = { ...admission, deploymentId: servingDeploymentId, restorationForDeploymentId: undefined };
        const nextSource = await createDeploymentSourceMaterializationPort({ registry: createScmBackendRegistry([]),
            async admit() { return nextAdmission; } }).materialize({ environmentId: identity.environmentId, deploymentId: servingDeploymentId });
        servingSource = await captureOwnServerDeploymentSource({ source: nextSource, admission: nextAdmission });
        workerSourcePath = nextSource.rootPath;
        await nextSource.commit();
        // Docker boundary: Compose retained app from A while worker was created
        // from B. Recovery must prove each service's own retained source.
        const statePath = join(root, 'tools', 'docker-state.json');
        const state = JSON.parse(await readFile(statePath, 'utf8')) as { containers: { Config: { Labels: Record<string, string> } }[] };
        const worker = state.containers.find(row => row.Config.Labels['com.docker.compose.service'] === 'worker')!;
        worker.Config.Labels['com.docker.compose.project.working_dir'] = nextSource.rootPath;
        await writeFile(`${statePath}.next`, JSON.stringify(state));
        await rename(`${statePath}.next`, statePath);
    }
    const copyFacts = openNativeComposeCopyFacts({ environmentRoot: join(identity.deploymentRoot, identity.environmentInstanceId),
        receipt: servingDeploymentId, project: identity.projectName, engineId: `recovery-${home}` });
    if (sourceCase === 'scaled-service') {
        // A live Copies change reserves the spare from the restoration of the
        // serving receipt. It leaves the original release container in place.
        const scaleAdmission = { ...admission, restorationForDeploymentId: servingDeploymentId };
        const scaleSource = await createDeploymentSourceMaterializationPort({ registry: createScmBackendRegistry([]),
            async admit() { return scaleAdmission; } }).materialize({ environmentId: identity.environmentId, deploymentId: servingDeploymentId });
        await scaleSource.commit();
        scaleSourcePath = scaleSource.rootPath;
        const dockerCommand = promisify(execFile);
        await dockerCommand(docker.executablePath, ['compose', '--project-name', identity.projectName,
            '--project-directory', scaleSource.rootPath, '--file', join(scaleSource.rootPath, 'compose.yaml'),
            'up', '--detach', '--no-deps', '--no-recreate', '--no-build', '--pull', 'never', '--scale', `${primaryService}=2`,
            '--no-start', primaryService]);
        const statePath = join(root, 'tools', 'docker-state.json');
        const state = JSON.parse(await readFile(statePath, 'utf8')) as {
            containers: { Id: string; Config: { Labels: Record<string, string> } }[];
        };
        const [incumbent, spare] = state.containers;
        // The Docker fixture keeps the ID but reprojects labels on Compose up.
        // On the Engine the retained container also keeps its original labels.
        incumbent!.Config.Labels['com.docker.compose.project.working_dir'] = source.rootPath;
        incumbent!.Config.Labels['com.docker.compose.project.config_files'] = join(source.rootPath, 'compose.yaml');
        await writeFile(`${statePath}.next`, JSON.stringify(state));
        await rename(`${statePath}.next`, statePath);
        await dockerCommand(docker.executablePath, ['container', 'start', spare!.Id]);
        await copyFacts.replace([{ service: primaryService, preference: { least: 1, most: 2, targetCpu: 79 },
            lastChange: { from: 1, to: 2, when: Date.now(), reason: 'cpu', cpuPercent: 100 } }]);
    }
    if (nativeState === 'stopped' || nativeState === 'removed' || nativeState === 'partially-removed' || nativeState === 'completed-job') {
        const ids = await promisify(execFile)(docker.executablePath, ['ps', '--all',
            ...(nativeState === 'partially-removed' || nativeState === 'completed-job' ? ['--filter', 'label=com.docker.compose.service=worker'] : []), '--format', '{{.ID}}']);
        await promisify(execFile)(docker.executablePath, ['container', ...(nativeState === 'stopped' || nativeState === 'completed-job' ? ['stop'] : ['rm', '--force']),
            ...ids.stdout.trim().split('\n')]);
    }
    const environment = createDeploymentEnvironmentHeaderV1({ id: identity.environmentId, serverId: target.serverId,
        owner: { kind: 'account', accountId: 'bob' },
        ...(sourceCase ? { revision: 13 } : {}) });
    const link = createDeploymentTargetLinkHeaderV1({ environmentId: environment.id, activeDeploymentId: servingDeploymentId,
        ...(homeInventoryMode === 'plainMoved' ? { machines: ['machine-b'],
            members: [{ machineId: 'machine-b', installationId: 'installation-b', state: 'active' as const }] } : {}) });
    const unreadableEnvironment = createDeploymentEnvironmentHeaderV1({ ...environment, id: 'unreadable-environment',
        runtimeTargetLinkId: 'unreadable-link' });
    const receiptHeader = (overrides?: Parameters<typeof createDeploymentReceiptHeaderV1>[0] & { contentArtifactId?: string }) => {
        const header = createDeploymentReceiptHeaderV1(overrides);
        return { ...header, contentArtifactId: overrides?.contentArtifactId ?? header.contentArtifactId ?? 'artifact-receipt' };
    };
    const unreadableReceipt = receiptHeader({ id: 'unreadable-deployment',
        environmentId: unreadableEnvironment.id, targetLinkId: 'unreadable-link', contentArtifactId: 'unreadable-receipt-artifact' });
    const unreadableLink = createDeploymentTargetLinkHeaderV1({ ...link, id: unreadableReceipt.targetLinkId,
        environmentId: unreadableEnvironment.id, activeDeploymentId: unreadableReceipt.id });
    const sourceReceipt = createDeploymentReceiptDetailV1({
        deployment: receiptHeader({ environmentId: sourceIdentity.environmentId, id: sourceDeploymentId,
            ...(sourceCase ? { contentArtifactId: 'artifact-retained-a' } : {}) }),
        content: { sourceIntent: definition, machines: ['machine-a'], buildMachineId: 'machine-a', onFailure: 'rollbackAll',
            images, machineResults: [{ machineId: target.machineId, installationId: 'installation-a',
                actionOperationId: 'operation-a', steps: [], currentDeploymentId: sourceDeploymentId, activation: 'succeeded', health: 'healthy' }],
            steps: [], ownServer: { sources: [retained], approvedInputBasis: {
                v: 1, environmentId: sourceIdentity.environmentId, environmentRevision: environment.revision, targetLinkId: link.id,
                targetLinkRevision: link.revision, sourceIntent: definition, manifestFingerprint: source.manifestFingerprint,
                configInputDigests: [{ path: 'compose.yaml', digest: definition.composeDigest }], physicalProjectName: sourceIdentity.projectName,
                toolVersion: '2.39.4', services: composeServices, profiles: [], bindings: runtimeBindings, images,
                ownServer: { rollout: 'recreate', autoRestorePreviousRelease: false, serviceExports: appliedServiceExports },
                members: [{ machineId: 'machine-a', installationId: 'installation-a' }],
            } } },
    });
    const receipt = sourceCase && sourceCase !== 'scaled-service' ? createDeploymentReceiptDetailV1({
        deployment: receiptHeader({ environmentId: environment.id, id: servingDeploymentId, revision: 2,
            contentArtifactId: 'artifact-serving-b' }),
        content: { ...sourceReceipt.content,
            machineResults: sourceReceipt.content.machineResults.map(result => ({ ...result, currentDeploymentId: servingDeploymentId })),
            ownServer: { sources: sourceCase === 'mixed-service-sources' ? [servingSource] : [], approvedInputBasis: { ...sourceReceipt.content.ownServer!.approvedInputBasis!,
                environmentId: environment.id, physicalProjectName: identity.projectName } } },
    }) : sourceReceipt;
    const interruptedId = 'deployment-newer-failed';
    let interruptedRelease: Pick<typeof receipt.content, 'sourceIntent' | 'images' | 'ownServer' | 'steps'> | undefined;
    if (interruptedHealth || interruptedBeforeSwitch) {
        const nextService = serviceRenamed ? 'renamed-app' : primaryService;
        const image = await docker.registerImage(nextService, 'next');
        const nextDocument = document.replace(JSON.stringify(primaryService), JSON.stringify(nextService))
            .replace(images[0]!.registryReference, image.registryReference);
        const nextDefinition = { ...definition, services: [nextService], document: nextDocument,
            composeDigest: `sha256:${createHash('sha256').update(nextDocument).digest('hex')}` };
        const nextAdmission = { ...admission, deploymentId: interruptedId, definition: nextDefinition };
        const nextSource = await createDeploymentSourceMaterializationPort({ registry: createScmBackendRegistry([]),
            async admit() { return nextAdmission; } }).materialize({ environmentId: identity.environmentId, deploymentId: interruptedId });
        const nextRetained = await captureOwnServerDeploymentSource({ source: nextSource, admission: nextAdmission });
        await nextSource.commit();
        if (interruptedHealth) {
            await docker.changeNativeHealth(primaryService, 'starting');
            await docker.holdActivationReply(true);
            const compose = spawn(docker.executablePath, ['compose', '--project-name', identity.projectName,
                '--project-directory', nextSource.rootPath, '--file', join(nextSource.rootPath, 'compose.yaml'),
                'up', '--detach', '--force-recreate', '--wait', '--no-build', '--pull', 'never'], { stdio: 'ignore' });
            const exited = once(compose, 'exit');
            try { await docker.waitForActivationReplyHeld(); }
            finally { compose.kill(); await exited; await docker.holdActivationReply(false); }
        }
        interruptedRelease = { sourceIntent: nextDefinition, images: [image],
            steps: [{ id: 'health', label: 'Wait for health', state: 'running' }],
            ownServer: { sources: [nextRetained], rollbackTarget: { deploymentId: receipt.deployment.id,
                revision: projectDeploymentReviewRevisionV1(receipt.content.sourceIntent, receipt.content.commitSubject) },
            approvedInputBasis: {
                ...receipt.content.ownServer!.approvedInputBasis!, sourceIntent: nextDefinition, images: [image], services: [nextService],
                configInputDigests: [{ path: 'compose.yaml', digest: nextDefinition.composeDigest }],
                manifestFingerprint: nextSource.manifestFingerprint },
            stageLogs: [{ machineId: installation.machineId, installationId: installation.installationId,
                relativePath: '.happier/deploy.log', steps: [{ ref: 'activate', range: { start: 0, end: null } }] }] } };
    }
    const readReceipt = async (deploymentId: string) => {
        if (sourceCase && deploymentId === sourceDeploymentId) return sourceReceipt;
        if (deploymentId === receipt.deployment.id) return receipt;
        throw new Error(`Unexpected retained receipt: ${deploymentId}`);
    };
    let inventoryReads = 0;
    let interruptedBuildState: string | undefined;
    let interruptedContent: unknown;
    let readInterruptedActivation: (() => ReturnType<typeof readFailedDeploymentActivationV1>) | undefined;
    let readInterruptedHistory: (() => unknown) | undefined;
    const unreadableReads: string[] = [];
    const noticeRows = new Map<string, { id: string } & Record<string, unknown>>();
    const healthLog = vi.spyOn(logger, 'warnLocalFile');
    const openedReceiptArtifacts: string[] = [];
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner', jti: home })).toString('base64url')}.signature`;
    const credentials: StoredCredentials = { token, encryption: homeInventoryMode === 'e2ee'
        ? { type: 'legacy', secret: new Uint8Array(32).fill(23) } : null };
    const readRoleRef = formatSharedSavedSecretRefV1('recovery-read-role');
    const bindingEnvironment = prepareReadRole ? createDeploymentEnvironmentDetailV1({ environment,
        content: { ...createDeploymentEnvironmentDetailV1({ environment }).content, definition, bindings: runtimeBindings,
            template: { templateRef: { sourceId: 'catalog', itemId: 'postgres', version: '1', ref: { kind: 'version', version: '1' } },
                definition: { kind: 'stored', contentRevision: 1, composeDigest: definition.composeDigest }, services: composeServices,
                data: [{ engine: 'postgres', service: primaryService, version: '16', variables: { database: 'DB_NAME' } }] } } }) : undefined;
    let requester: Awaited<ReturnType<typeof createDeploymentChildRequesterHarness>> | undefined;
    if (homeInventoryMode) {
        const mode = homeInventoryMode === 'e2ee' ? 'e2ee' : 'plain';
        const sealRecipient = credentials.encryption?.type === 'legacy' ? await createArtifactOwnerRecipientFixture({
            homeId: identity.homeServerIdentityId, accountId: 'owner', accountSecret: credentials.encryption.secret,
        }) : null;
        const key = await createResourceDataKey({ suite: 'legacy', purpose: 'artifact', credentials, mode });
        const encode = (value: unknown) => key.mode === 'plain' ? encodePlainArtifactStoredContent(value)
            : encodeBase64(encryptWithDataKey(value, key.dataKey));
        const controller = { machineId: installation.machineId, installationId: installation.installationId };
        const ownServer = receipt.content.ownServer;
        if (!ownServer) throw new Error('Expected the retained own-server receipt');
        const newer = createDeploymentReceiptDetailV1({ deployment: receiptHeader({
            environmentId: environment.id, id: interruptedId, state: interrupted ? 'outcome_unknown' : 'failed', revision: 2,
            predecessorDeploymentId: servingDeploymentId,
            contentArtifactId: 'artifact-newer-failed', requestedAtMs: 2000, startedAtMs: 2001, settledAtMs: 2002,
            ...(interrupted ? { requestedByAccountId: 'owner', acceptedExecution: { v: 1, controller, builder: controller } } : {}),
            ...(stopRequested ? { cancelRequestedAtMs: 2003 } : {}) }),
            content: { ...receipt.content, machineResults: [], ...interruptedRelease,
                ...(interruptedBuild ? { steps: [{ id: 'build', label: 'Build images', state: 'running' as const }],
                    ownServer: { ...ownServer, stageLogs: [{ machineId: installation.machineId, installationId: installation.installationId,
                        relativePath: '.happier/deploy.log' as const, steps: [{ ref: 'build', range: { start: 0, end: null } }] }] } } : {}) } });
        const availableReceipts = [newer, receipt, ...(sourceCase === 'reused-container' || sourceCase === 'mixed-service-sources' ? [sourceReceipt] : [])];
        // Home HTTP and Account Artifact storage are genuine boundaries. The
        // real history projection selects the serving version; source custody
        // opens its historical receipt through the mode-correct Artifact owner.
        vi.spyOn(axios, 'request').mockImplementation(async request => {
            const path = new URL(request.url!).pathname;
            if (interrupted && path.endsWith('/transitions')) {
                const transition = DeploymentTransitionInputV1Schema.parse(request.data);
                interruptedBuildState = transition.state;
                if (typeof transition.contentUpdate?.body === 'string') {
                    const stored = decodePlainArtifactStoredContent(transition.contentUpdate.body);
                    if (stored && typeof stored === 'object' && 'body' in stored && typeof stored.body === 'string') {
                        interruptedContent = JSON.parse(stored.body);
                        const deployment = { ...newer.deployment, state: transition.state };
                        const replacement = projectOpenedDeploymentHistoryEntryV1({
                            deployment, content: DeploymentContentV1Schema.parse(interruptedContent),
                        }, 'Replacement');
                        readInterruptedActivation = () => readFailedDeploymentActivationV1(link, replacement);
                        readInterruptedHistory = () => ({
                            ...readOpenedDeploymentHistoryReceiptFactsV1(replacement),
                            ...selectDeploymentReceiptRetainedHistoryV1({
                                receipt: deployment, items: [replacement, projectOpenedDeploymentHistoryEntryV1(receipt, 'Incumbent')],
                                complete: true, runtime: link, targetLinks: [link], placement: 'machine', retainPreviousDeployments: 1,
                            }),
                        });
                    }
                }
                return { status: 200, data: { ok: true, environmentId: environment.id, revision: environment.revision,
                    deploymentId: newer.deployment.id, deploymentRevision: newer.deployment.revision + 1, state: transition.state } };
            }
            if (prepareReadRole && path.endsWith('/secret-launch-admission')) return { status: 200, data: { ok: true,
                grants: [], bindingPreparation: { runtimeInstallations: [installation], buildInstallation: installation } } };
            expect(request.method).toBe('GET');
            if (path === '/v1/deployments/environments') {
                const query = new URL(request.url!).searchParams;
                expect(query.get('machineId')).toBe(target.machineId);
                inventoryReads++;
                const ids = query.getAll('environmentIds');
                const inventory = [{ environment, link }, ...(includeUnreadableEnvironment ? [{ environment: unreadableEnvironment, link: unreadableLink }] : [])]
                    .filter(row => !ids.length || ids.includes(row.environment.id));
                return { status: 200, data: { ok: true, items: inventory.map(row => row.environment),
                    runtimeTargetLinks: inventory.map(row => row.link), nextCursor: null, coverage: 'complete' } };
            }
            if (path === `/v1/deployments/environments/${environment.id}`)
                return { status: 200, data: { ok: true, environment, targetLinks: [link] } };
            if (includeUnreadableEnvironment && path === `/v1/deployments/environments/${unreadableEnvironment.id}`) {
                unreadableReads.push('environment');
                return { status: 200, data: { ok: true, environment: unreadableEnvironment, targetLinks: [unreadableLink] } };
            }
            if (includeUnreadableEnvironment && path === `/v1/deployments/environments/${unreadableEnvironment.id}/deployments`) {
                unreadableReads.push('receipts');
                return { status: 200, data: { ok: true, items: [unreadableReceipt], nextCursor: null } };
            }
            if (path === `/v1/deployments/environments/${environment.id}/deployments`)
                return { status: 200, data: { ok: true, items: availableReceipts.map(value => value.deployment), nextCursor: null } };
            const selected = availableReceipts.find(value => path === `/v1/deployments/receipts/${value.deployment.id}`);
            if (selected) return { status: 200, data: { ok: true, deployment: selected.deployment } };
            throw new Error(`Unexpected Home deployment read: ${path}`);
        });
        vi.spyOn(axios, 'get').mockImplementation(async url => {
            const { pathname: path, search } = new URL(url);
            if (path === `/v1/artifacts/${unreadableReceipt.contentArtifactId}`) unreadableReads.push('artifact');
            if (path === '/v1/artifacts') return { status: 200, data: artifactListResponse(url, [...noticeRows.values()]) };
            const noticeRow = noticeRows.get(path.split('/')[3]!);
            if (noticeRow) return { status: 200, data: path.endsWith('/recipients') ? {
                artifactId: noticeRow.id, ownerAccountId: 'owner', access: 'owner', encryptionMode: mode,
                dataEncryptionKey: noticeRow.dataEncryptionKey, callerDataEncryptionKey: noticeRow.dataEncryptionKey, recipients: [],
                provenanceDataEncryptionKey: noticeRow.provenanceDataEncryptionKey,
                callerProvenanceDataEncryptionKey: noticeRow.provenanceDataEncryptionKey,
            } : noticeRow };
            if ((requester || prepareReadRole) && path === '/v1/account/profile') return { status: 200, data: { id: requester ? 'bob' : 'owner' } };
            if ((requester || prepareReadRole) && path === '/v2/account/settings') return { status: 200,
                data: { content: requester?.settingsContent ?? { t: 'plain', v: {} }, version: 1 } };
            if (prepareReadRole && path === '/v1/account/saved-secrets/resources/materials') return { status: 200, data: {
                resources: [{ resourceId: 'recovery-read-role', encryptionMode: 'plain', recipientEnvelope: null,
                    entry: { ref: readRoleRef, source: 'shared_resource', relationship: 'owner', name: 'Read role', kind: 'token',
                        ownerAccountId: 'owner', revision: 1, materialStatus: 'ready',
                        capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
                    storedContent: sealSavedSecretResourceStoredContentV1({ resourceId: 'recovery-read-role', mode: 'plain',
                        content: { v: 1, name: 'Read role', kind: 'token', value: 'fixture-read-role-password' } }) }] } };
            if (path === '/v1/account/encryption/currentness') {
                const currentness = requester?.currentness ?? createAccountEncryptionCurrentnessFixture({ mode });
                return { status: 200, data: path + search === ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 && sealRecipient
                    ? { ...currentness, ...sealRecipient } : currentness };
            }
            if (path === '/v1/account/encryption') return { status: 200, data: { mode, updatedAt: 0 } };
            if (referencePublication && path === `/v1/machines/${target.machineId}`) return { status: 200, data: { machine: {
                id: target.machineId, kind: 'persistent', revokedAt: null, replacedByMachineId: null,
                seq: 1, active: true, activeAt: 1, createdAt: 1, updatedAt: 1,
                installationId: installation.installationId, storageMode: 'plain',
                metadata: null, metadataVersion: 1, daemonState: null, daemonStateVersion: 1, dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
            } } };
            if (path === `/v1/machines/${target.machineId}`) throw new axios.AxiosError('No private networks', 'ERR_BAD_REQUEST',
                undefined, undefined, { status: 404, statusText: 'Not Found', data: { error: 'not_found' },
                    headers: {}, config: { headers: new axios.AxiosHeaders() } });
            const selected = availableReceipts.find(value => path === `/v1/artifacts/${value.deployment.contentArtifactId}`);
            if (!selected && path.startsWith('/v1/artifacts/')) {
                const id = decodeURIComponent(path.split('/').at(-1)!);
                const document = id === 'domain-content' ? { kind: 'deployment-domain.v1', value: {
                    hostname: 'store.example.test', target: { service: primaryService, containerPort: 9090 } } }
                    : id === environment.contentArtifactId ? { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1,
                        value: bindingEnvironment?.content ?? createDeploymentEnvironmentDetailV1({ environment }).content }
                        : id === link.contentArtifactId ? { kind: DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, value: {} } : null;
                if (document) return { status: 200, data: { id, ownerAccountId: 'bob', access: 'owner', publicAudience: 'none',
                    encryptionMode: mode, dataEncryptionKey: key.mode === 'plain' ? ARTIFACT_PLAIN_DATA_KEY_MARKER : key.dataEncryptionKey,
                    header: encode({ kind: document.kind, title: 'Domain' }), body: encode({ body: JSON.stringify(document.value) }),
                    headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } };
                return { status: 404, data: { error: 'not_found' } };
            }
            if (!selected) throw new Error(`Unexpected Account Artifact read: ${path}`);
            return { status: 200, data: receiptArtifactRow(selected) };
        });
        const receiptArtifactRow = (selected: typeof receipt) => {
            openedReceiptArtifacts.push(selected.deployment.contentArtifactId);
            return { id: selected.deployment.contentArtifactId, ownerAccountId: 'owner',
                access: 'owner', publicAudience: 'none', encryptionMode: mode,
                dataEncryptionKey: key.mode === 'plain' ? ARTIFACT_PLAIN_DATA_KEY_MARKER : key.dataEncryptionKey,
                header: encode({ kind: DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, title: 'Retained' }),
                body: encode({ body: JSON.stringify(selected.content) }), headerVersion: 1, bodyVersion: 1,
                seq: 1, createdAt: 1, updatedAt: 1 };
        };
        vi.spyOn(axios, 'post').mockImplementation(async (url, input) => {
            if (new URL(url).pathname === '/v1/artifacts/read') {
                const result = artifactReadResponse(input, id => {
                    const selected = availableReceipts.find(value => id === value.deployment.contentArtifactId);
                    if (!selected) return noticeRows.get(id) ?? null;
                    return receiptArtifactRow(selected);
                });
                if ((input as { artifactIds: string[] }).artifactIds.includes(unreadableReceipt.contentArtifactId)) unreadableReads.push('artifact');
                return result;
            }
            const mutation = readCarrierMutation(input);
            const id = typeof mutation.id === 'string' ? mutation.id : new URL(url).pathname.split('/').at(-1)!;
            const prior = noticeRows.get(id);
            const version = Number(prior?.bodyVersion ?? 0) + 1;
            const kind = readArtifactMutationKind(input, mutation);
            noticeRows.set(id, { ...prior, ...mutation, id, ownerAccountId: 'owner', access: 'owner', publicAudience: 'none',
                kind: kind.kind ?? prior?.kind ?? null, kindHint: kind.kind === null ? prior?.kindHint ?? null : kind.kindHint,
                encryptionMode: mode, headerVersion: version, bodyVersion: version, seq: version, createdAt: 1, updatedAt: version });
            return { status: 200, data: { id, success: true, headerVersion: version, bodyVersion: version } };
        });
    }
    const fixture = await createAdmittedPluginRuntimeFixture({ happyHomeDir: configuration.happyHomeDir,
        controller: pluginReloadController, runtimeOptions: { pluginIds: [] } });
    const recover = (owner: RestoreOwnServerDeploymentServicesInput['owner'], signal: AbortSignal,
        restoreServiceReferences?: RestoreOwnServerDeploymentServicesInput['restoreServiceReferences']) =>
        restoreOwnServerDeploymentServices({ ...target, installationId: 'installation-a', receipt, owner, signal,
            isCurrent: () => !signal.aborted, readReceipt, ...(restoreServiceReferences ? { restoreServiceReferences } : {}) });
    const operations = interrupted
        ? createHostActionOperationRuntime({ machineId: target.machineId, resolveAccountId: async () => 'owner' }) : null;
    const runtime = createMachineServicesRuntime({ target,
        readMetadata: () => ({ status: 'ready', metadataVersion: 1, metadata: { serviceWatchesV1: { v: 1, watches: [] } } }),
        captureMetadataPort() { throw new Error('Read-only recovery must not write Machine metadata'); },
        restoreEnvironmentServices: (owner, signal, observations, environmentId) => homeInventoryMode
            ? restoreOwnServerServicesForHost({ ...observations, readTelemetryCollectorEndpoint, ...target, environmentId, installationId: 'installation-a', owner, signal,
                ...(operations ? { readOperation: (operationId, context) => operations.readRestorePreparation({ operationId, context }) } : {}),
                isCurrent: () => !signal.aborted, async resolveRuntime() { return { ...target, accountId: 'owner', credentials,
                    serverHttpBaseUrl: serverUrl, isCurrent: async () => !signal.aborted }; } })
            : recover(owner, signal),
    });
    const serviceFor = (composeService: string) => ({ kind: 'deployment' as const, machineId: target.machineId, environmentId: environment.id,
        environmentInstanceId: identity.environmentInstanceId, serviceId: `${identity.environmentInstanceId}/${composeService}`, composeService });
    const service = serviceFor(primaryService);
    const reads = createOwnServerDeploymentReads({ ...target, async readReceipt(request) {
        return request.deploymentId === receipt.deployment.id ? receipt : readReceipt(request.deploymentId); },
        async readRetentionHeaders(request) { return { environment, deployment: (await readReceipt(request.deploymentId)).deployment, link }; },
        async readEnvironmentMetadata() { return { environment, targetLinks: [link] }; }, async assertCurrent() {},
        ensureServiceObservations: runtime.ensureEnvironmentServices,
    });
    const context = { surface: 'cli' as const, authority: 'present_user' as const };
    const readInput = { ...target, environmentId: environment.id, deploymentId: receipt.deployment.id,
        targetLinkId: link.id, installationId: 'installation-a', service };
    return { docker, runtime, reads, context, readInput, service, serviceFor, networkId, relayKey, copyFacts, projectName: identity.projectName, engineId: `recovery-${home}`, get interruptedBuildState() { return interruptedBuildState; },
        get interruptedContent() { return interruptedContent; },
        readInterruptedActivation: () => readInterruptedActivation?.(),
        readInterruptedHistory: () => readInterruptedHistory?.(),
        async startExporter() {
            await promisify(execFile)(docker.executablePath, ['compose', '--project-name', identity.projectName, 'start', primaryService]);
        },
        async removeNativeServices(...services: string[]) {
            const ids = await Promise.all(services.map(service => promisify(execFile)(docker.executablePath, ['ps', '--all',
                '--filter', `label=com.docker.compose.service=${service}`, '--format', '{{.ID}}'])));
            await promisify(execFile)(docker.executablePath, ['container', 'rm', '--force',
                ...ids.flatMap(result => result.stdout.trim().split('\n'))]);
        },
        async stopPrimaryService() {
            const ids = await promisify(execFile)(docker.executablePath, ['ps', '--all',
                '--filter', `label=com.docker.compose.service=${primaryService}`, '--format', '{{.ID}}']);
            await promisify(execFile)(docker.executablePath, ['container', 'stop', ...ids.stdout.trim().split('\n')]);
        },
        homeServerIdentityId: identity.homeServerIdentityId,
        async acquireRuntimeLease() {
            const lease = pluginReloadController.tryAcquireRuntimeRegistry();
            if (!lease) throw new Error('Expected admitted native runtime');
            return lease;
        },
        noticeDiagnostics: () => healthLog.mock.calls.filter(([tag]) => tag.startsWith('[deploymentHealth]')),
        async executeNoticeRestart(input: unknown) {
            const request = DeploymentActionInputSchemasV1['deployments.restart'].parse(input);
            const host = { ...target, credentials, serverHttpBaseUrl: serverUrl,
                resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' } as const),
                async acquirePluginRuntimeRegistryLease() {
                    const lease = pluginReloadController.tryAcquireRuntimeRegistry();
                    if (!lease) throw new Error('Expected admitted native runtime');
                    return lease;
                } };
            const deps = createDaemonDeploymentActionDeps({ ...host, runtime: createOwnServerDeploymentRuntimeForHost(host) });
            const operations = createHostActionOperationRuntime({ machineId: target.machineId, resolveAccountId: async () => 'owner' });
            return await operations.observeExecution({ actionId: 'deployments.restart', input: request,
                execute: async operation => ({ ok: true, result: await deps.deploymentAction('deployments.restart', request, {
                    ...context, operationAcceptance: operation.operationAcceptance, operationOwnerUpdate: operation.operationOwnerUpdate,
                }) }) });
        },
        async readNotices() {
            const store = createCredentialedAccountArtifactStore(credentials);
            return await Promise.all([...noticeRows.keys()].map(async id => {
                const artifact = await runWithServerHttpBaseUrl(serverUrl, () => store.read(id, { includeSharedAudience: false }));
                return artifact ? readOwnedNoticeArtifactV1(artifact, 'owner') : null;
            }));
        },
        readHandle: () => fixture.registry.projectManagedServices.resolveEnvironmentService(identity.homeServerIdentityId, service),
        recoverWithReferences: (restoreServiceReferences: NonNullable<RestoreOwnServerDeploymentServicesInput['restoreServiceReferences']>) =>
            recover(fixture.registry.projectManagedServices, new AbortController().signal, restoreServiceReferences),
        // A recovery whose Home view still names the retained source receipt.
        recoverRetainedSourceReceipt: () => restoreOwnServerDeploymentServices({ ...target, installationId: 'installation-a',
            receipt: sourceReceipt, owner: fixture.registry.projectManagedServices, signal: new AbortController().signal,
            isCurrent: () => true, readReceipt }),
        targetLinkId: link.id,
        async prepareBindings() {
            const operation = createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl: serverUrl,
                snapshot: { source: 'network', settings: accountSettingsParse({}), settingsVersion: 1, loadedAtMs: 1,
                    settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey({ token: token }) }, async isCurrent() { return true; } });
            const requesterIdentity = selectHostRequesterExecutionIdentity({ hostHomeServerIdentityId: identity.homeServerIdentityId,
                hostAccountAutomation: { accountId: 'owner', custodianAccountId: 'owner', machineId: target.machineId,
                    installationId: installation.installationId } });
            const host = { ...target, credentials, serverHttpBaseUrl: serverUrl,
                resolveRequesterIdentity: async () => requesterIdentity, savedSecretOperationContext: operation };
            const daemon = createDaemonDeploymentActionDeps({ ...host,
                runtime: createOwnServerDeploymentRuntimeForHost({ ...host, async acquirePluginRuntimeRegistryLease() {
                    const lease = pluginReloadController.tryAcquireRuntimeRegistry();
                    if (!lease) throw new Error('Expected admitted native runtime');
                    return lease;
                } }), ensureServiceObservations: runtime.ensureEnvironmentServices });
            return await daemon.deploymentAction!('deployments.bindings.set', { serverId: target.serverId,
                environmentId: environment.id, expectedRevision: environment.revision, set: [{ purpose: 'dataRole',
                    service: primaryService, role: 'readOnlyPassword', source: { kind: 'secret', ref: readRoleRef, resourceRevision: 1 } }], remove: [] }, {});
        },
        async discoverDomain(job: DeploymentChildRpcV1) {
            const channel = await createRequesterCurrentnessSocketHarness();
            let prepared: Awaited<ReturnType<Awaited<ReturnType<typeof createDeploymentChildRequesterHarness>>['prepare']>> | undefined;
            try {
                requester = await createDeploymentChildRequesterHarness({ encryptionMode: 'plain', job, profileId: target.serverId,
                    serverHttpBaseUrl: serverUrl, receivingIdentity: { ...target, installationId: 'installation-a',
                        homeIdentityId: identity.homeServerIdentityId } });
                prepared = await requester.prepare();
                const handlers = new Map<string, RpcHandler>();
                registerDaemonDeploymentChildRpcHandler({ registerHandler(method, handler) { handlers.set(method, handler); } }, {
                    machineId: target.machineId,
                    ensureServiceObservations: runtime.ensureEnvironmentServices,
                    resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }),
                    resolveRequesterRuntime: ingress => resolveAdmittedRequesterAccountReadRuntime({ ingress, ...target,
                        installationId: 'installation-a', isInstalledCurrent: () => true }),
                    resolveInstalledRuntime: async () => ({ ...target, accountId: 'owner', credentials,
                        serverHttpBaseUrl: serverUrl, isCurrent: async () => true }),
                    acquirePluginRuntimeRegistryLease: async () => fixture.lease,
                });
                return await handlers.get(RPC_METHODS.DAEMON_DEPLOYMENT_CHILD)!(job, {
                    signal: new AbortController().signal, callerInputAuthorization: prepared.authorization,
                    originalActionEnvelope: requester.envelope, workspaceSyncSourceExecution: requester.packet,
                    machineAdmission: { actorAccountId: 'bob', custodianAccountId: 'owner', machineId: target.machineId,
                        installationId: 'installation-a', role: 'manage', encryptionMode: 'plain' },
                    verifyMachineAdmissionCurrent: async () => true,
                });
            } finally { await prepared?.dispose(); await channel.close(); }
        },
        async resolveReference(component: 'host' | 'port', applied = false) {
            const sourceEnvironment = createDeploymentEnvironmentDetailV1({ environment });
            sourceEnvironment.environment.runtimeTargetLinkId = link.id;
            sourceEnvironment.content.ownServer = { rollout: 'recreate', autoRestorePreviousRelease: false,
                ...sourceEnvironment.content.ownServer, serviceExports: appliedServiceExports };
            sourceEnvironment.targetLinks[0]!.targetLink = { ...link, machines: [target.machineId], members: [
                { machineId: target.machineId, installationId: installation.installationId, state: 'active' },
            ] };
            const host = { ...target, credentials, serverHttpBaseUrl: serverUrl,
                ensureServiceObservations: runtime.ensureEnvironmentServices,
                resolveRequesterIdentity: async () => ({ kind: 'unknown' as const, reason: 'requester_authority_unavailable' as const }),
                async acquirePluginRuntimeRegistryLease() {
                    const lease = pluginReloadController.tryAcquireRuntimeRegistry();
                    if (!lease) throw new Error('Expected admitted native runtime');
                    return lease;
                } };
            if (applied) {
                const dependencies = createDaemonDeploymentActionDeps({ ...host, runtime: createOwnServerDeploymentRuntimeForHost(host) });
                const applied = await dependencies.resolveServiceExportBinding({ exportKey: appliedServiceExports[0]!.key,
                    deploymentId: sourceDeploymentId, installationId: installation.installationId, service,
                    generation: 'retained-export-generation', destination: { host: '127.0.0.1', port: Number(referencePublication!.port) },
                }, new AbortController().signal);
                return applied ? component === 'host' ? applied.binding.destination.host : String(applied.binding.destination.port) : null;
            }
            return resolvePrivateServiceReferenceForHost({ source: { kind: 'reference', environmentId: environment.id,
                export: appliedServiceExports[0]!.key, via: 'auto', component },
                environment: createDeploymentEnvironmentDetailV1(), readEnvironment: async () => sourceEnvironment,
                host, context, actionId: 'deployments.deploy', signal: new AbortController().signal,
                owner: fixture.registry.projectManagedServices, homeServerIdentityId: identity.homeServerIdentityId,
                installationId: installation.installationId, privateKey: installationKeys.secretKey });
        },
        sourcePath: source.rootPath, workerSourcePath, scaleSourcePath, sourceDeploymentId, openedReceiptArtifacts, environmentRevision: environment.revision, credentials,
        listMachine: (readable = true) => runtime.execute({ actionId: 'machines.services.list', input: target, context,
            canReadEnvironments: async ids => new Set(readable ? ids : []) }),
        get inventoryReads() { return inventoryReads; },
        unreadableReads,
        detail: async () => MachineServicesDetailResultV1Schema.parse(await runtime.execute({ actionId: 'machines.services.detail',
            input: { ...target, serviceId: service.serviceId }, context, canReadEnvironments: async ids => new Set(ids) })),
        list: async (observation?: NonNullable<ActionExecutorContext['machineServicesListResource']>['observation']) =>
            MachineServicesListResultV1Schema.parse(await runtime.execute({ actionId: 'machines.services.list',
                input: { ...target, environmentId: environment.id },
                context: observation ? { ...context, machineServicesListResource: { observation } } : context,
                canReadEnvironments: async ids => new Set(ids), admitEnvironmentWatch: async ids => new Set(ids) })),
        async dispose() { await runtime.dispose();
            for (const composeService of composeServices)
                await fixture.registry.projectManagedServices.resolveEnvironmentService(identity.homeServerIdentityId, serviceFor(composeService))?.dispose();
            await fixture.dispose();
            for (const retainedIdentity of [identity, ...(sourceIdentity === identity ? [] : [sourceIdentity])])
                await rm(join(retainedIdentity.deploymentRoot, retainedIdentity.environmentInstanceId), { recursive: true, force: true });
            await rm(root, { recursive: true, force: true }); },
    };
}

describe('retained Environment service recovery on first use', () => {
    it('settles a selected temporary route when its connector exits and removes only that Domain', async () => {
        const fixture = await createRestartedEnvironmentFixture('running', undefined, undefined, true, false,
            'app', [], false, false, { host: '127.0.0.1', port: '25432' });
        const serverId = fixture.homeServerIdentityId;
        const { environmentId, machineId, installationId } = fixture.readInput;
        const accountId = 'admitted-requester';
        const domainId = 'temporary-domain';
        const provider = { kind: 'builtin', id: 'cloudflareQuick' } as const;
        const signal = new AbortController().signal;
        const workload = { machineId, installationId };
        const host = { acquirePluginRuntimeRegistryLease: fixture.acquireRuntimeLease,
            ensureServiceObservations: fixture.runtime.ensureEnvironmentServices };
        const job = (actionId: 'deployments.domains.add' | 'deployments.domains.verify' | 'deployments.domains.remove') =>
            DeploymentDomainTemporaryChildRpcV1Schema.parse({ v: 1, kind: 'domainTemporary', actionId, ...workload,
                input: { serverId, environmentId, domainId }, expectedDomainRevision: 1,
                providerPlacement: { serverId, accountId, environmentId, domainId, targetLinkId: fixture.targetLinkId,
                    controller: workload, workload, actionOperationId: 'operation', requestId: 'request' },
                ...(actionId === 'deployments.domains.add' ? { origin: { provider, target: { service: 'app', containerPort: 5432 } } } : {}),
            });
        const ended = createDeferred<temporaryRelayAccess.TemporaryRelayAccessStopResult>();
        const url = 'https://owner-preview.trycloudflare.com';
        const native = vi.spyOn(temporaryRelayAccess, 'openTemporaryRelayAccess').mockImplementation(async request => {
            expect(request.provider).toEqual(provider);
            expect(request.origin.url).toBe('http://127.0.0.1:25432');
            return { kind: 'ready', handle: { route: { ...temporaryRelayAccess.getTemporaryRelayAccessOffer(provider)!,
                originUrl: request.origin.url, url }, settled: ended.promise, stop: () => ended.promise } };
        });
        const remove = () => executeOwnServerTemporaryDomainForHost(host, job('deployments.domains.remove'), signal);
        try {
            const result = await executeOwnServerTemporaryDomainForHost(host, job('deployments.domains.add'), signal);
            expect(DeploymentDomainTemporaryChildResultV1Schema.parse(result)).toEqual({ kind: 'ready',
                route: { provider, url, audience: 'public', testOnly: true } });
            expect(listOwnServerTemporaryDomainRoutesForHost({ serverId, accountId })).toMatchObject([{ domainId, url }]);
            expect(listOwnServerTemporaryDomainRoutesForHost({ serverId, accountId: 'owner' })).toEqual([]);
            ended.resolve({ kind: 'stopped', reason: 'connector_exited', exitCode: 7 });
            await ended.promise;
            const verified = await executeOwnServerTemporaryDomainForHost(host, job('deployments.domains.verify'), signal);
            expect(DeploymentDomainTemporaryChildResultV1Schema.parse(verified)).toEqual({ kind: 'stopped', reason: 'connector_exited' });
            expect(listOwnServerTemporaryDomainRoutesForHost({ serverId, accountId })).toEqual([]);
            await expect(remove()).resolves.toEqual({ kind: 'removed' });
            expect(native).toHaveBeenCalledTimes(1);
        } finally {
            ended.resolve({ kind: 'stopped', reason: 'stopped_by_request' });
            await remove();
            await fixture.dispose();
        }
    });

    it.each(['its service runs again', 'a new container serves it', 'Happier starts again', 'another app took its port',
        'it is removed while Happier starts', 'the saved address lacks account authorship'] as const)('restores a Tailscale address when appropriate (%s)', async kase => {
        const lacksAuthorship = kase === 'the saved address lacks account authorship';
        const fixture = await createRestartedEnvironmentFixture('running', lacksAuthorship ? 'e2ee' : 'plain', undefined, true, false,
            'app', [], false, false, { host: '127.0.0.1', port: '25432' });
        const serverId = fixture.homeServerIdentityId;
        const { environmentId, machineId, installationId } = fixture.readInput;
        const provider = { kind: 'builtin', id: 'tailscaleServe' } as const;
        const domainId = `tailnet-domain-${kase}`;
        const address = 'home.tailnet.ts.net:24431';
        const workload = { machineId, installationId };
        const providerPlacement = { serverId, accountId: 'owner', environmentId, domainId, targetLinkId: fixture.targetLinkId,
            controller: workload, workload, actionOperationId: 'operation', requestId: 'request' };
        const added = kase === 'its service runs again' || kase === 'a new container serves it';
        const signal = new AbortController().signal;
        const host = { acquirePluginRuntimeRegistryLease: fixture.acquireRuntimeLease,
            ensureServiceObservations: fixture.runtime.ensureEnvironmentServices };
        const run = (actionId: 'deployments.domains.add' | 'deployments.domains.verify' | 'deployments.domains.remove') =>
            executeOwnServerTemporaryDomainForHost(host, DeploymentDomainTemporaryChildRpcV1Schema.parse({ v: 1, kind: 'domainTemporary', actionId, ...workload,
                input: { serverId, environmentId, domainId }, expectedDomainRevision: 1, providerPlacement,
                ...(actionId === 'deployments.domains.add' ? { origin: { provider, target: { service: 'app', containerPort: 5432 } } } : {}),
            }), signal);
        // The Home's saved address, read by the restarted daemon.
        const warnings = vi.mocked(logger.warnLocalFile);
        const readHome = vi.mocked(axios.request).getMockImplementation()!;
        const domain = { v: 1, id: domainId, environmentId, targetLinkId: fixture.targetLinkId, revision: 1, state: 'active',
            contentArtifactId: 'tailnet-content', contentHeaderVersion: 1, contentBodyVersion: 1, createdByAccountId: 'owner',
            placements: [], provider: true, providerPlacement, createdAtMs: 1, updatedAtMs: 1 };
        vi.mocked(axios.request).mockImplementation(async request => new URL(request.url!).pathname.endsWith(`/${environmentId}/domains`)
            ? { status: 200, data: { ok: true, environmentId, revision: 1, nextCursor: null,
                domains: added ? [] : [domain] } } : readHome(request));
        const readArtifact = vi.mocked(axios.get).getMockImplementation()!;
        const reading = createDeferred<void>();
        const answered = createDeferred<void>();
        if (kase !== 'it is removed while Happier starts') answered.resolve();
        // What a daemon that was killed left running: this address's own program, and one of another address.
        const ownerTag = (id: string) => formatProcessOwnerTag({ happierHomeDir: configuration.happyHomeDir, owner: { kind: 'service', serviceId: `address/${id}` } });
        const leave = (id: string) => spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'], {
            stdio: 'ignore', env: { PATH: process.env.PATH, HAPPIER_PROCESS_OWNER: ownerTag(id) } });
        const leftovers = kase === 'Happier starts again' && process.platform === 'linux' ? [leave(domainId), leave('another-address')] : [];
        let leftoverRanAtOpen: boolean | undefined;
        const restoredKey = await createResourceDataKey({ suite: 'legacy', purpose: 'artifact', credentials: fixture.credentials,
            mode: lacksAuthorship ? 'e2ee' : 'plain' });
        const encode = (value: unknown) => restoredKey.mode === 'plain' ? encodePlainArtifactStoredContent(value)
            : encodeBase64(encryptWithDataKey(value, restoredKey.dataKey));
        vi.mocked(axios.get).mockImplementation(async (url, options) => new URL(url).pathname === '/v1/artifacts/tailnet-content'
            ? (reading.resolve(), await answered.promise, { status: 200, data: { id: 'tailnet-content', ownerAccountId: 'owner', access: 'owner', publicAudience: 'none',
                encryptionMode: restoredKey.mode, dataEncryptionKey: restoredKey.dataEncryptionKey ?? ARTIFACT_PLAIN_DATA_KEY_MARKER,
                header: encode({ kind: 'deployment-domain.v1', title: 'Domain', environmentId }),
                body: encode({ body: JSON.stringify({ hostname: address, target: { service: 'app', containerPort: 5432 },
                    ingress: { provider, config: { machineId }, credentialRefs: [] },
                    providerObservation: { v: 1, state: 'active', hostname: address, dns: [] },
                    temporaryProviderObservation: { audience: 'tailnet', testOnly: false } }) }),
                headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } }) : readArtifact(url, options));
        const native = vi.spyOn(temporaryRelayAccess, 'openTemporaryRelayAccess').mockImplementation(async request => {
            expect(request.ctx.env.HAPPIER_PROCESS_OWNER).toBe(ownerTag(domainId));
            if (leftovers[0]) leftoverRanAtOpen ??= !await waitForProcessExit(leftovers[0].pid!, { timeoutMs: 0 });
            if (kase === 'another app took its port') return { kind: 'unavailable', reason: 'tailscale_root_slot_conflict' };
            const settled = createDeferred<temporaryRelayAccess.TemporaryRelayAccessStopResult>();
            const stop = (reason: 'origin_stopped' | 'stopped_by_request') => { settled.resolve({ kind: 'stopped', reason }); return settled.promise; };
            request.origin.signal.addEventListener('abort', () => { void stop('origin_stopped'); }, { once: true });
            return { kind: 'ready', handle: { route: { ...temporaryRelayAccess.getTemporaryRelayAccessOffer(provider)!,
                originUrl: request.origin.url, url: `https://${address}` }, settled: settled.promise, stop: () => stop('stopped_by_request') } };
        });
        const ready = { kind: 'ready', route: { provider, url: `https://${address}`, audience: 'tailnet', testOnly: false } };
        try {
            if (added) {
                await expect(run('deployments.domains.add')).resolves.toEqual(ready);
                if (kase === 'its service runs again') await fixture.stopPrimaryService();
                else await fixture.readHandle()!.dispose();
                await vi.waitFor(async () => expect(await run('deployments.domains.verify')).toEqual({ kind: 'stopped', reason: 'origin_stopped' }));
                if (kase === 'its service runs again') await fixture.startExporter();
                else await fixture.recoverWithReferences(async () => undefined);
            } else {
                await fixture.runtime.ensureEnvironmentServices();
            }
            if (kase === 'it is removed while Happier starts') {
                await reading.promise;
                await expect(run('deployments.domains.remove')).resolves.toEqual({ kind: 'removed' });
                answered.resolve();
                await new Promise(resolve => setTimeout(resolve, 500));
                await expect(run('deployments.domains.verify')).resolves.toEqual({ kind: 'stopped', reason: 'connector_not_running' });
                expect(native).not.toHaveBeenCalled();
                return;
            }
            if (lacksAuthorship) {
                const refusal = () => warnings.mock.calls.some(([, detail]) => {
                    const fields = detail as { domainId?: string; failureCause?: { errorCode?: string } } | undefined;
                    return fields?.domainId === domainId && fields.failureCause?.errorCode === 'saved_content_authorship_required';
                });
                await vi.waitFor(() => expect(refusal() || native.mock.calls.length > 0).toBe(true));
                expect(native.mock.calls.length).toBe(0);
                expect(refusal()).toBe(true);
                return;
            }
            // It comes back by itself: nobody asks about it first.
            const reopened = added ? 2 : 1;
            await vi.waitFor(() => expect(native).toHaveBeenCalledTimes(reopened), { timeout: 5_000 });
            expect(native.mock.lastCall![0]).toMatchObject({ provider, address: `https://${address}` });
            expect(DeploymentDomainTemporaryChildResultV1Schema.parse(await run('deployments.domains.verify')))
                .toEqual(kase === 'another app took its port' ? { kind: 'stopped', reason: 'address_taken' } : ready);
            if (leftovers.length) {
                expect(leftoverRanAtOpen).toBe(false);
                expect(await waitForProcessExit(leftovers[1]!.pid!, { timeoutMs: 0 })).toBe(false);
            }
            const calls = native.mock.calls.length;
            await expect(run('deployments.domains.remove')).resolves.toEqual({ kind: 'removed' });
            await fixture.stopPrimaryService();
            await fixture.startExporter();
            await expect(run('deployments.domains.verify')).resolves.toEqual({ kind: 'stopped', reason: 'connector_not_running' });
            expect(native).toHaveBeenCalledTimes(calls);
        } finally {
            for (const leftover of leftovers) leftover.kill('SIGKILL');
            await run('deployments.domains.remove');
            await fixture.dispose();
        }
    });

    it.skipIf(process.platform !== 'linux')('says an address is removed only when the program a killed Happier left serving it has ended', async () => {
        const domainId = 'left-quick-tunnel';
        const workload = { machineId: 'machine-a', installationId: 'installation-a' };
        const input = { serverId: 'home', environmentId: 'environment', domainId };
        const remove = () => executeOwnServerTemporaryDomainForHost({ async acquirePluginRuntimeRegistryLease() { throw new Error('not needed'); } },
            DeploymentDomainTemporaryChildRpcV1Schema.parse({ v: 1, kind: 'domainTemporary', actionId: 'deployments.domains.remove', ...workload,
                input, expectedDomainRevision: 1, providerPlacement: { ...input, accountId: 'owner', targetLinkId: 'link',
                    controller: workload, workload, actionOperationId: 'operation', requestId: 'request' } }), new AbortController().signal);
        const leftover = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'], { stdio: 'ignore', env: { PATH: process.env.PATH,
            HAPPIER_PROCESS_OWNER: formatProcessOwnerTag({ happierHomeDir: configuration.happyHomeDir, owner: { kind: 'service', serviceId: `address/${domainId}` } }) } });
        const nativeKill = process.kill.bind(process);
        // The computer refuses to end it.
        const kill = vi.spyOn(process, 'kill').mockImplementation((pid, signal) =>
            Math.abs(pid) === leftover.pid && signal !== 0 ? true : nativeKill(pid, signal));
        try {
            await expect(remove()).resolves.toEqual({ kind: 'unavailable', reason: 'connector_still_running' });
            kill.mockRestore();
            await expect(remove()).resolves.toEqual({ kind: 'removed' });
            expect(await waitForProcessExit(leftover.pid!, { timeoutMs: 0 })).toBe(true);
        } finally { kill.mockRestore(); leftover.kill('SIGKILL'); }
    }, 30_000);

    it.skipIf(process.platform !== 'linux').for([
        ['running', undefined], ['stopped', undefined], ['stopped', 'mixed-service-sources'],
    ] as const)('restores the retained Compose exporter when it is %s at daemon start (%s)', async ([nativeState, sourceCase], { signal }) => {
        const receiver = createServer((request, response) => {
            if (request.url === '/flush') response.statusCode = 200;
            response.end('collector after restart');
        });
        receiver.listen(0, '127.0.0.1');
        await once(receiver, 'listening');
        const address = receiver.address();
        if (!address || typeof address === 'string') throw new Error('Expected a TCP receiver');
        const recovery = createDeferred<void>();
        const lifetime = new AbortController();
        const collector = createDeploymentTelemetryHost({
            serverBaseUrl: 'https://home.test', machineId: 'machine-a', token: 'fixture',
            subscribeMachineChanges: () => () => {},
            onRefreshError: recovery.reject,
            async restoreLocalDeploymentRelays() {
                await fixture.runtime.ensureEnvironmentServices();
                recovery.resolve();
            },
        });
        const fixture = await createRestartedEnvironmentFixture(nativeState, 'e2ee', sourceCase, true, false,
            'app', [], false, false, undefined, false, collector.readEndpoint);
        try {
            if (fixture.workerSourcePath) await rm(fixture.workerSourcePath, { recursive: true });
            const exporter = new URL((await fixture.docker.readRuntimeEnvironment('app')).OTEL_EXPORTER_OTLP_ENDPOINT!);
            await expect(fixture.docker.readPrivateRelaySocketPath(exporter.hostname)).rejects.toThrow('fixture_private_relay_missing');
            collector.bind(lifetime.signal).exposeEndpoint(() => `http://127.0.0.1:${address.port}`);
            if (fixture.workerSourcePath) {
                await expect(recovery.promise).rejects.toMatchObject({ errorCode: 'ENOENT' });
            } else {
                await recovery.promise;
            }
            let socketPath: string;
            if (nativeState === 'stopped') {
                await expect(fixture.docker.readPrivateRelaySocketPath(exporter.hostname)).rejects.toThrow('fixture_private_relay_missing');
                await fixture.startExporter();
                socketPath = await fixture.docker.waitForRunningPrivateRelaySocketPath(exporter.hostname, signal);
                const status = await new Promise<number | undefined>((resolve, reject) => {
                    get({ socketPath, path: '/flush', agent: false, signal }, response => {
                        response.resume();
                        response.once('end', () => resolve(response.statusCode));
                        response.once('error', reject);
                    }).once('error', reject);
                });
                expect(status).toBe(200);
            } else {
                socketPath = await fixture.docker.readPrivateRelaySocketPath(exporter.hostname);
            }
            expect(await readRelayHttpBody(socketPath)).toBe('collector after restart');
            if (fixture.workerSourcePath) {
                expect(await fixture.listMachine()).toMatchObject({ kind: 'snapshot', services: expect.arrayContaining([
                    expect.objectContaining({ serviceId: fixture.service.serviceId, state: 'healthy' }),
                    expect.objectContaining({ serviceId: fixture.serviceFor('worker').serviceId,
                        failureCause: expect.objectContaining({ errorCode: 'ENOENT' }) }),
                ]) });
                expect(await readRelayHttpBody(await fixture.docker.readPrivateRelaySocketPath(exporter.hostname))).toBe('collector after restart');
            } else {
                await fixture.runtime.ensureEnvironmentServices();
                expect(fixture.inventoryReads).toBe(1);
            }
            expect((await fixture.docker.readInvocations()).filter(call => call.args.includes('up'))).toHaveLength(1);
            const handle = fixture.readHandle();
            if (!handle?.readNativeEffectKeys) throw new Error('Expected a recovered native service observation');
            await releaseRemovedServiceReferenceForwards(new Set([handle.retirementSignal]), await handle.readNativeEffectKeys());
            await expect(fixture.docker.readPrivateRelaySocketPath(exporter.hostname)).rejects.toThrow('fixture_private_relay_missing');
        } finally {
            lifetime.abort();
            try { await fixture.dispose(); }
            finally { await new Promise<void>(resolve => receiver.close(() => resolve())); }
        }
    });

    it.skipIf(process.platform !== 'linux').for(['running', 'stopped'] as const)(
        'restores the retained private collector Domain exporter when %s without a standalone endpoint', async (state, { signal }) => {
            const receiver = createServer((_request, response) => response.end('deployed collector'));
            receiver.listen(0, '127.0.0.1');
            await once(receiver, 'listening');
            const address = receiver.address();
            if (!address || typeof address === 'string') throw new Error('Expected a TCP receiver');
            const fixture = await createRestartedEnvironmentFixture(state, 'e2ee', undefined, true, false,
                'app', [], false, false, undefined, false, undefined, false, true);
            const execDocker = promisify(execFile);
            const engine = { id: fixture.engineId, kind: 'native' as const };
            let original: Awaited<ReturnType<typeof acquirePrivateServiceContainerBridge>> | undefined;
            let lostListener = false;
            try {
                original = await acquirePrivateServiceContainerBridge({ docker: { engineId: engine.id,
                    async run(args) {
                        const result = await execDocker(fixture.docker.executablePath, args);
                        return { ...result, exitCode: 0 };
                    },
                    async removeOwnedContainer(id) {
                        if (lostListener) return { stdout: '', exitCode: 0 };
                        return { ...await execDocker(fixture.docker.executablePath, ['container', 'rm', '--force', id]), exitCode: 0 };
                    },
                }, engine, networkId: fixture.networkId, route: { key: fixture.relayKey },
                forward: { host: address.address, port: address.port }, preserveHttpOrigin: true });
                const exporter = new URL((await fixture.docker.readRuntimeEnvironment('app')).OTEL_EXPORTER_OTLP_ENDPOINT!);
                expect(original.host).toBe(exporter.hostname);
                const previousSocket = await fixture.docker.readPrivateRelaySocketPath(exporter.hostname);
                expect(await readRelayHttpBody(previousSocket)).toBe('deployed collector');
                // A daemon process exit removes the listener while Docker keeps the alias and its private config.
                await unlink(previousSocket);
                lostListener = true;
                await fixture.runtime.ensureEnvironmentServices();
                if (state === 'stopped') {
                    await expect(readRelayHttpBody(previousSocket)).rejects.toMatchObject({ code: 'ENOENT' });
                    await fixture.startExporter();
                } else {
                    expect(await readRelayHttpBody(previousSocket)).toBe('deployed collector');
                }
                const socketPath = await fixture.docker.waitForRunningPrivateRelaySocketPath(exporter.hostname, signal);
                expect(await readRelayHttpBody(socketPath)).toBe('deployed collector');
                expect(await readFile(join(socketPath, '..', 'haproxy.cfg'), 'utf8'))
                    .toContain(`http-request set-header Host ${address.address}:${address.port}`);
            } finally {
                await fixture.dispose();
                await original?.close();
                await new Promise<void>(resolve => receiver.close(() => resolve()));
            }
        });

    it('awaits the restored reference cleanup and leaves observation retirement to the teardown proof', async () => {
        const fixture = await createRestartedEnvironmentFixture();
        const started = createDeferred<void>();
        const complete = createDeferred<void>();
        const close = vi.fn(async () => { started.resolve(); await complete.promise; });
        let retired: Promise<void> | undefined;
        try {
            expect(await fixture.recoverWithReferences(async () => ({ close }))).toEqual([]);
            const handle = fixture.readHandle();
            if (!handle?.readNativeEffectKeys) throw new Error('Expected a recovered native service observation with effect keys');
            const keys = await handle.readNativeEffectKeys();
            retired = releaseRemovedServiceReferenceForwards(new Set([handle.retirementSignal]), keys);
            const winner = await Promise.race([started.promise.then(() => 'started'), retired.then(() => 'finished')]);
            expect(winner).toBe('started');
            expect(fixture.readHandle()).toBe(handle);
            complete.resolve();
            await retired;
            await handle.dispose();
            expect(close).toHaveBeenCalledTimes(1);
        } finally {
            complete.resolve();
            await retired?.catch(() => undefined);
            await fixture.dispose();
        }
    });

    it.each(['plain', 'e2ee'] as const)('publishes the restored stopped service through the native notice owner with its current restart choice ($0)', async mode => {
        const fixture = await createRestartedEnvironmentFixture('stopped', mode);
        try {
            const listed = await fixture.list();
            expect(listed).toMatchObject({ kind: 'snapshot', services: [{ state: 'stopped' }] });
            if (listed.kind !== 'snapshot') throw new Error('Expected restored service inventory');
            await vi.waitFor(async () => {
                expect(await fixture.readNotices(), JSON.stringify(fixture.noticeDiagnostics())).toEqual(expect.arrayContaining([expect.objectContaining({
                    kind: 'account_notice.v1', healthPhase: 'open',
                    source: { kind: 'host', topic: 'service_health', subject: expect.objectContaining({ kind: 'environment',
                        environmentId: fixture.readInput.environmentId }) },
                    title: expect.stringContaining('app stopped'),
                    recoveryChoices: [expect.objectContaining({ actionId: 'deployments.restart', input: expect.objectContaining({
                        environmentId: fixture.readInput.environmentId, deploymentId: fixture.readInput.deploymentId,
                        service: fixture.service, expectedGeneration: listed.services[0]!.generation,
                    }) })],
                })]));
            });
            expect((await fixture.docker.readInvocations()).filter(call => call.args.includes('up'))).toHaveLength(1);
            const notice = (await fixture.readNotices()).find(value => value?.kind === 'account_notice.v1'
                && value.source.kind === 'host' && value.source.topic === 'service_health'
                && value.page && 'kind' in value.page && value.page.kind === 'host' && value.page.page === 'environment');
            if (notice?.kind !== 'account_notice.v1') throw new Error('Expected restored service notice');
            const restart = notice.recoveryChoices?.find(choice => choice.actionId === 'deployments.restart');
            if (!restart) throw new Error('Expected native restart recovery choice');
            expect(await fixture.executeNoticeRestart(restart.input)).toMatchObject({ ok: true,
                result: { kind: 'observed', serviceId: fixture.service.serviceId, generation: listed.services[0]!.generation } });
            expect((await fixture.docker.readInvocations()).filter(call => call.args.includes('restart'))).toHaveLength(1);
        } finally { await fixture.dispose(); }
    });
    it.each([false, true])('resolves the captured DB-MOVE loopback export after a restart without first opening Machine Services (applied=%s)', async applied => {
        // COR3-164/dbmove/svcs.json and COR3B-DATA-1115/dbmove/dest-export-save.input.json:
        // the retained database was running with this publication, but cutover returned service_export_unavailable.
        const fixture = await createRestartedEnvironmentFixture('running', 'plain', undefined, true, false, 'database', [
            { containerPort: 5432, exposure: 'loopback', key: 'cor3b-move-db', scheme: 'postgres',
                service: 'database', transport: { kind: 'iroh' } },
        ], false, false, { host: '127.0.0.1', port: '32785' });
        try {
            expect(fixture.readHandle()).toBeNull();
            await expect(fixture.resolveReference('host', applied)).resolves.toBe('127.0.0.1');
            await expect(fixture.resolveReference('port', applied)).resolves.toBe('32785');
            expect(fixture.inventoryReads).toBe(1);
        } finally { await fixture.dispose(); }
    });
    it('reads a healthy selected service when another retained service source is missing', async () => {
        const fixture = await createRestartedEnvironmentFixture('running', 'plain', 'mixed-service-sources', true, false, 'app', [], true);
        try {
            await rm(fixture.sourcePath, { recursive: true });
            expect(await fixture.reads('deployments.health.read', {
                ...fixture.readInput, service: fixture.serviceFor('worker'),
            }, fixture.context)).toMatchObject({ ok: true, freshness: 'current', health: 'healthy' });
            expect(await fixture.reads('deployments.health.read', fixture.readInput, fixture.context))
                .toMatchObject({ ok: false, errorCode: 'ENOENT',
                    failureCause: { phase: 'service.restoration', errorCode: 'ENOENT' } });
        } finally { await fixture.dispose(); }
    });
    it('recovers a cold selected Environment without opening another Environment’s unreadable Artifact', async () => {
        const fixture = await createRestartedEnvironmentFixture('running', 'plain', undefined, true, false, 'app', [], false,
            false, undefined, true);
        try {
            expect(fixture.readHandle()).toBeNull();
            const exact = await fixture.reads('deployments.health.read', fixture.readInput, fixture.context);
            expect({ exact, unreadableReads: fixture.unreadableReads }).toMatchObject({
                exact: { ok: true, health: 'healthy', freshness: 'current' }, unreadableReads: [],
            });
            expect(await fixture.listMachine()).toMatchObject({ ok: false });
            expect(fixture.unreadableReads).toEqual(['environment', 'receipts', 'artifact']);
            expect(await fixture.reads('deployments.health.read', fixture.readInput, fixture.context))
                .toMatchObject({ ok: true, health: 'healthy' });
            expect(fixture.inventoryReads).toBe(2);
        } finally { await fixture.dispose(); }
    });
    it('preserves the retained service restoration cause through default bindings preparation', async () => {
        const fixture = await createRestartedEnvironmentFixture('running', 'plain', undefined, true, false, 'app', [], true, true);
        try {
            await rm(fixture.sourcePath, { recursive: true });
            await expect(fixture.runtime.ensureEnvironmentServices()).rejects.toMatchObject({ ok: false, errorCode: 'ENOENT',
                failureCause: { phase: 'service.restoration', errorClass: 'Error', errorCode: 'ENOENT', httpStatus: null } });
            expect(await fixture.prepareBindings()).toMatchObject({ ok: false, errorCode: 'ENOENT',
                failureCause: { phase: 'service.restoration', errorClass: 'Error', errorCode: 'ENOENT', httpStatus: null } });
        } finally { await fixture.dispose(); }
    });
    it('keeps healthy services visible when a retained restoration source directory is missing', async () => {
        const fixture = await createRestartedEnvironmentFixture('running', 'plain', 'mixed-service-sources', true, false, 'app', [], true);
        try {
            // Real OS loss after native creation reproduces the cold Services read;
            // the other service's source and all domain owners remain real.
            await rm(fixture.sourcePath, { recursive: true });
            const listed = await fixture.listMachine();
            expect(listed).toMatchObject({ kind: 'snapshot', services: expect.arrayContaining([
                expect.objectContaining({ serviceId: fixture.service.serviceId, state: 'unknown',
                    generation: null, unavailableReason: 'unavailable',
                    failureCause: { phase: 'service.restoration', errorClass: 'Error', errorCode: 'ENOENT', httpStatus: null },
                    capabilities: { exec: false, start: false, stop: false, restart: false, logs: false, accounting: false } }),
                expect.objectContaining({ serviceId: fixture.serviceFor('worker').serviceId, state: 'healthy' }),
            ]) });
            const snapshot = MachineServicesListResultV1Schema.parse(listed);
            expect(snapshot.kind === 'snapshot' && snapshot.services).toHaveLength(2);
            expect(await fixture.listMachine()).toMatchObject({ kind: 'snapshot', services: expect.arrayContaining([
                expect.objectContaining({ serviceId: fixture.service.serviceId, state: 'unknown', generation: null,
                    failureCause: expect.objectContaining({ errorCode: 'ENOENT' }) }),
                expect.objectContaining({ serviceId: fixture.serviceFor('worker').serviceId, state: 'healthy' }),
            ]) });
            expect(await fixture.listMachine(false)).toEqual({ kind: 'snapshot', services: [] });
            expect(await fixture.detail()).toMatchObject({ kind: 'service', service: expect.objectContaining({
                serviceId: fixture.service.serviceId, state: 'unknown', generation: null,
                failureCause: { phase: 'service.restoration', errorClass: 'Error', errorCode: 'ENOENT', httpStatus: null },
            }) });
            const calls = await fixture.docker.readInvocations();
            expect(calls.filter(call => call.args.includes('up'))).toHaveLength(1);
            expect(calls.filter(call => call.args.includes('stop') || call.args.includes('down') || call.args.includes('rm'))).toEqual([]);
        } finally { await fixture.dispose(); }
    });
    it('retires an unfiltered failed-only Services observation on its Environment access change', async () => {
        const fixture = await createRestartedEnvironmentFixture('running', 'plain', undefined, true, false, 'app', [], true);
        const demand = new AbortController();
        let held: { dispose(): void | Promise<void> } | undefined;
        let publishAccess: ((event: RequesterEnvironmentAccessObservation) => void) | undefined;
        const observation: NonNullable<NonNullable<ActionExecutorContext['machineServicesListResource']>['observation']> = {
            signal: demand.signal, invalidate() {}, retire() { demand.abort(); },
            accept(subscription) { held = subscription; },
        };
        try {
            await rm(fixture.sourcePath, { recursive: true });
            const listed = await fixture.runtime.execute({ actionId: 'machines.services.list',
                input: { serverId: fixture.readInput.serverId, machineId: fixture.readInput.machineId },
                context: { ...fixture.context, machineServicesListResource: { observation } },
                canReadEnvironments: async ids => new Set(ids),
                // The external Account access feed is the subscription boundary;
                // restoration, disclosure selection and stream retirement stay real.
                async observeEnvironmentAccessChanges(listener) {
                    publishAccess = listener;
                    return { async dispose() { publishAccess = undefined; } };
                },
            });
            expect(listed).toMatchObject({ kind: 'snapshot', services: [expect.objectContaining({
                serviceId: fixture.service.serviceId, generation: null, state: 'unknown',
                failureCause: expect.objectContaining({ errorCode: 'ENOENT' }),
            })] });
            expect(fixture.readHandle()).toBeNull();
            const unavailableDemand = new AbortController();
            let unavailableSubscription: { dispose(): void | Promise<void> } | undefined;
            try {
                const unavailable = await fixture.runtime.execute({ actionId: 'machines.services.list',
                    input: { serverId: fixture.readInput.serverId, machineId: fixture.readInput.machineId },
                    context: { ...fixture.context, machineServicesListResource: { observation: {
                        signal: unavailableDemand.signal, invalidate() {}, retire() { unavailableDemand.abort(); },
                        accept(subscription) { unavailableSubscription = subscription; },
                    } } },
                    canReadEnvironments: async ids => new Set(ids),
                    observeEnvironmentAccessChanges: async () => ({ ok: false, errorCode: 'admission_unavailable', error: 'admission_unavailable' }),
                });
                expect(unavailable, 'a failed-only Environment row still requires the access observer')
                    .toMatchObject({ ok: false, errorCode: 'admission_unavailable' });
            } finally { unavailableDemand.abort(); await unavailableSubscription?.dispose(); }
            if (!publishAccess) throw new Error('Expected admitted Account access subscription');
            publishAccess({ kind: 'changes', environmentIds: ['unrelated-environment'] });
            expect(demand.signal.aborted).toBe(false);
            publishAccess({ kind: 'changes', environmentIds: [fixture.service.environmentId] });
            expect(demand.signal.aborted).toBe(true);
        } finally {
            demand.abort();
            await held?.dispose();
            await fixture.dispose();
        }
    });
    it('restores applied Iroh export declarations on the recreated managed service handle', async () => {
        const appliedServiceExports: DeploymentServiceExportV1[] = [{ key: 'database', service: 'app', containerPort: 5432,
            scheme: 'postgres', exposure: 'loopback', transport: { kind: 'iroh' } }];
        const fixture = await createRestartedEnvironmentFixture('running', undefined, undefined, true, false, 'app', appliedServiceExports);
        try {
            expect(fixture.readHandle()).toBeNull();
            await fixture.list();
            expect(fixture.readHandle()?.appliedServiceExports).toEqual(appliedServiceExports);
        } finally { await fixture.dispose(); }
    });
    it('publishes a retained reference failure in the existing consumer diagnostic without stopping native custody', async () => {
        const fixture = await createRestartedEnvironmentFixture('running');
        try {
            await fixture.list();
            const handle = fixture.readHandle();
            if (!handle?.reportDependencyFailure) throw new Error('Retained consumer diagnostics required');
            handle.reportDependencyFailure({ ok: false, errorCode: 'private_service_destination_unreachable', error: 'private_service_destination_unreachable' });
            expect(handle.snapshot().diagnostics).toEqual(expect.arrayContaining([
                expect.objectContaining({ code: 'private_service_destination_unreachable', severity: 'error' }),
            ]));
            expect(handle.retirementSignal.aborted).toBe(false);
            expect(await fixture.list()).toMatchObject({ kind: 'snapshot', services: [expect.objectContaining({
                health: expect.objectContaining({ status: 'down', reason: 'private_service_destination_unreachable' }),
            })] });
            handle.reportDependencyFailure(null);
            expect((await fixture.list())).not.toMatchObject({ kind: 'snapshot', services: [expect.objectContaining({
                health: expect.objectContaining({ reason: 'private_service_destination_unreachable' }),
            })] });
        } finally { await fixture.dispose(); }
    });
    it('retires Environment observation custody at ApiMachine replacement without stopping its native container', async () => {
        const fixture = await createRestartedEnvironmentFixture('running');
        try {
            await fixture.list();
            const handle = fixture.readHandle();
            expect(handle?.retirementSignal.aborted).toBe(false);
            await fixture.runtime.dispose();
            expect(handle?.retirementSignal.aborted).toBe(true);
            expect(fixture.readHandle()).toBeNull();
            const calls = await fixture.docker.readInvocations();
            expect(calls.filter(call => call.args.includes('stop') || call.args.includes('down') || call.args.includes('rm'))).toEqual([]);
        } finally { await fixture.dispose(); }
    });
    it.each([{ service: 'uptime-kuma', state: 'running' }, { service: 'linkding', state: 'running' },
        { service: 'linkding', state: 'removed' }] as const)('recovers Store $service Docker when Domain discovery is the first read after restart ($state)', async ({ service, state }) => {
        const fixture = await createRestartedEnvironmentFixture(state, 'plain', undefined, false, false, service);
        try {
            const job = DeploymentChildRpcV1Schema.parse({ v: 1, kind: 'domainDiscover', actionId: 'deployments.domains.add',
                machineId: fixture.readInput.machineId, installationId: 'installation-a',
                input: { serverId: fixture.readInput.serverId, environmentId: fixture.service.environmentId,
                    targetLinkId: fixture.targetLinkId, expectedRevision: 1, expectedTargetLinkRevision: 1,
                    domainId: 'store-domain', requestKey: 'discover-domain', contentArtifactId: 'domain-content',
                    contentHeaderVersion: 1, contentBodyVersion: 1 } });
            if (job.kind !== 'domainDiscover') throw new Error('Expected Domain discovery');
            // The next real prerequisite is Caddy setup, which this read-only
            // fixture deliberately does not grant. It must get past Docker and replicas.
            const result = await fixture.discoverDomain(job);
            if (state === 'removed') {
                expect(result).toMatchObject({ ok: false, errorCode: 'service_unavailable',
                    failureCause: { phase: 'deployment.domain.service_docker', errorCode: 'service_unavailable' },
                    details: { step: 'service_docker', requiredFact: 'managedServiceDocker', remedy: expect.any(String) } });
                expect(fixture.inventoryReads).toBe(1);
                return;
            }
            expect(result).toMatchObject({ ok: false, errorCode: 'admin_access_unavailable' });
            expect(fixture.inventoryReads).toBe(1);
            expect(await fixture.list()).toMatchObject({ kind: 'snapshot', services: [{
                serviceId: fixture.service.serviceId, state: 'healthy' }] });
            expect(fixture.inventoryReads, 'Domain and Services share the same recovery attempt').toBe(1);
            expect((await fixture.docker.readInvocations()).filter(call => call.args.includes('up'))).toHaveLength(1);
        } finally { await fixture.dispose(); }
    });

    it('reads cold Logs and recovers an ops/compose.yaml service alongside a root-level service from another release', async () => {
        const fixture = await createRestartedEnvironmentFixture('running', undefined, 'mixed-service-sources', true, false,
            'app', [], false, false, undefined, false, undefined, true);
        try {
            expect(fixture.readHandle()).toBeNull();
            expect(await fixture.reads('deployments.logs.read', { ...fixture.readInput,
                deploymentId: fixture.sourceDeploymentId, kind: 'runtime' }, fixture.context))
                .toMatchObject({ ok: true, logs: { kind: 'page', page: { text: expect.stringContaining('deployment diagnostic') } } });
            expect(await fixture.reads('deployments.logs.read', { ...fixture.readInput,
                service: fixture.serviceFor('worker'), kind: 'runtime' }, fixture.context))
                .toMatchObject({ ok: true, logs: { kind: 'page' } });
            expect(fixture.readHandle()).toBeNull();
            expect(await fixture.list()).toMatchObject({ kind: 'snapshot', services: expect.arrayContaining([
                expect.objectContaining({ serviceId: fixture.service.serviceId, state: 'healthy' }),
                expect.objectContaining({ serviceId: fixture.serviceFor('worker').serviceId, state: 'healthy' }),
            ]) });
        } finally { await fixture.dispose(); }
    });

    it('lists scaled replicas after restart and resumes quiet automatic scale-down', async () => {
        const fixture = await createRestartedEnvironmentFixture('running', 'plain', 'scaled-service', false);
        try {
            expect(fixture.readHandle()).toBeNull();
            // The daemon binding calls this same owner on startup, without a screen open.
            await fixture.runtime.ensureEnvironmentServices();
            expect(fixture.readHandle()).not.toBeNull();
            expect(await fixture.list()).toMatchObject({ kind: 'snapshot', services: [{
                serviceId: fixture.service.serviceId, state: 'healthy', runningCopies: 2,
            }] });
            expect(await fixture.reads('deployments.logs.read', { ...fixture.readInput, kind: 'runtime' },
                { ...fixture.context, authority: 'account_automation' }))
                .toMatchObject({ ok: false, errorCode: 'secret_redaction_unavailable' });
            await fixture.docker.setCpuPercent(0);
            const now = Date.now();
            const clock = vi.spyOn(Date, 'now');
            try {
                for (const minute of [0, 1, 2, 3, 4, 5]) {
                    clock.mockReturnValue(now + minute * 60_000);
                    expect(await fixture.runtime.sampleUsage(true)).toMatchObject([{
                        serviceId: fixture.service.serviceId, cpuPercent: 0,
                    }]);
                }
            } finally { clock.mockRestore(); }
            await expect.poll(async () => (await fixture.copyFacts.read())[0]?.lastChange).toMatchObject({
                from: 2, to: 1, reason: 'cpu', cpuPercent: 0,
            });
            await expect.poll(() => fixture.list()).toMatchObject({ kind: 'snapshot', services: [{
                serviceId: fixture.service.serviceId, state: 'healthy', runningCopies: 1,
            }] });
        } finally { await fixture.dispose(); }
    });

    it('refuses to recover scaled replicas when their self-restoration has changed', async () => {
        const fixture = await createRestartedEnvironmentFixture('running', 'plain', 'scaled-service', false);
        try {
            await writeFile(join(fixture.scaleSourcePath!, 'compose.yaml'), 'services: {}\n');
            await expect(fixture.runtime.ensureEnvironmentServices())
                .rejects.toMatchObject({ errorCode: 'deployment_source_unavailable' });
            expect(fixture.readHandle()).toBeNull();
            expect(await fixture.runtime.sampleUsage(true)).toEqual([]);
        } finally { await fixture.dispose(); }
    });

    it('recovers services retained from different sources in the same serving Compose project', async () => {
        const fixture = await createRestartedEnvironmentFixture('running', undefined, 'mixed-service-sources');
        try {
            expect(await fixture.list()).toMatchObject({ kind: 'snapshot', services: expect.arrayContaining([
                { serviceId: fixture.service.serviceId, state: 'healthy' },
                { serviceId: fixture.serviceFor('worker').serviceId, state: 'healthy' },
            ].map(value => expect.objectContaining(value))) });
            expect(await fixture.reads('deployments.health.read', fixture.readInput, fixture.context))
                .toMatchObject({ ok: true, health: 'healthy', deploymentId: 'cmvxhwoyw002imcvup262fnnk' });
        } finally { await fixture.dispose(); }
    });

    it('retains accounting and configuration for the no-healthcheck app after reusing its older container', async () => {
        const fixture = await createRestartedEnvironmentFixture('running', 'plain', 'reused-container', true, true);
        try {
            expect(await fixture.detail()).toMatchObject({ kind: 'service',
                service: { name: 'app', native: { phase: 'running', readiness: 'not_reported' } },
                accounting: { kind: 'sample', samples: [{ memoryBytes: 2097152 }] },
                runtimeFacts: { freshness: 'current', configuration: { name: 'app', healthcheck: 'absent', restartPolicy: 'unless-stopped' } },
            });
        } finally { await fixture.dispose(); }
    });

    it.each([{ mode: 'plain', published: true }, { mode: 'e2ee', published: true }, { mode: 'plainInterruptedBuild', published: true },
        { mode: 'plain', published: false }] as const)('finds the activated retained receipt through real $mode Home inventory (published=$published)', async ({ mode, published }) => {
        const fixture = await createRestartedEnvironmentFixture('running', mode, undefined, published);
        try {
            if (mode === 'plainInterruptedBuild') {
                await fixture.runtime.ensureEnvironmentServices();
                expect(fixture.interruptedBuildState).toBe('failed');
            }
            expect(await fixture.list()).toMatchObject({ kind: 'snapshot', services: [{ serviceId: fixture.service.serviceId,
                state: 'healthy', health: { freshness: 'current' }, deployment: { deploymentId: 'deployment-a' },
                configuration: { ports: published ? [
                    { target: 5432, published: '25432', bindAddress: '100.64.0.7', protocol: 'tcp' },
                    { target: 5432, published: '35432', bindAddress: '127.0.0.1', protocol: 'udp' },
                ] : [] } }] });
            expect(await fixture.list()).toMatchObject({ kind: 'snapshot', services: [{ serviceId: fixture.service.serviceId }] });
            expect(fixture.inventoryReads, 'one retained inventory per managed owner/target').toBe(1);
            expect((await fixture.docker.readInvocations()).filter(call => call.args.includes('up'))).toHaveLength(1);
        } finally { await fixture.dispose(); }
    });

    it.each(['healthy', 'unhealthy'] as const)('settles the interrupted Compose health wait on a restarted computer when B becomes %s', async health => {
        const fixture = await createRestartedEnvironmentFixture('running', 'plainInterruptedHealth');
        try {
            const recovery = fixture.runtime.ensureEnvironmentServices();
            void recovery.catch(() => undefined);
            // The replacement is still starting when the fresh runtime reads Docker.
            await vi.waitFor(async () => expect((await fixture.docker.readInvocations())
                .some(call => call.args.includes('dial-stdio'))).toBe(true), { timeout: 5000 });
            expect(fixture.interruptedBuildState).toBeUndefined();
            await fixture.docker.changeNativeHealth('app', health);
            await recovery;
            expect(fixture.interruptedBuildState).toBe(health === 'healthy' ? 'succeeded' : 'failed');
            expect(fixture.interruptedContent).toMatchObject({
                machineResults: [{ currentDeploymentId: 'deployment-newer-failed', health }],
                ...(health === 'unhealthy' ? { failure: { code: 'deployment_health_check_failed' } } : {}),
            });
            expect(fixture.readHandle()).toMatchObject({ deploymentId: 'deployment-newer-failed' });
            if (health === 'unhealthy') {
                const listed = await fixture.list();
                expect.soft(listed).toMatchObject({ kind: 'snapshot', services: [{
                    state: 'unhealthy', native: { phase: 'running', readiness: 'not_ready' }, runningCopies: 1,
                    health: { status: 'down', freshness: 'current' },
                }] });
                if (listed.kind === 'snapshot') expect.soft(listed.services[0]?.health?.expectedDown).toBeUndefined();
                expect(fixture.readInterruptedHistory()).toMatchObject({
                    rollbackTarget: { deploymentId: 'deployment-a' },
                    restoration: { kind: 'not_attempted' },
                    servingVersion: { deploymentId: 'deployment-newer-failed' },
                    retainedRollbackTarget: { deploymentId: 'deployment-a' },
                });
            }
            expect((await fixture.docker.readInvocations()).filter(call => call.args.includes('up'))).toHaveLength(2);
        } finally { await fixture.dispose(); }
    }, 20_000);

    it('settles the interrupted activation as failed when only the incumbent is running', async () => {
        const fixture = await createRestartedEnvironmentFixture('running', 'plainInterruptedBeforeSwitch');
        try {
            await fixture.runtime.ensureEnvironmentServices();
            expect(fixture.interruptedBuildState).toBe('failed');
            expect(fixture.interruptedContent).toMatchObject({ failure: { code: 'deployment_activation_not_observed' } });
            expect(fixture.readInterruptedActivation()).toBeNull();
            expect(fixture.readHandle()).toMatchObject({ deploymentId: 'deployment-a' });
            expect((await fixture.docker.readInvocations()).filter(call => call.args.includes('up'))).toHaveLength(1);
        } finally { await fixture.dispose(); }
    }, 20_000);

    it('settles the interrupted activation when Docker reports no surviving containers', async () => {
        const fixture = await createRestartedEnvironmentFixture('removed', 'plainInterruptedBeforeSwitch');
        try {
            await fixture.runtime.ensureEnvironmentServices();
            expect(fixture.interruptedBuildState).toBe('failed');
            expect(fixture.interruptedContent).toMatchObject({ failure: { code: 'deployment_activation_not_observed', phase: 'activate' } });
            expect(fixture.readInterruptedActivation()).toEqual({ runningDeploymentId: null });
            expect(fixture.readInterruptedHistory()).toMatchObject({
                retainedRollbackTarget: { deploymentId: 'deployment-a' },
            });
            expect(fixture.readHandle()).toBeNull();
            expect((await fixture.docker.readInvocations()).filter(call => call.args.includes('up'))).toHaveLength(1);
        } finally { await fixture.dispose(); }
    }, 20_000);

    it('does not report an empty project when the incumbent service has a different name', async () => {
        const fixture = await createRestartedEnvironmentFixture('running', 'plainInterruptedServiceRename');
        try {
            await expect(fixture.runtime.ensureEnvironmentServices()).rejects.toMatchObject({
                errorCode: 'deployment_activation_not_observed',
            });
            expect(fixture.interruptedBuildState).toBeUndefined();
            expect((await fixture.docker.readInvocations()).filter(call => call.args.includes('up'))).toHaveLength(1);
        } finally { await fixture.dispose(); }
    }, 20_000);

    it('settles the serving replacement after a late Stop and daemon restart', async () => {
        const fixture = await createRestartedEnvironmentFixture('running', 'plainInterruptedHealthAfterStop');
        try {
            await fixture.docker.changeNativeHealth('app', 'healthy');
            await fixture.runtime.ensureEnvironmentServices();
            expect(fixture.interruptedBuildState).toBe('succeeded');
            expect(fixture.interruptedContent).toMatchObject({
                machineResults: [{ currentDeploymentId: 'deployment-newer-failed', health: 'healthy' }],
            });
            expect(fixture.readHandle()).toMatchObject({ deploymentId: 'deployment-newer-failed' });
            expect((await fixture.docker.readInvocations()).filter(call => call.args.includes('up'))).toHaveLength(2);
        } finally { await fixture.dispose(); }
    }, 20_000);

    it('retries the unconfirmed receipt when Docker reconnects without another service request', async () => {
        const fixture = await createRestartedEnvironmentFixture('running', 'plainInterruptedHealth');
        try {
            await fixture.docker.setNativeInventoryUnavailable(true);
            const recovery = fixture.runtime.ensureEnvironmentServices();
            void recovery.catch(() => undefined);
            await vi.waitFor(async () => expect((await fixture.docker.readInvocations())
                .some(call => call.args.includes('dial-stdio'))).toBe(true), { timeout: 5000 });
            expect(fixture.interruptedBuildState).toBeUndefined();
            await fixture.docker.changeNativeHealth('app', 'healthy');
            await fixture.docker.setNativeInventoryUnavailable(false);
            await recovery;
            expect(fixture.interruptedBuildState).toBe('succeeded');
            expect(fixture.readHandle()).toMatchObject({ deploymentId: 'deployment-newer-failed' });
            expect(fixture.inventoryReads).toBe(1);
        } finally { await fixture.dispose(); }
    }, 20_000);

    it.each(['list', 'health', 'drift'] as const)('recovers a surviving native service when %s is the first read', async first => {
        const fixture = await createRestartedEnvironmentFixture();
        try {
            if (first === 'list') expect(await fixture.list()).toMatchObject({ kind: 'snapshot', services: [
                { serviceId: fixture.service.serviceId, state: 'healthy', native: { phase: 'running' } },
            ] });
            if (first === 'health') {
                const health = await fixture.reads('deployments.health.read', fixture.readInput, fixture.context);
                expect(health).toMatchObject({ ok: true, freshness: 'current', health: 'healthy', native: { phase: 'running' } });
            }
            if (first === 'drift') expect(await fixture.reads('deployments.drift.read', { ...fixture.readInput, expectedRevision: 1 }, fixture.context))
                .toMatchObject({ ok: true, freshness: 'current' });
            expect(await fixture.list()).toMatchObject({ kind: 'snapshot', services: [{ serviceId: fixture.service.serviceId }] });
        } finally { await fixture.dispose(); }
    });

    it('retains an honestly stopped service without starting its native container', async () => {
        const fixture = await createRestartedEnvironmentFixture('stopped');
        try {
            expect(await fixture.list()).toMatchObject({ kind: 'snapshot', services: [
                { serviceId: fixture.service.serviceId, state: 'stopped', native: { phase: 'stopped' } },
            ] });
            expect(await fixture.reads('deployments.health.read', fixture.readInput, fixture.context))
                .toMatchObject({ ok: true, freshness: 'current', health: 'unhealthy', native: { phase: 'stopped' } });
            expect((await fixture.docker.readInvocations()).filter(call => call.args.includes('up'))).toHaveLength(1);
        } finally { await fixture.dispose(); }
    });

    it('reports the removed serving service as not running after daemon restart', async () => {
        const fixture = await createRestartedEnvironmentFixture('removed', 'plain', undefined, false, true);
        try {
            const listed = await fixture.list();
            if (listed.kind !== 'snapshot') throw new Error('Expected settled service inventory');
            const removed = listed.services.find(service => service.serviceId === fixture.service.serviceId);
            expect(removed).toMatchObject({
                state: 'unhealthy', generation: null, runningCopies: 0,
                health: { status: 'down', freshness: 'current' },
                capabilities: { start: false, logs: false },
            });
            if (!removed?.health) throw new Error('Expected health for the removed service');
            expect(deploymentHealthServiceCauseV1('machine-a', { ...removed.health,
                serviceId: removed.serviceId, name: removed.name })?.state).toBe('notRunning');
            expect(await fixture.reads('deployments.health.read', fixture.readInput, fixture.context))
                .toMatchObject({ ok: false, errorCode: 'service_unavailable' });
            const invocations = await fixture.docker.readInvocations();
            expect(invocations.filter(call => call.args.includes('up'))).toHaveLength(1);
        } finally { await fixture.dispose(); }
    });

    it.each(['deployments.deploy', 'deployments.backups.restore'])('holds cold absence as unknown while %s owns the Compose project', async kind => {
        const fixture = await createRestartedEnvironmentFixture('removed', 'plain');
        try {
            await machineNativeEffectAdmission.run({ operation: { operationId: kind, kind },
                keys: [{ kind: 'composeProject', dockerEndpoint: fixture.engineId, projectName: fixture.projectName }] }, async () => {
                expect(await fixture.list()).toMatchObject({ kind: 'snapshot', services: [
                    { serviceId: fixture.service.serviceId, state: 'unknown', health: { status: 'unknown', freshness: 'unavailable' } },
                ] });
            });
            expect(await fixture.list()).toMatchObject({ kind: 'snapshot', services: [
                { serviceId: fixture.service.serviceId, health: { status: 'down', reason: 'not_running' } },
            ] });
        } finally { await fixture.dispose(); }
    });

    it('leaves the old computer empty after the Environment moved to another installation', async () => {
        const fixture = await createRestartedEnvironmentFixture('removed', 'plainMoved');
        try {
            expect(await fixture.list()).toEqual({ kind: 'snapshot', services: [] });
        } finally { await fixture.dispose(); }
    });

    it.each(['partly', 'all at once'] as const)('pushes externally removed services on a warm computer (%s)', async removal => {
        const fixture = await createRestartedEnvironmentFixture('running-pair', 'plain');
        const lifetime = new AbortController();
        const pushed: { result: ReturnType<typeof MachineServicesListResultV1Schema.parse>; when: number }[] = [];
        const expectRemoval = (result: ReturnType<typeof MachineServicesListResultV1Schema.parse>, both: boolean) => {
            if (result.kind !== 'snapshot') throw new Error('Expected machine service snapshot');
            expect(result.services).toHaveLength(2);
            for (const service of ['app', 'worker']) {
                const row = result.services.find(row => row.serviceId === fixture.serviceFor(service).serviceId);
                if (both || service === 'worker') {
                    expect(row).toMatchObject({ state: 'unhealthy', runningCopies: 0, health: { status: 'down', freshness: 'current' } });
                    if (!row?.health) throw new Error('Expected health for the removed service');
                    expect(deploymentHealthServiceCauseV1('machine-a', { ...row.health, serviceId: row.serviceId, name: row.name })?.state)
                        .toBe('notRunning');
                } else {
                    expect(row).toMatchObject({ native: { phase: 'running' }, runningCopies: 1 });
                }
            }
        };
        try {
            const initial = await fixture.list({ signal: lifetime.signal, accept() {}, retire() {}, invalidate() {},
                async emit(result) { pushed.push({ result: MachineServicesListResultV1Schema.parse(result), when: performance.now() }); } });
            expect(initial).toMatchObject({ kind: 'snapshot', services: [
                { native: { phase: 'running' } }, { native: { phase: 'running' } },
            ] });
            const start = performance.now();
            const both = removal === 'all at once';
            await fixture.removeNativeServices(...(both ? ['app', 'worker'] : ['worker']));
            await vi.waitFor(() => {
                if (!pushed.length) throw new Error('Expected a pushed service snapshot after Docker destroy');
                expectRemoval(pushed.at(-1)!.result, both);
            }, { timeout: 5000 });
            console.info(`Docker destroy to service feed (${removal}): ${Math.round(pushed.at(-1)!.when - start)} ms from removal request`);
            expectRemoval(await fixture.list(), both);
            expect((await fixture.docker.readInvocations()).filter(call => call.args.includes('up'))).toHaveLength(1);
        } finally { lifetime.abort(); await fixture.dispose(); }
    });

    it('keeps the successful completed Compose job as a retained stopped service', async () => {
        const fixture = await createRestartedEnvironmentFixture('completed-job', 'plain');
        try {
            expect(await fixture.list()).toMatchObject({ kind: 'snapshot', services: [
                { serviceId: fixture.service.serviceId, native: { phase: 'running' } },
                { serviceId: fixture.serviceFor('worker').serviceId,
                    state: 'stopped', native: { phase: 'stopped' }, health: { status: 'down', reason: 'stopped' } },
            ] });
        } finally { await fixture.dispose(); }
    });

    it('recovers the surviving service when another retained service container was removed', async () => {
        const fixture = await createRestartedEnvironmentFixture('partially-removed');
        try {
            const listed = await fixture.list();
            expect(listed).toMatchObject({ kind: 'snapshot', services: [
                { serviceId: fixture.service.serviceId, state: 'healthy', native: { phase: 'running' } },
                { serviceId: fixture.serviceFor('worker').serviceId },
            ] });
            if (listed.kind !== 'snapshot') throw new Error('Expected settled service inventory');
            expect(listed.services).toHaveLength(2);
            const missing = listed.services.find(service => service.serviceId === fixture.serviceFor('worker').serviceId);
            expect(missing).toMatchObject({ generation: null, runningCopies: 0, health: { status: 'down', freshness: 'current' } });
            if (!missing?.health) throw new Error('Expected health for the removed service');
            expect(deploymentHealthServiceCauseV1('machine-a', { ...missing.health, serviceId: missing.serviceId, name: missing.name })?.state)
                .toBe('notRunning');
            expect(await fixture.reads('deployments.health.read', fixture.readInput, fixture.context))
                .toMatchObject({ ok: true, freshness: 'current', health: 'healthy', native: { phase: 'running' } });
            expect(await fixture.reads('deployments.health.read', { ...fixture.readInput, service: fixture.serviceFor('worker') }, fixture.context))
                .toMatchObject({ ok: false, errorCode: 'service_unavailable' });
            expect((await fixture.docker.readInvocations()).filter(call => call.args.includes('up'))).toHaveLength(1);
        } finally { await fixture.dispose(); }
    });

    it.each(['plain', 'e2ee'] as const)('recovers serving B through %s Home inventory when its reused container retains source A', async mode => {
        const fixture = await createRestartedEnvironmentFixture('running', mode, 'reused-container');
        try {
            expect(await fixture.list()).toMatchObject({ kind: 'snapshot', services: [
                { serviceId: fixture.service.serviceId, state: 'healthy', native: { phase: 'running' },
                    deployment: { deploymentId: 'cmvxhwoyw002imcvup262fnnk' }, configuration: { ports: [
                        { target: 5432, published: '25432', bindAddress: '100.64.0.7', protocol: 'tcp' },
                        { target: 5432, published: '35432', bindAddress: '127.0.0.1', protocol: 'udp' },
                    ] } },
            ] });
            expect(await fixture.reads('deployments.health.read', fixture.readInput, fixture.context))
                .toMatchObject({ ok: true, deploymentId: 'cmvxhwoyw002imcvup262fnnk', freshness: 'current',
                    health: 'healthy', native: { phase: 'running' } });
            expect(await fixture.reads('deployments.drift.read', { ...fixture.readInput,
                expectedRevision: fixture.environmentRevision }, fixture.context))
                .toMatchObject({ ok: true, deploymentId: 'cmvxhwoyw002imcvup262fnnk', freshness: 'current', differingFields: [] });
            expect(fixture.openedReceiptArtifacts).toEqual(expect.arrayContaining(['artifact-serving-b', 'artifact-retained-a']));
            const ids = await promisify(execFile)(fixture.docker.executablePath, ['ps', '--all', '--format', '{{.ID}}']);
            const inspected = await promisify(execFile)(fixture.docker.executablePath,
                ['inspect', '--type', 'container', ...ids.stdout.trim().split('\n')]);
            expect(JSON.parse(inspected.stdout)).toMatchObject([{ Config: { Labels: {
                'com.docker.compose.project.working_dir': fixture.sourcePath,
            } } }]);
            expect(fixture.sourcePath).toContain(join('releases', fixture.sourceDeploymentId));
            expect((await fixture.docker.readInvocations()).filter(call => call.args.includes('up'))).toHaveLength(1);
        } finally { await fixture.dispose(); }
    });

    it('keeps the live serving observation when a later recovery reads an older receipt for the same containers', async () => {
        // COR3-171 r4: a recovery read that ran after the redeploy registered its
        // leased observation superseded it, so exec refused with "redeploy".
        const fixture = await createRestartedEnvironmentFixture('running', undefined, 'reused-container');
        try {
            expect(await fixture.list()).toMatchObject({ kind: 'snapshot', services: [
                { serviceId: fixture.service.serviceId, deployment: { deploymentId: 'cmvxhwoyw002imcvup262fnnk' } },
            ] });
            const live = fixture.readHandle();
            if (!live) throw new Error('Expected the live serving observation');
            expect(await fixture.recoverRetainedSourceReceipt()).toEqual([]);
            expect(fixture.readHandle()).toBe(live);
            expect(live.retirementSignal.aborted).toBe(false);
            expect(await fixture.list()).toMatchObject({ kind: 'snapshot', services: [
                { serviceId: fixture.service.serviceId, generation: live.instanceId,
                    deployment: { deploymentId: 'cmvxhwoyw002imcvup262fnnk' } },
            ] });
        } finally { await fixture.dispose(); }
    });

    it('rejects matching native labels when retained source belongs to a foreign Environment', async () => {
        const fixture = await createRestartedEnvironmentFixture('running', undefined, 'foreign-environment');
        try {
            const listed = await fixture.list();
            if (listed.kind === 'snapshot') expect(listed.services).toEqual([]);
            else expect(listed.kind).toBe('unavailable');
            expect(await fixture.reads('deployments.health.read', fixture.readInput, fixture.context))
                .toMatchObject({ ok: false, errorCode: 'target_mismatch' });
            expect((await fixture.docker.readInvocations()).filter(call => call.args.includes('up'))).toHaveLength(1);
        } finally { await fixture.dispose(); }
    });

    it('recovers services for domainDiscover on a joined member serving a pre-join uniform release and refuses unlinked or foreign machines', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-joined-member-recovery-'));
        const home = createHash('sha256').update(root).digest('hex').slice(0, 12);
        const docker = await createOwnServerDockerBoundary(join(root, 'tools'), { engineId: `joined-${home}`, accounting: { memoryBytes: 2097152 } });
        const images = [await docker.registerImage('app', 'retained')];
        vi.stubEnv('PATH', `${join(root, 'tools')}${delimiter}${process.env.PATH ?? ''}`);
        const serverUrl = `https://joined-${home}.test`;
        const profile = await addServerProfile({ name: `joined-${home}`, serverUrl, webappUrl: serverUrl });
        await adoptServerProfileHomeConnectionDescriptor({ expectedProfileId: profile.id, observation: 'exact', descriptor: {
            v: 1, homeServerIdentityId: `srv_joined_${home}`, canonicalServerUrl: serverUrl, revision: 1,
            endpoints: [{ kind: 'https', url: serverUrl }],
        } });
        const installationB = { machineId: 'machine-b', installationId: 'installation-b' };
        const installationA = { machineId: 'machine-a', installationId: 'installation-a' };
        vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({ version: 1,
            installationId: installationB.installationId, createdAt: 1,
            publicKey: Buffer.alloc(32).toString('base64url'), privateKey: Buffer.alloc(64).toString('base64url') });
        const target = { serverId: profile.id, machineId: installationB.machineId };
        const identity = await resolveOwnServerDeploymentIdentityForHost({ happierHomeDir: configuration.happyHomeDir,
            serverId: target.serverId, environmentId: `environment-joined-${home}` });
        const document = JSON.stringify({ services: { app: { image: images[0]!.registryReference, pull_policy: 'never', restart: 'unless-stopped' } } });
        const definition = { kind: 'stored' as const, contentRevision: 1, document,
            composeDigest: `sha256:${createHash('sha256').update(document).digest('hex')}`, profiles: [], services: ['app'] };
        const dep1Id = 'dep-pre-join-v1';
        const depJoinId = 'dep-join-member-b';
        const admissionB = { ...identity, ...target, deploymentId: dep1Id, installationId: installationB.installationId,
            restorationForDeploymentId: depJoinId, artifactDirectory: join(root, 'artifacts'), definition, async assertCurrent() {} };
        const sourceB = await createDeploymentSourceMaterializationPort({ registry: createScmBackendRegistry([]),
            async admit() { return admissionB; } }).materialize({ environmentId: identity.environmentId, deploymentId: dep1Id });
        const retainedB = await captureOwnServerDeploymentSource({ source: sourceB, admission: admissionB });
        await sourceB.commit();
        await promisify(execFile)(docker.executablePath, ['compose', '--project-name', identity.projectName,
            '--project-directory', sourceB.rootPath, '--file', join(sourceB.rootPath, 'compose.yaml'), 'up', '--detach', '--no-build', '--pull', 'never']);

        const link1 = createDeploymentTargetLinkHeaderV1({ id: 'link-1', environmentId: identity.environmentId,
            activeDeploymentId: dep1Id, machines: [installationA.machineId],
            members: [{ ...installationA, state: 'active' }] });
        const link2 = createDeploymentTargetLinkHeaderV1({ id: 'link-2', environmentId: identity.environmentId,
            revision: 2, predecessorTargetLinkId: link1.id, activeDeploymentId: dep1Id,
            machines: [installationA.machineId, installationB.machineId],
            members: [{ ...installationA, state: 'active' }, { ...installationB, state: 'active' }] });
        const environment = createDeploymentEnvironmentHeaderV1({ id: identity.environmentId, serverId: target.serverId,
            owner: { kind: 'account', accountId: 'bob' }, revision: 2, runtimeTargetLinkId: link2.id });
        const dep1Basis = {
            v: 1 as const, environmentId: identity.environmentId, environmentRevision: 1, targetLinkId: link1.id,
            targetLinkRevision: 1, sourceIntent: definition, manifestFingerprint: sourceB.manifestFingerprint,
            configInputDigests: [{ path: 'compose.yaml', digest: definition.composeDigest }], physicalProjectName: identity.projectName,
            toolVersion: '2.39.4', services: ['app'], profiles: [], bindings: [], images,
            ownServer: { rollout: 'recreate' as const, autoRestorePreviousRelease: false, serviceExports: [] },
            members: [installationA],
            runtimeProjections: [{ ...installationA, manifestFingerprint: sourceB.manifestFingerprint,
                configInputDigests: [{ path: 'compose.yaml', digest: definition.composeDigest }], physicalProjectName: identity.projectName,
                toolVersion: '2.39.4', services: ['app'], profiles: [], platform: 'linux/amd64' }],
        };
        const dep1 = createDeploymentReceiptDetailV1({
            deployment: { ...createDeploymentReceiptHeaderV1({ id: dep1Id, environmentId: identity.environmentId, targetLinkId: link1.id,
                requestedAtMs: 1000, startedAtMs: 1001, settledAtMs: 1002 }), contentArtifactId: 'artifact-dep1' },
            content: { sourceIntent: definition, machines: [installationA.machineId], buildMachineId: installationA.machineId, onFailure: 'rollbackAll',
                images, machineResults: [{ ...installationA, actionOperationId: 'op-1', steps: [], currentDeploymentId: dep1Id, activation: 'succeeded', health: 'healthy' }],
                steps: [], ownServer: { sources: [], approvedInputBasis: dep1Basis } },
        });
        const depJoin = createDeploymentReceiptDetailV1({
            deployment: { ...createDeploymentReceiptHeaderV1({ id: depJoinId, environmentId: identity.environmentId, targetLinkId: link2.id,
                requestedAtMs: 2000, startedAtMs: 2001, settledAtMs: 2002 }), contentArtifactId: 'artifact-dep-join' },
            content: { sourceIntent: definition, machines: [installationA.machineId, installationB.machineId], buildMachineId: installationA.machineId, onFailure: 'rollbackAll',
                images, machineResults: [
                    { ...installationA, actionOperationId: 'op-join', steps: [], currentDeploymentId: dep1Id, activation: 'succeeded', health: 'healthy' },
                    { ...installationB, actionOperationId: 'op-join', steps: [], currentDeploymentId: dep1Id, activation: 'pending', restoration: 'succeeded', health: 'healthy' },
                ],
                steps: [], ownServer: { sources: [retainedB], approvedInputBasis: { ...dep1Basis, targetLinkId: link2.id, targetLinkRevision: 2,
                    members: [installationA, installationB], runtimeProjections: [
                        dep1Basis.runtimeProjections[0]!,
                        { ...dep1Basis.runtimeProjections[0]!, ...installationB },
                    ] } } },
        });
        const receipts = [depJoin, dep1];
        const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner', jti: home })).toString('base64url')}.signature`;
        const credentials: StoredCredentials = { token, encryption: null };
        const encode = (value: unknown) => encodePlainArtifactStoredContent(value);
        let requester: Awaited<ReturnType<typeof createDeploymentChildRequesterHarness>> | undefined;
        vi.spyOn(axios, 'request').mockImplementation(async request => {
            const path = new URL(request.url!).pathname;
            if (path === '/v1/deployments/environments') return { status: 200, data: { ok: true, items: [environment], runtimeTargetLinks: [link2], nextCursor: null, coverage: 'complete' } };
            if (path === `/v1/deployments/environments/${environment.id}`) return { status: 200, data: { ok: true, environment, targetLinks: [link1, link2] } };
            if (path === `/v1/deployments/environments/${environment.id}/deployments`) return { status: 200, data: { ok: true, items: receipts.map(value => value.deployment), nextCursor: null } };
            const selected = receipts.find(value => path === `/v1/deployments/receipts/${value.deployment.id}`);
            if (selected) return { status: 200, data: { ok: true, deployment: selected.deployment } };
            throw new Error(`Unexpected Home deployment read: ${path}`);
        });
        const receiptRow = (selected: typeof dep1) => ({ id: selected.deployment.contentArtifactId, ownerAccountId: 'owner',
            access: 'owner', publicAudience: 'none', encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            header: encode({ kind: DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, title: 'Retained' }),
            body: encode({ body: JSON.stringify(selected.content) }), headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 });
        vi.spyOn(axios, 'get').mockImplementation(async url => {
            const path = new URL(url).pathname;
            if (path === '/v1/account/profile') return { status: 200, data: { id: 'bob' } };
            if (path === '/v2/account/settings') return { status: 200, data: { content: requester?.settingsContent ?? { t: 'plain', v: {} }, version: 1 } };
            if (path === '/v1/account/encryption/currentness') return { status: 200, data: requester?.currentness ?? createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
            if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
            if (path === `/v1/machines/${target.machineId}`) throw new axios.AxiosError('No private networks', 'ERR_BAD_REQUEST',
                undefined, undefined, { status: 404, statusText: 'Not Found', data: { error: 'not_found' }, headers: {}, config: { headers: new axios.AxiosHeaders() } });
            const selected = receipts.find(value => path === `/v1/artifacts/${value.deployment.contentArtifactId}`);
            if (selected) return { status: 200, data: receiptRow(selected) };
            const id = decodeURIComponent(path.split('/').at(-1)!);
            const document = id === 'domain-content' ? { kind: 'deployment-domain.v1', value: { hostname: 'joined.example.test', target: { service: 'app', containerPort: 9090 } } }
                : id === environment.contentArtifactId ? { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, value: createDeploymentEnvironmentDetailV1({ environment }).content }
                    : id === link2.contentArtifactId ? { kind: DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, value: {} } : null;
            if (document) return { status: 200, data: { id, ownerAccountId: 'bob', access: 'owner', publicAudience: 'none',
                encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                header: encode({ kind: document.kind, title: 'Joined' }), body: encode({ body: JSON.stringify(document.value) }),
                headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } };
            return { status: 404, data: { error: 'not_found' } };
        });
        vi.spyOn(axios, 'post').mockImplementation(async (url, input) => {
            if (new URL(url).pathname === '/v1/artifacts/read') {
                return artifactReadResponse(input, id => {
                    const selected = receipts.find(value => id === value.deployment.contentArtifactId);
                    return selected ? receiptRow(selected) : null;
                });
            }
            throw new Error(`Unexpected POST: ${url}`);
        });

        const fixture = await createAdmittedPluginRuntimeFixture({ happyHomeDir: configuration.happyHomeDir,
            controller: pluginReloadController, runtimeOptions: { pluginIds: [] } });
        const runtime = createMachineServicesRuntime({ target,
            readMetadata: () => ({ status: 'ready', metadataVersion: 1, metadata: { serviceWatchesV1: { v: 1, watches: [] } } }),
            captureMetadataPort() { throw new Error('Read-only recovery must not write Machine metadata'); },
            restoreEnvironmentServices: (owner, signal, observations, environmentId) => restoreOwnServerServicesForHost({
                ...observations, ...target, environmentId, installationId: installationB.installationId, owner, signal,
                isCurrent: () => !signal.aborted, async resolveRuntime() { return { ...target, accountId: 'owner', credentials,
                    serverHttpBaseUrl: serverUrl, isCurrent: async () => !signal.aborted }; } }),
        });
        try {
            // Negative controls: unlinked/foreign machine, missing targetLink, and unrelated targetLink lineage must all still fail closed.
            const readReceipt = async (deploymentId: string) => {
                const found = receipts.find(value => value.deployment.id === deploymentId);
                if (!found) throw new Error(`Unexpected receipt ${deploymentId}`);
                return found;
            };
            const unrelatedLink = createDeploymentTargetLinkHeaderV1({ id: 'link-unrelated', environmentId: identity.environmentId,
                machines: [installationB.machineId], members: [{ ...installationB, state: 'active' }] });
            for (const badInput of [
                { machineId: 'machine-foreign', installationId: 'installation-foreign', targetLink: link2, targetLinks: [link1, link2] },
                { ...installationB },
                { ...installationB, targetLink: unrelatedLink, targetLinks: [unrelatedLink] },
            ]) {
                await expect(restoreOwnServerDeploymentServices({ serverId: target.serverId, ...badInput, receipt: dep1,
                    owner: fixture.registry.projectManagedServices, signal: new AbortController().signal,
                    isCurrent: () => true, readReceipt })).rejects.toMatchObject({ errorCode: 'deployment_source_unavailable' });
            }

            // Positive path: domainDiscover on joined member b recovers dep1 via link2 lineage and proceeds past Docker discovery.
            const job = DeploymentChildRpcV1Schema.parse({ v: 1, kind: 'domainDiscover', actionId: 'deployments.domains.add',
                machineId: installationB.machineId, installationId: installationB.installationId,
                input: { serverId: target.serverId, environmentId: environment.id,
                    targetLinkId: link2.id, expectedRevision: environment.revision, expectedTargetLinkRevision: link2.revision,
                    domainId: 'joined-domain', requestKey: 'discover-joined-domain', contentArtifactId: 'domain-content',
                    contentHeaderVersion: 1, contentBodyVersion: 1 } });
            if (job.kind !== 'domainDiscover') throw new Error('Expected Domain discovery');
            const channel = await createRequesterCurrentnessSocketHarness();
            let prepared: Awaited<ReturnType<Awaited<ReturnType<typeof createDeploymentChildRequesterHarness>>['prepare']>> | undefined;
            try {
                requester = await createDeploymentChildRequesterHarness({ encryptionMode: 'plain', job, profileId: target.serverId,
                    serverHttpBaseUrl: serverUrl, receivingIdentity: { ...target, installationId: installationB.installationId,
                        homeIdentityId: identity.homeServerIdentityId } });
                prepared = await requester.prepare();
                const handlers = new Map<string, RpcHandler>();
                registerDaemonDeploymentChildRpcHandler({ registerHandler(method, handler) { handlers.set(method, handler); } }, {
                    machineId: target.machineId,
                    ensureServiceObservations: runtime.ensureEnvironmentServices,
                    resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }),
                    resolveRequesterRuntime: ingress => resolveAdmittedRequesterAccountReadRuntime({ ingress, ...target,
                        installationId: installationB.installationId, isInstalledCurrent: () => true }),
                    resolveInstalledRuntime: async () => ({ ...target, accountId: 'owner', credentials,
                        serverHttpBaseUrl: serverUrl, isCurrent: async () => true }),
                    acquirePluginRuntimeRegistryLease: async () => fixture.lease,
                });
                const result = await handlers.get(RPC_METHODS.DAEMON_DEPLOYMENT_CHILD)!(job, {
                    signal: new AbortController().signal, callerInputAuthorization: prepared.authorization,
                    originalActionEnvelope: requester.envelope, workspaceSyncSourceExecution: requester.packet,
                    machineAdmission: { actorAccountId: 'bob', custodianAccountId: 'owner', machineId: target.machineId,
                        installationId: installationB.installationId, role: 'manage', encryptionMode: 'plain' },
                    verifyMachineAdmissionCurrent: async () => true,
                });
                expect(result).toMatchObject({ ok: false, errorCode: 'admin_access_unavailable' });
                const service = { kind: 'deployment' as const, machineId: installationB.machineId, environmentId: environment.id,
                    environmentInstanceId: identity.environmentInstanceId, serviceId: `${identity.environmentInstanceId}/app`, composeService: 'app' };
                expect(fixture.registry.projectManagedServices.resolveEnvironmentService(identity.homeServerIdentityId, service))
                    .toMatchObject({ deploymentId: dep1Id });
            } finally { await prepared?.dispose(); await channel.close(); }
        } finally {
            await runtime.dispose();
            await fixture.dispose();
            await rm(root, { recursive: true, force: true });
        }
    });
});
