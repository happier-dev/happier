import { installationXWingPublicKeyFixture, machineMetadataKeysFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import * as privacyKit from 'privacy-kit';
import nacl from 'tweetnacl';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent,
    sealEncryptedDataKeyEnvelopeV1, sealSessionDataKeyBundleV0 } from '@happier-dev/protocol';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { HEALTH_CHECK_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest/v2';
import { sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { createDeploymentEnvironmentV1 } from '@happier-dev/deployments/testing/v1';
import { readIndexedBundledDeclarationManifest } from '../../../../cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { createDeploymentEnvironmentInTx } from '@/app/deployments/deploymentEnvironmentService';
import { readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { createReleaseLessDeclarationV1 } from '@/app/plugins/availability/currentDeclaration';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import type { RotatedE2eeAccountFixture } from '@/testkit/rotatedAccount';
import { teamResourceGrantFixture } from '@/testkit/resourceGrant.testkit';

export const publishedMachine = { metadata: encodePlainMachineStoredContent({ host: 'Controller', platform: 'linux',
    happyCliVersion: 'test', homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
    dataEncryptionKey: privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER) };
const environmentContent = createDeploymentEnvironmentV1().content;
if (environmentContent.t !== 'plain') throw new Error('Expected plain Environment fixture');
const authoredEnvironmentBody = JSON.stringify(environmentContent.v);
export const environmentArtifactBody = privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: authoredEnvironmentBody }));

type EncryptedEnvironmentFixture = Readonly<{
    owner: RotatedE2eeAccountFixture;
    watcherInstallationPublicKey?: Uint8Array;
    teammate?: RotatedE2eeAccountFixture;
}>;

async function requireCurrentArtifactRecipient(accountId: string) {
    const current = (await inTx(tx => readCurrentAccountResourceRecipientsInTx(tx, [accountId]))).get(accountId);
    if (!current) throw new Error('Expected an enrolled Environment Artifact recipient');
    return current.recipient;
}

export async function seedSavedChecksEnvironment(serverId: string, teamId?: string, deployerAccountId?: string, withoutController = false,
    encryption?: EncryptedEnvironmentFixture, teamOwned = false) {
    const owner = encryption ? { id: encryption.owner.accountId }
        : await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
    if (teamId) await db.teamMembership.create({ data: { teamId, accountId: owner.id, role: 'owner' } });
    const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
        serverId, requestKey: crypto.randomUUID(), name: 'Check vantage',
        ...(teamId && teamOwned ? { owner: { kind: 'team', teamId } } : {
            audience: teamId ? [{ principal: { kind: 'team', teamId }, level: 'view' }] : [],
        }),
    }));
    if (!source.ok) throw new Error(source.error);
    async function addMachine(watcher = false) {
        const data = { id: crypto.randomUUID(), accountId: owner.id, installationId: crypto.randomUUID(), pluginMaterializationRevision: 1n };
        if (!encryption) return db.machine.create({ data: { ...data, ...publishedMachine } });
        const dataKey = nacl.randomBytes(32);
        const installationMlDsa65PublicKey = watcher ? encryption.watcherInstallationPublicKey : undefined;
        const metadata = privacyKit.encodeBase64(await sealSessionDataKeyBundleV0({ host: 'Controller', platform: 'linux',
            happyCliVersion: 'test', homeDir: '/home/test', happyHomeDir: '/home/test/.happier',
            ...(installationMlDsa65PublicKey ? machineMetadataKeysFixture(installationMlDsa65PublicKey) : {}),
        }, dataKey));
        return db.machine.create({ data: { ...data, metadata,
            ...(installationMlDsa65PublicKey ? { installationMlDsa65PublicKey: new Uint8Array(installationMlDsa65PublicKey), installationXWingPublicKey: installationXWingPublicKeyFixture(installationMlDsa65PublicKey) } : {}),
            dataEncryptionKey: sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'self', dataKey,
                contentRoot: encryption.owner.rotatedRoot, randomBytes: nacl.randomBytes }),
        } });
    }
    const [controller, alternate, replacement] = await Promise.all([addMachine(true), addMachine(), addMachine()]);
    const artifactHeader = { kind: 'deployment-environment.v1', title: 'Check vantage' };
    const encryptedArtifactKey = encryption ? nacl.randomBytes(32) : null;
    const authorEnvelope = encryptedArtifactKey ? await sealAccountRecipientDataKey({
        recipient: { kind: 'other', recipient: await requireCurrentArtifactRecipient(owner.id) },
        purpose: 'artifact', dataKey: encryptedArtifactKey, randomBytes: nacl.randomBytes,
    }) : null;
    const artifact = await createArtifact({ actorUserId: owner.id, artifactId: crypto.randomUUID(),
        ...(authorEnvelope && encryptedArtifactKey ? { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1,
            header: new Uint8Array(await sealSessionDataKeyBundleV0(artifactHeader, encryptedArtifactKey)),
            body: new Uint8Array(await sealSessionDataKeyBundleV0({ body: authoredEnvironmentBody }, encryptedArtifactKey)),
            expectedOwnerContentPublicKeyFingerprint: authorEnvelope.recipientContentPublicKeyFingerprint,
            dataEncryptionKey: privacyKit.decodeBase64(authorEnvelope.encryptedDataKey),
        } : { header: privacyKit.decodeBase64(encodePlainArtifactStoredContent(artifactHeader)),
            body: environmentArtifactBody, dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) }),
    });
    if (!artifact.ok) throw new Error(artifact.error);
    if (teamId && teamOwned) {
        await db.artifactGrant.create({ data: { principalKind: 'team', artifactId: artifact.artifact.id,
            teamId, accessLevel: 'admin', createdByAccountId: owner.id } });
        await db.machineGrant.create({ data: { principalKind: 'team', machineId: controller.id,
            teamId, accessLevel: 'view', createdByAccountId: owner.id } });
    }
    // Provision only the initial Environment's legitimate reader envelope. The saved watcher pin
    // must come from the author through the ordinary update Action during the test.
    if (encryption?.teammate && teamId && encryptedArtifactKey) {
        const artifactId = artifact.artifact.id;
        const { accountId } = encryption.teammate;
        const recipient = await requireCurrentArtifactRecipient(accountId);
        const envelope = await sealAccountRecipientDataKey({ recipient: { kind: 'other', recipient }, purpose: 'artifact',
            dataKey: encryptedArtifactKey, randomBytes: nacl.randomBytes });
        await db.artifactGrant.create({ data: { artifactId, ...teamResourceGrantFixture({ teamId, accessLevel: 'admin', createdByAccountId: owner.id }) } });
        await db.artifactKeyEnvelope.create({ data: { artifactId, recipientAccountId: accountId,
            encryptedDataKey: privacyKit.decodeBase64(envelope.encryptedDataKey),
            recipientContentPublicKeyFingerprint: envelope.recipientContentPublicKeyFingerprint,
        } });
    }
    const environment = await inTx(tx => createDeploymentEnvironmentInTx(tx, owner.id, {
        serverId, projectSourceId: source.source.id, requestKey: crypto.randomUUID(), protection: 'nonProduction',
        purpose: 'standard', controllerMachineId: controller.id,
        ...(deployerAccountId ? { deployerMode: 'chosen', deployerPrincipals: [{ kind: 'account', accountId: deployerAccountId }] }
            : { deployerMode: 'managers' }),
        contentArtifactId: artifact.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1,
    }));
    if (!environment.ok) throw new Error(environment.error);
    // Only an Environment the Home deploys itself has no controller; its own admission is proven elsewhere.
    if (withoutController) await db.deploymentEnvironment.update({ where: { id: environment.environmentId }, data: { controllerMachineId: null } });

    const eventRef = HEALTH_CHECK_EVENT_REFS_V1.status;
    const manifest = PluginManifestV2Schema.parse(readIndexedBundledDeclarationManifest(new URL('../../../../cli/assets/bundled-plugin-manifests/machine-services.json', import.meta.url)));
    const declaration = createReleaseLessDeclarationV1(manifest);
    await db.accountPluginIntent.create({ data: { accountId: owner.id, pluginId: manifest.id, enabled: true,
        writableCollections: [], releaseLessDeclaration: declaration } });
    const materializationId = 'daemon-selected:happier.machine.services';
    for (const machine of [controller, alternate, replacement]) {
        await db.pluginMachineMaterialization.create({ data: { accountId: owner.id, serverIdentityId: serverId,
            machineId: machine.id, materializationId, pluginId: manifest.id, version: manifest.version,
            sourceClass: 'bundledFirstParty', portableRelease: false, archiveDigestSha256: declaration.manifestDigestSha256,
            uiArtifacts: [], enabled: true, trustState: 'trusted', observedAt: new Date() } });
    }
    const reference = { serverId, projectSourceId: source.source.id, environmentId: environment.environmentId };
    const create = (machineId: string, checkId: string, linked: boolean) => ({
        automationId: crypto.randomUUID(), name: checkId, enabled: true, assignments: [],
        observationOnly: { kind: 'observationOnly', templateVersion: 1, ...(linked ? { deploymentEnvironment: reference } : {}) },
        triggers: [{ triggerId: crypto.randomUUID(), trigger: {
            kind: 'pluginEvent', enabled: true, eventRef, sourceContractVersion: 1, sourceInstanceId: 'health:saved-environment',
            displayLabel: checkId, filter: null, maximumObservationAgeMs: null,
            sourceConfig: { v: 1, subject: { kind: 'environment', environmentId: environment.environmentId },
                checks: [{ checkId, kind: { pluginId: eventRef.pluginId, localId: 'http' }, binding: { kind: 'healthCheck' },
                    config: { endpoint: 'https://production.example.test/health', expectStatus: 200 },
                    periodMs: 60_000, consecutiveFailuresBeforeAlerting: 1 }] },
            observationTransport: { kind: 'checkpointedPull',
                watcherMaterializationRef: { machineId, pluginId: eventRef.pluginId, materializationId } },
        } }],
    });
    return { owner, controller, alternate, replacement, environment, reference, create };
}
