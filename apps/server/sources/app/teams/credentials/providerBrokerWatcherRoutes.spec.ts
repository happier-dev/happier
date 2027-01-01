import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { expect, it } from 'vitest';
import type { z } from 'zod/mini';

import { AutomationSourceSelectorIdV1Schema, AutomationTriggerIdSchema, sealAutomationTriggerDefinitionStoredEnvelopeV1,
    ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER,
    encodePlainMachineStoredContent } from '@happier-dev/protocol';
import { projectDeploymentPreparationAdmissionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { GITHUB_MANAGED_PREVIEW_EVENT_LOCAL_ID_V1 } from '@happier-dev/protocol/automations/automationEventSetupResultV1';
import { DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import {
    GITHUB_BROKER_WATCHER_V1,
    PROVIDER_BROKER_OPEN_HTTP_PATH_V1,
    ProviderBrokerWatcherOpenRequestV1Schema,
    ProviderBrokerWatcherOpenResponseV1Schema,
    type ProviderBrokerWatcherRefreshRequestV1Schema,
} from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1 } from '@happier-dev/protocol/plugins/installations/manifests';
import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest/v2';

import { createServiceAccountTokenIdentityFields } from '@/app/api/routes/connect/qualifiedConnectedAccounts/identity';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { disableAutomationInTx } from '@/app/automations/automationCrudService';
import { removeMachineAccessGrantInTx, resolveMachineAdmission } from '@/app/machines/machineAccess';
import { resolvePeerMediationGrantSigningConfig } from '@/app/machines/peer/mediation/mintDirectRouteGrantV1';
import { signProviderBrokerRouteGrantV1, verifyProviderBrokerRouteGrantSignatureV1 } from '@/app/machines/peer/mediation/signProviderBrokerRouteGrantV1';
import { createReleaseLessDeclarationV1 } from '@/app/plugins/availability/currentDeclaration';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createEnvPatcher, peerMediationGrantSigningEnv } from '@/testkit/env';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { createSignedPluginInstallationPublisherHeader, createTrustedMachineInstallation } from '@/testkit/pluginInstallationPublisherTestkit';

import { PROVIDER_BROKER_ROUTE_GRANT_TTL_MS } from './providerBrokerAdmission';
import { registerTeamCredentialProviderBrokerRoutes } from './providerBrokerRoutes';

it('renews ordinary watchers and opens finite preview reads under the original requester’s current Source and Team entitlement', async () => {
    const harness = await createLightSqliteHarness({ tempDirPrefix: 'watcher-broker-open-', initAuth: true, initEncrypt: true });
    const app = createAuthenticatedTestApp();
    const signingVars = { ...peerMediationGrantSigningEnv(), HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: '1' };
    const env = createEnvPatcher(Object.keys(signingVars));
    env.setMany(signingVars);
    try {
        const requester = await db.account.create({ data: { encryptionMode: 'plain' } });
        const custodian = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Watcher Team' } });
        const requesterMembership = await db.teamMembership.create({ data: { teamId: team.id, accountId: requester.id, role: 'member' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: custodian.id, role: 'owner' } });
        const initiatorMachineId = 'github-watcher';
        const installationId = 'watcher-installation';
        const materializationId = 'watcher-materialization';
        const initiatorEndpointId = 'a'.repeat(64);
        const brokerEndpointId = 'b'.repeat(64);
        const keyPair = installationKeyPairFixture();
        await createTrustedMachineInstallation({ accountId: requester.id, machineId: initiatorMachineId, installationId, keyPair });
        await db.machine.update({ where: { id: initiatorMachineId }, data: {
            pluginMaterializationRevision: 1n,
            operationProtocolCapabilities: { irohMachineEndpoint: { protocolVersions: [1], endpointId: initiatorEndpointId } },
            operationProtocolCapabilitiesRevision: 1,
        } });
        const broker = await db.machine.create({ data: {
            id: 'github-custodian-broker', accountId: custodian.id, metadata: '{}', kind: 'persistent',
            operationProtocolCapabilities: {
                providerBrokerIngress: { protocolVersions: [1] },
                irohMachineEndpoint: { protocolVersions: [1], endpointId: brokerEndpointId },
            },
            operationProtocolCapabilitiesRevision: 1,
        } });
        const { PLUGIN_MANIFEST } = await import('../../../../../../packages/plugins/scm-github/src/manifest');
        const manifest = PluginManifestV2Schema.parse(PLUGIN_MANIFEST);
        const declaration = createReleaseLessDeclarationV1(manifest);
        await db.accountPluginIntent.create({ data: { accountId: requester.id, pluginId: manifest.id,
            enabled: true, desiredVersion: null, writableCollections: [], releaseLessDeclaration: declaration } });
        await db.pluginMachineMaterialization.create({ data: {
            accountId: requester.id, serverIdentityId: await getOrCreateServerIdentityId(process.env),
            machineId: initiatorMachineId, materializationId, pluginId: manifest.id, version: manifest.version,
            sourceClass: 'bundledFirstParty', portableRelease: false, uiArtifacts: [], enabled: true,
            trustState: 'trusted', observedAt: new Date(),
        } });
        const ref = { service: GITHUB_BROKER_WATCHER_V1.service, accountId: 'custodian-github-account' };
        const credential = await db.serviceAccountToken.create({ data: {
            accountId: custodian.id, ...createServiceAccountTokenIdentityFields({ ref, authenticationModeId: 'device' }),
            token: Buffer.from('fixture'), metadata: { v: 4, storage: 'stored_envelope_v1', credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa', values: {} },
        } });
        const source = { v: 1, kind: 'connected_account', target: { kind: 'account', account: ref }, credentialIncarnation: credential.id };
        const resource = await db.teamCredentialResource.create({ data: {
            teamId: team.id, custodianAccountId: custodian.id, displayName: 'Repository credential',
            enabled: true, revision: 1, disclosureCeiling: 'brokered_only', sessionUsePolicy: 'personal_allowed',
            sourceBindingJson: JSON.stringify(source), brokerMachineId: broker.id,
            memberGrants: { create: { teamMembershipId: requesterMembership.id, deliveryMode: 'brokered' } },
        } });
        const automation = await db.automation.create({ data: {
            accountId: requester.id, name: 'Repository Automation', templateCiphertext: '{}',
        } });
        const triggerId = AutomationTriggerIdSchema.parse(crypto.randomUUID());
        const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse(crypto.randomUUID());
        const eventLocalId = manifest.contributes.events[0]!.id;
        const trigger = await db.automationTrigger.create({ data: {
            id: triggerId, automationId: automation.id, kind: 'pluginEvent', eventPluginId: manifest.id, eventLocalId,
            sourceSelectorId, sourceContractVersion: 1, observationTransport: 'checkpointedPull',
            watcherMachineId: initiatorMachineId, watcherMachineInstallationId: installationId, watcherPluginId: manifest.id,
            watcherMaterializationId: materializationId,
            definitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
                mode: 'plain',
                binding: { v: 1, automationId: automation.id, triggerId, triggerRevision: 0, triggerKind: 'pluginEvent',
                    eventRef: { pluginId: manifest.id, localId: eventLocalId }, sourceSelectorId },
                definition: { v: 1, sourceInstanceId: 'fixture-source', sourceConfig: {}, displayLabel: 'Fixture source',
                    filter: null, maximumObservationAgeMs: null },
            })),
        } });
        const activation = {
            automationId: automation.id, triggerId: trigger.id, triggerRevision: trigger.revision, sourceSelectorId,
        };
        let advertisePresence = true;
        // Runs once inside the live presence read, after admission and before placement.
        let duringPresenceRead: (() => Promise<unknown>) | null = null;
        app.decorate('machineDaemonPresence', { in: () => ({ fetchSockets: async () => {
            const concurrent = duringPresenceRead;
            duringPresenceRead = null;
            await concurrent?.();
            return advertisePresence ? [
            { data: { clientType: 'machine-scoped', userId: requester.id, machineId: initiatorMachineId } },
            { data: { clientType: 'machine-scoped', userId: custodian.id, machineId: broker.id } },
        ] : [];
        } }) });
        registerTeamCredentialProviderBrokerRoutes(app);

        const body = ProviderBrokerWatcherOpenRequestV1Schema.parse({
            v: 1,
            scope: 'automation_event_watcher',
            resourceId: resource.id,
            initiatorMachineId,
            caller: {
                pluginId: manifest.id,
                contributionLocalId: GITHUB_BROKER_WATCHER_V1.backgroundServiceId,
                occurrenceId: 'live-watcher-occurrence',
                materialization: { pluginId: manifest.id, machineId: initiatorMachineId, materializationId },
                sourceCustody: { kind: 'bundled_first_party', packagedRuntime: { kind: 'cli_version_root', versionRootId: 'watcher-generation' } },
            },
        });
        const proof = (payload: unknown) => createSignedPluginInstallationPublisherHeader({
            keyPair, machineId: initiatorMachineId, installationId, path: PROVIDER_BROKER_OPEN_HTTP_PATH_V1,
            body: payload, nonce: crypto.randomUUID(),
        });
        type WatcherRequest = z.input<typeof ProviderBrokerWatcherOpenRequestV1Schema>
            | z.input<typeof ProviderBrokerWatcherRefreshRequestV1Schema>;
        const open = (payload: WatcherRequest, header = proof(payload)) => app.inject({
            method: 'POST', url: PROVIDER_BROKER_OPEN_HTTP_PATH_V1,
            headers: { 'x-test-user-id': requester.id, [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: header },
            payload,
        });
        const unboundPreview = await open({ ...body, activation, preview: {
            environmentId: 'absent-preview-template', pullRequestId: '1278945', pullRequestPath: '/repos/acme/widget/pulls/12',
        } });
        expect({ status: unboundPreview.statusCode, body: unboundPreview.json() })
            .toEqual({ status: 200, body: { ok: false, reasonCode: 'resource_forbidden' } });
        const response = await open({ ...body, activation });
        expect({ status: response.statusCode, body: response.json() }).toMatchObject({ status: 200, body: { ok: true } });
        const result = ProviderBrokerWatcherOpenResponseV1Schema.parse(response.json());
        if (!result.ok) throw new Error(result.reasonCode);
        expect(result.authority.payload).toMatchObject({
            scope: 'automation_event_watcher', teamId: team.id, resourceId: resource.id, resourceRevision: resource.revision,
            source,
            consumer: { occurrenceId: body.caller.occurrenceId, purpose: {
                consumer: { pluginId: manifest.id, localId: GITHUB_BROKER_WATCHER_V1.attemptActionId },
                purpose: GITHUB_BROKER_WATCHER_V1.purposeId,
            } },
            initiator: { accountId: requester.id, machineId: initiatorMachineId, endpointId: initiatorEndpointId },
            target: { custodianAccountId: custodian.id, machineId: broker.id, endpointId: brokerEndpointId },
        });
        expect(result.target).toMatchObject({ custodianAccountId: custodian.id, brokerMachineId: broker.id, endpointId: brokerEndpointId });
        expect(result.authority.payload.expiresAt - result.authority.payload.issuedAt).toBe(PROVIDER_BROKER_ROUTE_GRANT_TTL_MS);
        const signing = resolvePeerMediationGrantSigningConfig(process.env);
        if (!signing.ok) throw new Error(signing.reasonCode);
        const verifies = () => verifyProviderBrokerRouteGrantSignatureV1({
            authority: result.authority, trustRoots: signing.trustRoots, nowMs: result.authority.payload.issuedAt,
        });
        expect(verifies()).toBe(true);
        // A withdrawal committed while the open awaits live presence advances the
        // authority revision; the open must not sign a grant for the admitted one.
        duringPresenceRead = () => db.teamCredentialResource.update({ where: { id: resource.id }, data: { revision: { increment: 1 } } });
        expect((await open({ ...body, activation })).json()).toEqual({ ok: false, reasonCode: 'resource_changed' });
        await db.teamCredentialResource.update({ where: { id: resource.id }, data: { revision: resource.revision } });
        expect((await open({ ...body, caller: { ...body.caller, occurrenceId: 'different-occurrence' } }, proof(body))).json())
            .toEqual({ ok: false, reasonCode: 'resource_forbidden' });
        expect((await open({ ...body, initiatorMachineId: broker.id })).json())
            .toEqual({ ok: false, reasonCode: 'resource_forbidden' });
        expect((await open({ ...body, caller: { ...body.caller, contributionLocalId: 'wrong-service' } })).json())
            .toEqual({ ok: false, reasonCode: 'resource_forbidden' });
        const previousAuthority = (elapsedTtls: number) => signProviderBrokerRouteGrantV1({
            signingKey: { keyId: signing.keyId, secretKey: signing.secretKey },
            payload: { ...result.authority.payload,
                issuedAt: result.authority.payload.issuedAt - elapsedTtls * PROVIDER_BROKER_ROUTE_GRANT_TTL_MS,
                expiresAt: result.authority.payload.expiresAt - elapsedTtls * PROVIDER_BROKER_ROUTE_GRANT_TTL_MS },
        });
        const expired = previousAuthority(1.5);
        const refresh = { ...body, activation, refreshAuthority: expired };
        expect((await open({ ...refresh, resourceId: 'different-resource' })).json())
            .toEqual({ ok: false, reasonCode: 'resource_forbidden' });
        expect((await open({ ...refresh, activation: { ...activation, sourceSelectorId: crypto.randomUUID() } })).json())
            .toEqual({ ok: false, reasonCode: 'resource_forbidden' });
        expect((await open({ ...refresh, refreshAuthority: { ...expired, payload: { ...expired.payload, resourceRevision: 42 } } })).json())
            .toEqual({ ok: false, reasonCode: 'resource_forbidden' });
        advertisePresence = false;
        const refreshResponse = (await open(refresh)).json();
        advertisePresence = true;
        expect(Object.keys(refreshResponse)).toEqual(['ok', 'authority']);
        expect(refreshResponse).toMatchObject({ ok: true, authority: { payload: {
            ...expired.payload,
            grantId: expect.not.stringMatching(expired.payload.grantId),
            issuedAt: expect.any(Number),
            expiresAt: expect.any(Number),
        } } });
        expect(refreshResponse.authority.payload.expiresAt - refreshResponse.authority.payload.issuedAt)
            .toBe(PROVIDER_BROKER_ROUTE_GRANT_TTL_MS);
        expect(verifyProviderBrokerRouteGrantSignatureV1({
            authority: refreshResponse.authority, trustRoots: signing.trustRoots, nowMs: Date.now(),
        })).toBe(true);
        const expectRefreshRefused = async (reason: string, payload = refresh) => {
            const response = await open(payload);
            expect.soft({ status: response.statusCode, body: response.json() }, reason)
                .toEqual({ status: 200, body: { ok: false, reasonCode: 'resource_forbidden' } });
        };
        await expectRefreshRefused('previous grant expired more than one TTL ago', { ...refresh, refreshAuthority: previousAuthority(3) });
        await db.teamCredentialResource.update({ where: { id: resource.id }, data: { revision: { increment: 1 } } });
        await expectRefreshRefused('resource revision changed');
        await db.teamCredentialResource.update({ where: { id: resource.id }, data: { revision: resource.revision } });
        await db.teamCredentialResource.update({ where: { id: resource.id }, data: { memberGrants: { deleteMany: {} } } });
        await expectRefreshRefused('resource grant withdrawn while membership remains');
        expect((await open(body)).json()).toEqual({ ok: false, reasonCode: 'resource_forbidden' });
        await db.teamCredentialResource.update({ where: { id: resource.id }, data: {
            memberGrants: { create: { teamMembershipId: requesterMembership.id, deliveryMode: 'brokered' } },
        } });
        expect((await open(refresh)).json()).toMatchObject({ ok: true });
        await db.teamMembership.delete({ where: { id: requesterMembership.id } });
        await expectRefreshRefused('Team membership removed while the watcher remains active');
        await db.teamMembership.create({ data: {
            id: requesterMembership.id, teamId: team.id, accountId: requester.id, role: 'member',
        } });
        await db.teamCredentialResource.update({ where: { id: resource.id }, data: {
            memberGrants: { create: { teamMembershipId: requesterMembership.id, deliveryMode: 'brokered' } },
        } });
        await inTx(tx => disableAutomationInTx(tx, { accountId: requester.id, automationId: automation.id }));
        expect((await open(refresh)).json()).toEqual({ ok: false, reasonCode: 'resource_forbidden' });
        expect((await open({ ...body, activation })).json()).toEqual({ ok: false, reasonCode: 'resource_forbidden' });
        await db.pluginMachineMaterialization.update({ where: { machineId_materializationId: { machineId: initiatorMachineId, materializationId } },
            data: { enabled: false } });
        expect((await open(body)).json()).toEqual({ ok: false, reasonCode: 'resource_forbidden' });
        await db.pluginMachineMaterialization.update({ where: { machineId_materializationId: { machineId: initiatorMachineId, materializationId } },
            data: { enabled: true } });
        expect(verifies()).toBe(true);

        // The installed publisher remains the carrier initiator while a different
        // Account's signed Create consumes its own exact Source and Team grant.
        const actor = await db.account.create({ data: { encryptionMode: 'plain' } });
        const member = await db.teamMembership.create({ data: { teamId: team.id, accountId: actor.id, role: 'member' } });
        await db.machine.update({ where: { id: initiatorMachineId }, data: {
            metadata: encodePlainMachineStoredContent({ host: 'shared', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/watcher', happyHomeDir: '/home/watcher/.happier' }),
            daemonState: encodePlainMachineStoredContent({ status: 'running' }),
            dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
        } });
        const machineGrant = await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: requester.id,
            machineId: initiatorMachineId, principal: { kind: 'account', accountId: actor.id }, level: 'admin' }));
        expect(machineGrant.kind).toBe('saved');
        const machine = await resolveMachineAdmission({ actorAccountId: actor.id, machineId: initiatorMachineId, requiredRole: 'use' });
        if (machine.kind !== 'admitted') throw new Error('Requester Machine was not admitted');
        const project = await db.projectSource.create({ data: { createdByAccountId: actor.id, owner: { kind: 'account', accountId: actor.id }, name: 'Preview repo', audience: [], attachments: [] } });
        const artifact = await db.artifact.create({ data: { id: crypto.randomUUID(), accountId: actor.id,
            header: Buffer.from(encodePlainArtifactStoredContent({ kind: 'deployment-environment.v1', title: 'Preview template' }), 'base64'),
            body: Buffer.from(encodePlainArtifactStoredContent({ body: '{}' }), 'base64'),
            headerVersion: 1, bodyVersion: 1, dataEncryptionKey: Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, 'base64') } });
        const content = { contentArtifactId: artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
        const template = await db.deploymentEnvironment.create({ data: { projectSourceId: project.id,
            createdByAccountId: actor.id, protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers', ...content } });
        const runtime = await db.deploymentTargetLink.create({ data: { environmentId: template.id,
            createdByAccountId: actor.id, role: 'runtime', state: 'configured', sourceKind: 'host', hostTargetId: 'own-server',
            targetKind: 'ownServer', ...content } });
        await db.deploymentEnvironment.update({ where: { id: template.id }, data: { runtimeTargetLinkId: runtime.id } });
        const enabledSource = await db.automation.create({ data: { accountId: actor.id, name: 'Preview admission', templateCiphertext: '{}',
            deploymentEnvironmentId: template.id, deploymentPreviewRole: 'preview_admission' } });
        const selectedTriggerId = AutomationTriggerIdSchema.parse(crypto.randomUUID());
        const selectedSource = await db.automationTrigger.create({ data: { id: selectedTriggerId,
            automationId: enabledSource.id, kind: 'pluginEvent', eventPluginId: manifest.id, eventLocalId: GITHUB_MANAGED_PREVIEW_EVENT_LOCAL_ID_V1, sourceSelectorId,
            sourceContractVersion: 1, observationTransport: 'checkpointedPull', watcherMachineId: initiatorMachineId,
            watcherMachineInstallationId: installationId, watcherPluginId: manifest.id, watcherMaterializationId: materializationId,
            definitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain',
                binding: { v: 1, automationId: enabledSource.id, triggerId: selectedTriggerId, triggerRevision: 0,
                    triggerKind: 'pluginEvent', eventRef: { pluginId: manifest.id, localId: GITHUB_MANAGED_PREVIEW_EVENT_LOCAL_ID_V1 }, sourceSelectorId },
                definition: { v: 1, sourceInstanceId: 'fixture-preview-source', sourceConfig: {}, displayLabel: 'Preview source',
                    filter: null, maximumObservationAgeMs: null },
            })),
        } });
        const preview = { environmentId: template.id, pullRequestId: '1278945', pullRequestPath: '/repos/acme/widget/pulls/12' };
        const target = { kind: 'machine' as const, machineId: initiatorMachineId };
        const requestId = crypto.randomUUID();
        const input = { projectSourceId: project.id, requestKey: crypto.randomUUID(), protection: 'nonProduction', purpose: 'preview',
            deployerMode: 'managers', preview: { templateEnvironmentId: template.id, expectedTemplateRevision: template.revision,
                pullRequestId: preview.pullRequestId, runtimeTargetLinkId: runtime.id } };
        const actionId = DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1;
        const sourceInstallationId = crypto.randomUUID();
        const sourceMachine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: actor.id, installationId: sourceInstallationId,
            metadata: encodePlainMachineStoredContent({ host: 'agent', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/agent', happyHomeDir: '/home/agent/.happier' }),
            daemonState: encodePlainMachineStoredContent({ status: 'running' }),
            dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
            installationMlDsa65PublicKey: new Uint8Array(installationKeyPairFixture().publicKey),
        } });
        const sourceMaterializationId = 'actor-watcher-materialization';
        await db.accountPluginIntent.create({ data: { accountId: actor.id, pluginId: manifest.id,
            enabled: true, desiredVersion: null, writableCollections: [], releaseLessDeclaration: declaration } });
        await db.pluginMachineMaterialization.create({ data: {
            accountId: actor.id, serverIdentityId: await getOrCreateServerIdentityId(process.env),
            machineId: sourceMachine.id, materializationId: sourceMaterializationId, pluginId: manifest.id, version: manifest.version,
            sourceClass: 'bundledFirstParty', portableRelease: false, uiArtifacts: [], enabled: true,
            trustState: 'trusted', observedAt: new Date(),
        } });
        // A retained child can resume on the other Account's Machine while its
        // exact enrollment still observes from the requester's original Machine.
        await db.automationTrigger.update({ where: { id: selectedSource.id }, data: {
            watcherMachineId: sourceMachine.id, watcherMachineInstallationId: sourceInstallationId,
            watcherMaterializationId: sourceMaterializationId,
        } });
        const agentSession = await db.session.create({ data: { accountId: actor.id, tag: crypto.randomUUID(),
            metadata: '{}', encryptionMode: 'plain' } });
        await db.accessKey.create({ data: { accountId: actor.id, machineId: sourceMachine.id, sessionId: agentSession.id, data: 'source' } });
        const root = await auth.mintExternalActionExecutionAuthorization({ serverIdentityId: await getOrCreateServerIdentityId(process.env),
            accountId: actor.id, authentication: { kind: 'account', tokenEpoch: actor.tokenEpoch },
            machineId: initiatorMachineId, admittedMachineRole: machine.role, actionId, requestId, target,
            deploymentPreparationAdmission: projectDeploymentPreparationAdmissionV1(actionId, input),
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({ v: 1, requestId, target, input }),
            sessionActionOrigin: { v: 1, caller: { kind: 'session', sessionId: agentSession.id, starterDepth: 0, turnDepth: 0 },
                sourceTurnId: 'approved-agent-turn', callerPermissionMode: null, requestId },
            sessionActionSource: { machineId: sourceMachine.id, installationId: sourceInstallationId },
        }, { input, resolveCurrentSessionMachine: async () => sourceMachine.id });
        const finite = { ...body, preview, activation: { automationId: enabledSource.id, triggerId: selectedSource.id,
            triggerRevision: selectedSource.revision, sourceSelectorId },
            caller: { ...body.caller, requesterOperation: { authorizationToken: root.token, requestId } } };
        expect((await open(finite)).json()).toEqual({ ok: false, reasonCode: 'resource_forbidden' });
        await db.teamCredentialMemberGrant.create({ data: { resourceId: resource.id, teamMembershipId: member.id, deliveryMode: 'brokered' } });
        const finiteResponse = await open(finite);
        const finiteResult = ProviderBrokerWatcherOpenResponseV1Schema.parse(finiteResponse.json());
        expect(finiteResponse.statusCode).toBe(200);
        expect(finiteResult).toMatchObject({ ok: true, authority: { payload: {
            scope: 'automation_event_watcher', initiator: { accountId: requester.id, machineId: initiatorMachineId },
            target: { custodianAccountId: custodian.id, machineId: broker.id },
            preview: { pullRequestPath: preview.pullRequestPath, pullRequestId: preview.pullRequestId },
        } } });
        if (!finiteResult.ok) throw new Error(finiteResult.reasonCode);
        expect((await open({ ...finite, preview: { ...preview, pullRequestId: '256' } })).json())
            .toEqual({ ok: false, reasonCode: 'resource_forbidden' });
        expect((await open({ ...finite, caller: body.caller })).json()).toEqual({ ok: false, reasonCode: 'resource_forbidden' });
        expect((await open({ ...body, activation: finite.activation, refreshAuthority: finiteResult.authority })).json())
            .toEqual({ ok: false, reasonCode: 'resource_forbidden' });
        expect(await inTx(tx => removeMachineAccessGrantInTx(tx, { actorAccountId: requester.id,
            machineId: initiatorMachineId, principal: { kind: 'account', accountId: actor.id } })))
            .toMatchObject({ kind: 'removed', effectiveAccess: 'none' });
        expect((await open(finite)).json()).toMatchObject({ ok: true });
        await db.automation.update({ where: { id: enabledSource.id }, data: { enabled: false } });
        expect((await open(finite)).json()).toEqual({ ok: false, reasonCode: 'resource_forbidden' });
    } finally {
        env.restore();
        await app.close();
        await harness.close();
    }
}, 180_000);
