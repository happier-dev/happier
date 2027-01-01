import { routeGrantKeyFixture } from '@/app/machines/peer/mediation/routeGrantKey.testkit';
import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { projectConnectedAccountActionFormOptions, readDeclaredConnectedAccountActionSelection } from '@happier-dev/cli-common/connectedAccounts';
import { ConnectedAccountActionFormSelectionV1Schema } from '@happier-dev/protocol/connect/connectedAccountPurposeBindings';
import { readTeamCredentialDiscoveryInTx } from './resourceRead';
import { setTeamCredentialAudienceInTx } from './resourceAudience';
import { DEPLOYMENT_DEPLOY_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { ACTION_INVOKE_ACTION_ID_V1, ACTION_OPTIONS_RESOLVE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { computeExternalActionRequestEnvelopeDigestV1, encodeExternalActionResolvedTargetV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { projectDeploymentReadAdmissionV1 } from '@happier-dev/protocol/deployments/deploymentReadAdmissionV1';
import { isRestrictedDeploymentReadCodecV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { PROVIDER_BROKER_OPEN_HTTP_PATH_V1 } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { manifest as vercelManifest } from '@happier-dev/plugins-deploy-vercel/manifest';
import { createReleaseLessDeclarationV1 } from '@/app/plugins/availability/currentDeclaration';
import { manifest as railwayManifest } from '@happier-dev/plugins-deploy-railway/manifest';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest/v2';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import Fastify from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import {
    EXTERNAL_ACTION_EFFECT_ACTION_HEADER, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
    EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER, EXTERNAL_ACTION_RESOLVED_TARGET_HEADER,
} from '@happier-dev/protocol/actions/externalActionApi';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { enableSchemaValidation } from '@/app/api/utils/enableSchemaValidation';
import { registerTeamCredentialProviderBrokerRoutes } from './providerBrokerRoutes';
import { auth } from '@/app/auth/auth';
import { resolveExternalActionExecutionMachineAdmissionInTx, verifyExternalActionDomainExecutionRequest } from '@/app/auth/externalActionExecutionAuthorization';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { teamResourceGrantFixture } from '@/testkit/resourceGrant.testkit';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { observeSqliteRequests, selectsField } from '@/testkit/observeSqliteRequests';
import { logger } from '@/utils/logging/log';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { getMachineDaemonPresenceInventory } from '@/app/machines/machineDaemonPresence';
import { readSessionAccessAuthenticationFromRequest } from '@/app/session/access/sessionAccessAuthentication';
import { verifyProviderBrokerActionRouteGrantSignatureV3 } from '@/app/machines/peer/mediation/signProviderBrokerRouteGrantV1';
import { createTeamDirectActionMaterialFixture } from './directActionMaterial.testkit';
import { openTeamCredentialActionBroker, admitTeamCredentialActionBrokerRequest } from './actionBrokerAdmission';
import { upsertTeamCredentialUsageLimitInTx } from './resourceLimits';
import { updateTeamCredentialResourceInTx } from './resourceUpdate';

describe('finite Team Action single-use Home admission', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'finite-action-replay-', initAuth: true, initEncrypt: true, env: {
            HAPPIER_FEATURE_TEAMS__ENABLED: '1', HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: '1',
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '1',
            HAPPIER_FEATURE_PROVIDERS__ENABLED: '1',
            HAPPIER_PEER_MEDIATION_ROUTE_GRANT_SIGNING_KEY_ID: 'test-home',
            HAPPIER_PEER_MEDIATION_ROUTE_GRANT_SIGNING_PRIVATE_KEY: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url'),
        } });
    }, 180_000);
    afterAll(async () => { await harness?.close(); });

    it('consumes a real admitted grant once across concurrent carriers without rechecking withdrawn membership', async () => {
        const shared = await createTeamDirectActionMaterialFixture({ deliveryMode: 'brokered' });
        if (!shared.broker) throw new Error('Missing fixture broker');
        const broker = shared.broker;
        const keys = routeGrantKeyFixture();
        const signingKey = { keyId: 'test-home', secretKey: keys.secretKey };
        // Socket.IO is the genuine network boundary; use the real presence classifier.
        const readCurrentPresence = async () => {
            const presence = async (accountId: string, machineId: string) => await getMachineDaemonPresenceInventory({
                accountId, machineIds: [machineId], io: { in: () => ({ fetchSockets: async () => [
                    { data: { clientType: 'machine-scoped', userId: accountId, machineId } },
                ] }) },
            });
            return { initiatorPresence: await presence(shared.recipient.id, shared.machine.id),
                brokerPresence: await presence(shared.custodian.id, broker.id) };
        };
        const openInput = { actorAccountId: shared.recipient.id, rootActionId: shared.consumer.actionId,
            initiatorInstallation: { accountId: shared.recipient.id, installationId: shared.input.actionAdmission.installationId },
            authentication: readSessionAccessAuthenticationFromRequest({ authAuthority: 'present_user', authTokenAuthenticationEvidence: [] }),
            request: { v: 3 as const, resourceId: shared.resource.id, initiatorMachineId: shared.machine.id,
                consumer: shared.consumer, inputDigest: computeActionInputApprovalDigestV1(shared.consumer.actionId, {}) },
            readCurrentPresence, nowMs: Date.now(), grantId: crypto.randomUUID(), signingKey };
        const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
        try {
            const unavailable = await openTeamCredentialActionBroker({ ...openInput, readCurrentPresence: async () => ({
                ...await readCurrentPresence(), initiatorPresence: { state: 'partial', machineIds: new Set<string>() },
            }) });
            expect(unavailable).toEqual({ ok: false, reasonCode: 'broker_unavailable' });
            expect(warn).toHaveBeenCalledWith({ module: 'provider-broker-admission', operation: 'action_open',
                reasonCode: 'broker_unavailable', refusalReason: 'initiator_presence_unavailable' });
        } finally { warn.mockRestore(); }
        expect(await db.usageEvent.count({ where: { teamCredentialResourceId: shared.resource.id } })).toBe(0);
        let resourceReads = 0;
        let fullAdmissions = 0;
        const stop = observeSqliteRequests({ before: request => {
            if (request.model === 'TeamCredentialResource' && request.action === 'findUnique') {
                resourceReads++;
                if (selectsField(request, 'team') && selectsField(request, 'sourceBindingJson')) fullAdmissions++;
            }
        } });
        const opened = await openTeamCredentialActionBroker(openInput).finally(stop);
        // Usage counter recording and change publication each read resource facts.
        expect(resourceReads).toBe(4);
        expect(fullAdmissions).toBe(2);
        expect(opened).toMatchObject({ ok: true });
        if (!opened.ok) throw new Error('Positive admission failed');
        const admitInput = { authenticatedBrokerAccountId: shared.custodian.id,
            request: { v: 3, authority: opened.authority },
            verifyAuthority: (authority: typeof opened.authority) => verifyProviderBrokerActionRouteGrantSignatureV3({ authority,
                trustRoots: [{ keyId: signingKey.keyId, publicKey: Buffer.from(keys.publicKey).toString('base64url'), expiresAt: null }],
                nowMs: Date.now() }) };
        expect(await admitTeamCredentialActionBrokerRequest({ ...admitInput, authenticatedBrokerAccountId: shared.recipient.id }))
            .toEqual({ ok: false, reasonCode: 'resource_forbidden' });
        // Withdrawal takes effect at the next open; the admitted job can still finish.
        await db.teamCredentialResource.update({ where: { id: shared.resource.id }, data: { memberGrants: { deleteMany: {} } } });
        const results = await Promise.all([admitTeamCredentialActionBrokerRequest(admitInput), admitTeamCredentialActionBrokerRequest(admitInput)]);
        expect(results.filter(result => result.ok)).toHaveLength(1);
        expect(results.find(result => !result.ok)).toEqual({ ok: false, reasonCode: 'operation_not_current' });
        expect(await admitTeamCredentialActionBrokerRequest(admitInput)).toEqual({ ok: false, reasonCode: 'operation_not_current' });
        expect(await openTeamCredentialActionBroker({ ...openInput, grantId: crypto.randomUUID() })).toMatchObject({ ok: false });
    });

    it.each(['member', 'owner'] as const)('uses the existing reviewed Railway write declaration and keeps the Workspace read on its own root (%s)', async role => {
        const shared = await createTeamDirectActionMaterialFixture({
            manifest: PluginManifestV2Schema.parse(railwayManifest), deliveryMode: 'brokered', actionId: 'project-create',
            servicePluginId: 'happier.machine.railway', serviceId: 'railway-account', purposeId: 'cloud-api',
        });
        if (!shared.broker) throw new Error('Missing fixture broker');
        const broker = shared.broker;
        const actor = role === 'owner' ? shared.custodian : shared.recipient;
        if (role === 'owner') {
            await expect(inTx(tx => setTeamCredentialAudienceInTx(tx, {
                actorAccountId: actor.id, authentication: shared.input.authentication,
                input: { resourceId: shared.resource.id, expectedRevision: shared.resource.revision,
                    allMembersAllowedRoutes: ['brokered'], groupGrants: [], memberGrants: [] },
            }))).resolves.toMatchObject({ ok: true });
            await db.machine.update({ where: { id: shared.machine.id }, data: { accountId: actor.id } });
            await db.accountPluginIntent.create({ data: {
                accountId: actor.id, pluginId: railwayManifest.id, enabled: true, writableCollections: [], desiredVersion: null,
                releaseLessDeclaration: createReleaseLessDeclarationV1(PluginManifestV2Schema.parse(railwayManifest)),
            } });
        }
        const keys = routeGrantKeyFixture();
        const optionsAction = 'target-options-read';
        const createId = shared.consumer.actionId;
        const open = (rootActionId: string, localId: string, reviewedActionId?: string) => {
            const actionId = formatQualifiedPluginActionId({ pluginId: railwayManifest.id, localId });
            return openTeamCredentialActionBroker({ actorAccountId: actor.id, rootActionId,
                ...(reviewedActionId === undefined ? {} : { admittedReviewedChildActionId: reviewedActionId }),
                initiatorInstallation: { accountId: actor.id, installationId: shared.input.actionAdmission.installationId },
                authentication: readSessionAccessAuthenticationFromRequest({ authAuthority: 'present_user', authTokenAuthenticationEvidence: [] }),
                request: { v: 3, resourceId: shared.resource.id, initiatorMachineId: shared.machine.id,
                    consumer: { ...shared.consumer, operationId: crypto.randomUUID(), actionId,
                        purpose: { ...shared.purpose, consumer: { ...shared.purpose.consumer, localId } } },
                    inputDigest: computeActionInputApprovalDigestV1(actionId, localId === optionsAction
                        ? { fieldPath: 'workspaceId' } : { workspaceId: 'workshop', name: 'Orders' }) },
                readCurrentPresence: async () => ({ initiatorPresence: { state: 'known', machineIds: new Set([shared.machine.id]) },
                    brokerPresence: { state: 'known', machineIds: new Set([broker.id]) } }),
                nowMs: Date.now(), grantId: crypto.randomUUID(), signingKey: { keyId: 'test-home', secretKey: keys.secretKey },
            });
        };
        await expect(open(ACTION_OPTIONS_RESOLVE_ACTION_ID_V1, optionsAction)).resolves.toMatchObject({ ok: true });
        await expect(open(ACTION_INVOKE_ACTION_ID_V1, optionsAction, createId)).resolves.toEqual({ ok: false, reasonCode: 'action_not_declared' });
        await expect(open(ACTION_INVOKE_ACTION_ID_V1, 'project-create', createId)).resolves.toMatchObject({ ok: true });
    });

    it.each([
        { provider: 'Vercel', encryptionMode: 'plain' },
        { provider: 'Railway', encryptionMode: 'plain' },
        { provider: 'Railway', encryptionMode: 'e2ee' },
    ] as const)('opens the declared $provider picker for a $encryptionMode member on a shared Restricted computer', async ({ provider, encryptionMode }) => {
        const serverId = await getOrCreateServerIdentityId();
        const railway = provider === 'Railway';
        const detachedCreator = 'detached-project-create';
        const creator = railwayManifest.contributes.actions!.find(action => action.id === 'project-create');
        if (!creator) throw new Error('Missing declared Railway project creator');
        const manifest = railway ? PluginManifestV2Schema.parse({ ...railwayManifest, contributes: {
            ...railwayManifest.contributes, actions: [...railwayManifest.contributes.actions!, { ...creator, id: detachedCreator }],
        } }) : PluginManifestV2Schema.parse(vercelManifest);
        const fixture = { manifest, deliveryMode: 'brokered', actionId: 'target-options-read',
            servicePluginId: railway ? 'happier.machine.railway' : 'happier.machine.vercel',
            serviceId: railway ? 'railway-account' : 'vercel-account', purposeId: railway ? 'cloud-api' : 'deploy.manage' } as const;
        const recipient = await db.account.create({ data: { encryptionMode } });
        const shared = await createTeamDirectActionMaterialFixture({ ...fixture, recipientAccountId: recipient.id });
        const other = await createTeamDirectActionMaterialFixture({ ...fixture,
            recipientAccountId: shared.recipient.id, seedRecipientDeclaration: false });
        if (!shared.broker || !other.broker) throw new Error('Missing fixture broker');
        const brokerIds = new Set([shared.broker.id, other.broker.id]);
        const keys = installationKeyPairFixture();
        const installationId = crypto.randomUUID();
        await db.machine.update({ where: { id: shared.machine.id }, data: {
            accountId: shared.custodian.id, accessClass: 'restricted', installationId,
            installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
        } });
        await db.accountPluginIntent.update({
            where: { accountId_pluginId: { accountId: shared.recipient.id, pluginId: shared.manifest.id } },
            data: { accountId: shared.custodian.id },
        });
        const grant = await db.machineGrant.create({ data: {
            machineId: shared.machine.id, accessClass: 'restricted',
            ...teamResourceGrantFixture({ teamId: shared.team.id, accessLevel: 'view', createdByAccountId: shared.custodian.id }),
        } });
        const actionId = ACTION_OPTIONS_RESOLVE_ACTION_ID_V1;
        const target = { kind: 'machine' as const, machineId: shared.machine.id };
        const envelope = (fieldPath: string, teamId = shared.team.id, resourceId = shared.resource.id, localId = 'targets-inspect-v1') => {
            const purpose = { ...shared.purpose, consumer: { ...shared.purpose.consumer, localId } };
            const selection = { source: 'team_resource', deliveryMode: 'brokered', resourceId } as const;
            const draftInput = { serverId, credentialRef: { teamId, selection },
                credentialPrincipal: { kind: 'team', teamId, purpose, selection } };
            return { v: 1 as const, requestId: crypto.randomUUID(), target,
                input: { actionId: formatQualifiedPluginActionId(purpose.consumer), fieldPath, draftInput } };
        };
        const admit = (request: ReturnType<typeof envelope>, accountSignIn = true, actorAccountId = shared.recipient.id) =>
            inTx(tx => resolveExternalActionExecutionMachineAdmissionInTx(tx, {
                actorAccountId, actionId, machineId: shared.machine.id, envelope: request, carrier: 'select',
                ...(accountSignIn ? { teamPickerAccountSignIn: true as const } : {}),
            }));
        await expect(admit(envelope('providerAccountId'))).resolves.toMatchObject({ kind: 'denied', requiredRole: 'manage' });
        await expect(admit(envelope('providerAccountId'), false)).resolves.toMatchObject({ kind: 'denied', code: 'custodian_only' });
        await db.machineGrant.update({ where: { id: grant.id }, data: { accessLevel: 'admin' } });

        const mint = async (request: ReturnType<typeof envelope>, actor = shared.recipient) => {
            const machineAdmission = await admit(request, true, actor.id);
            if (machineAdmission.kind !== 'admitted') throw new Error(`Picker Machine admission failed: ${machineAdmission.code}`);
            return await auth.mintExternalActionExecutionAuthorization({
                accountId: actor.id, authentication: { kind: 'account', tokenEpoch: actor.tokenEpoch },
                serverIdentityId: serverId, actionId, machineId: shared.machine.id, target, requestId: request.requestId,
                admittedMachineRole: machineAdmission.role, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request),
                deploymentReadAdmission: projectDeploymentReadAdmissionV1(actionId, request.input),
            }, { input: request.input, managedMachineAdmission: machineAdmission });
        };
        const verify = (authorization: Awaited<ReturnType<typeof mint>>, request: {
            method: 'GET' | 'POST'; path: string; body?: unknown;
        }) => {
            const proof = { authorizationToken: authorization.token, effectActionId: actionId, method: request.method,
                path: request.path, body: request.body };
            return verifyExternalActionDomainExecutionRequest({ ...proof,
                encodedTarget: encodeExternalActionResolvedTargetV1(target),
                machineSignature: signExternalActionMachineRequestV1({
                    ...proof, target, installationId, requestId: authorization.binding.requestId, privateKey: keys.secretKey,
                }),
            });
        };
        const machineRead = { method: 'GET' as const, path: `/v1/machines/${encodeURIComponent(shared.machine.id)}` };
        const ordinary = await mint(envelope('providerAccountId'), shared.custodian);
        expect(ordinary.binding.deploymentReadAdmission).toHaveProperty('teamPicker');
        expect(isRestrictedDeploymentReadCodecV1(ordinary.binding)).toBe(false);
        await expect(verify(ordinary, machineRead)).resolves.not.toBeNull();
        await expect(verify(await mint(envelope('providerAccountId')), machineRead)).resolves.toBeNull();

        const open = async (fieldPath: string, resourceId = shared.resource.id, request = envelope(fieldPath)) => {
            const authorization = await mint(request);
            expect(isRestrictedDeploymentReadCodecV1(authorization.binding)).toBe(true);
            const body = { v: 3 as const, resourceId, initiatorMachineId: shared.machine.id,
                consumer: { ...shared.consumer, operationId: request.requestId },
                inputDigest: computeActionInputApprovalDigestV1(shared.consumer.actionId, {}) };
            const verified = await verify(authorization, { method: 'POST', path: PROVIDER_BROKER_OPEN_HTTP_PATH_V1, body });
            if (!verified?.actionBrokerAdmission) return null;
            const scope = verified.binding.deploymentReadAdmission;
            if (!scope || !('teamPicker' in scope)) throw new Error('Missing signed Team picker scope');
            return await openTeamCredentialActionBroker({
                actorAccountId: verified.binding.accountId, rootActionId: verified.actionBrokerAdmission.rootActionId,
                initiatorInstallation: { accountId: verified.binding.custodianAccountId, installationId: verified.binding.installationId },
                teamPicker: scope.teamPicker, request: body,
                authentication: readSessionAccessAuthenticationFromRequest({ authAuthority: verified.effectiveAuthority }),
                readCurrentPresence: async () => ({ initiatorPresence: { state: 'known', machineIds: new Set([shared.machine.id]) },
                    brokerPresence: { state: 'known', machineIds: brokerIds } }),
                nowMs: Date.now(), grantId: crypto.randomUUID(), signingKey: { keyId: 'test-home', secretKey: routeGrantKeyFixture().secretKey },
            });
        };
        await expect(open('providerAccountId', crypto.randomUUID())).resolves.toBeNull();
        await expect(open('unknownField')).resolves.toMatchObject({ ok: false });
        await expect(open('providerAccountId')).resolves.toMatchObject({ ok: true });
        await expect(open('providerAccountId', other.resource.id,
            envelope('providerAccountId', other.team.id, other.resource.id))).resolves.toMatchObject({ ok: true });
        await expect(open('providerAccountId', other.resource.id,
            envelope('providerAccountId', shared.team.id, other.resource.id))).resolves.toMatchObject({ ok: false });
        if (railway) {
            await expect(open('workspaceId', shared.resource.id,
                envelope('workspaceId', shared.team.id, shared.resource.id, 'project-create'))).resolves.toMatchObject({ ok: true });
            await expect(open('workspaceId', shared.resource.id,
                envelope('workspaceId', shared.team.id, shared.resource.id, detachedCreator))).resolves.toEqual({
                ok: false, reasonCode: 'action_not_declared',
            });
        }
    });

    it.each([
        { personalShare: false, sameKey: true }, { personalShare: false, sameKey: false },
        { personalShare: true, sameKey: true }, { personalShare: true, sameKey: false },
    ])('counts one brokered Action for concurrent opens (personal share $personalShare, same key $sameKey)', async ({ personalShare, sameKey }) => {
        const shared = await createTeamDirectActionMaterialFixture({ deliveryMode: 'brokered', personalShare });
        const broker = shared.broker;
        if (!broker) throw new Error('Missing fixture broker');
        const keys = routeGrantKeyFixture();
        const signingKey = { keyId: 'test-home', secretKey: keys.secretKey };
        const authentication = readSessionAccessAuthenticationFromRequest({ authAuthority: 'present_user', authTokenAuthenticationEvidence: [] });
        await expect(inTx(tx => upsertTeamCredentialUsageLimitInTx(tx, {
            actorAccountId: shared.custodian.id, authentication: shared.input.authentication,
            body: { resourceId: shared.resource.id, expectedRevision: shared.resource.revision, limit: {
                subjectKind: 'team_member', subjectId: shared.recipient.id, period: 'day', metric: 'inference_requests',
                maximum: '1', enabled: true,
            } },
        }))).resolves.toMatchObject({ ok: true });
        const nowMs = Date.now();
        const open = (operationId: string) => openTeamCredentialActionBroker({
            actorAccountId: shared.recipient.id, rootActionId: shared.consumer.actionId,
            initiatorInstallation: { accountId: shared.recipient.id, installationId: shared.input.actionAdmission.installationId },
            authentication, request: { v: 3, resourceId: shared.resource.id, initiatorMachineId: shared.machine.id,
                consumer: { ...shared.consumer, operationId },
                inputDigest: computeActionInputApprovalDigestV1(shared.consumer.actionId, {}) },
            readCurrentPresence: async () => ({ initiatorPresence: { state: 'known', machineIds: new Set([shared.machine.id]) },
                brokerPresence: { state: 'known', machineIds: new Set([broker.id]) } }),
            nowMs, grantId: crypto.randomUUID(), signingKey,
        });
        const operationIds = [shared.consumer.operationId, sameKey ? shared.consumer.operationId : crypto.randomUUID()];
        const opens = await Promise.all(operationIds.map(open));
        const winners = opens.filter(result => result.ok);
        expect(winners).toHaveLength(1);
        const opened = winners[0]!;
        const reopenedOperationId = operationIds[opens.indexOf(opened)]!;
        expect(opens.find(result => !result.ok)).toMatchObject(sameKey
            ? { ok: false, reasonCode: 'operation_not_current' }
            : { ok: false, reasonCode: 'team_credential_usage_limit', usageLimit: { metric: 'inference_requests', remaining: '0' } });
        const consume = (brokerAccountId = shared.custodian.id) => admitTeamCredentialActionBrokerRequest({ authenticatedBrokerAccountId: brokerAccountId,
            request: { v: 3, authority: opened.authority },
            verifyAuthority: authority => verifyProviderBrokerActionRouteGrantSignatureV3({ authority,
                trustRoots: [{ keyId: signingKey.keyId, publicKey: Buffer.from(keys.publicKey).toString('base64url'), expiresAt: null }],
                nowMs }) });
        await expect(consume(shared.recipient.id)).resolves.toEqual({ ok: false, reasonCode: 'resource_forbidden' });
        expect(await db.usageEvent.count({ where: { teamCredentialResourceId: shared.resource.id } })).toBe(1);
        await expect(consume()).resolves.toEqual({ ok: true });
        await expect(consume()).resolves.toEqual({ ok: false, reasonCode: 'operation_not_current' });
        await expect(open(reopenedOperationId)).resolves.toEqual({ ok: false, reasonCode: 'operation_not_current' });
        await expect(open(crypto.randomUUID())).resolves.toMatchObject({
            ok: false, reasonCode: 'team_credential_usage_limit', usageLimit: { metric: 'inference_requests', remaining: '0' },
        });
        expect(await db.usageEvent.findMany({
            where: { teamCredentialResourceId: shared.resource.id },
            select: { accountId: true, teamCredentialActorAccountId: true, requestCount: true },
        })).toEqual([{ accountId: shared.recipient.id, teamCredentialActorAccountId: shared.recipient.id, requestCount: 1 }]);
    });

    it.each(['direct', 'brokered'] as const)('uses a personal share selected in a finite Action form over %s', async (deliveryMode) => {
        const shared = await createTeamDirectActionMaterialFixture({ deliveryMode, personalShare: true });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain', publicKey: null } });
        const service = shared.sourceAccount.service;
        const listOptions = async (actorAccountId: string) => {
            const catalog = await inTx(tx => readTeamCredentialDiscoveryInTx(tx, {
                actorAccountId, authentication: shared.input.authentication, teamIds: [], includeAccountShares: true,
            }));
            if (!catalog.ok) throw new Error('Fixture catalog unavailable');
            return projectConnectedAccountActionFormOptions({
                inventory: [], serviceRefs: [service], selectOption: option => option, teamResources: catalog.page.resources.map(resource => ({
                    ...resource, displayName: resource.displayName?.content?.t === 'plain' ? resource.displayName.content.v : null,
                })),
            });
        };
        expect(await listOptions(outsider.id)).toEqual([]);
        const options = await listOptions(shared.recipient.id);
        expect(options).toEqual([expect.objectContaining({ value: {
            teamId: null, selection: expect.objectContaining({ resourceId: shared.resource.id, deliveryMode }),
        } })]);
        const value = { credentialRef: ConnectedAccountActionFormSelectionV1Schema.parse(options[0]!.value) };
        const choice = readDeclaredConnectedAccountActionSelection(value, { path: 'credentialRef', purpose: shared.purpose.purpose }, [service]);
        if (choice.kind !== 'team_resource') throw new Error('Expected the shared selection');
        const authentication = readSessionAccessAuthenticationFromRequest({ authAuthority: 'present_user', authTokenAuthenticationEvidence: [] });
        const keys = routeGrantKeyFixture();
        const signingKey = { keyId: 'test-home', secretKey: keys.secretKey };
        const broker = shared.broker;
        const run = (actorAccountId: string) => choice.selection.deliveryMode === 'direct'
            ? shared.readCurrent({
                recipientAccountId: actorAccountId, teamId: choice.teamId,
                resourceId: choice.selection.resourceId, disclosedMember: choice.selection.disclosedMember,
            })
            : openTeamCredentialActionBroker({ actorAccountId, rootActionId: shared.consumer.actionId,
                initiatorInstallation: { accountId: actorAccountId, installationId: shared.input.actionAdmission.installationId },
                authentication, request: { v: 3, resourceId: choice.selection.resourceId, initiatorMachineId: shared.machine.id,
                    consumer: shared.consumer, inputDigest: computeActionInputApprovalDigestV1(shared.consumer.actionId, value) },
                readCurrentPresence: async () => ({ initiatorPresence: { state: 'known', machineIds: new Set([shared.machine.id]) },
                    brokerPresence: { state: 'known', machineIds: new Set(broker ? [broker.id] : []) } }),
                nowMs: Date.now(), grantId: crypto.randomUUID(), signingKey,
            });
        const admitted = await run(shared.recipient.id);
        if ('authority' in admitted) {
            expect(admitted.authority.payload).toMatchObject({ teamId: null, resourceId: shared.resource.id,
                target: { custodianAccountId: shared.custodian.id }, initiator: { accountId: shared.recipient.id } });
            const consumed = await admitTeamCredentialActionBrokerRequest({ authenticatedBrokerAccountId: shared.custodian.id,
                request: { v: 3, authority: admitted.authority },
                verifyAuthority: authority => verifyProviderBrokerActionRouteGrantSignatureV3({ authority,
                    trustRoots: [{ keyId: signingKey.keyId, publicKey: Buffer.from(keys.publicKey).toString('base64url'), expiresAt: null }],
                    nowMs: Date.now() }) });
            expect(consumed).toMatchObject({ ok: true });
        } else {
            expect(admitted).toMatchObject({ ok: true, stored: shared.stored });
        }
        const expectRefused = (result: Awaited<ReturnType<typeof run>>) => expect(result).toMatchObject(
            deliveryMode === 'brokered' ? { ok: false } : { ok: false, outcome: 'unavailable', reason: 'access_removed' },
        );
        expectRefused(await run(outsider.id));
        const withdrawn = await inTx(tx => setTeamCredentialAudienceInTx(tx, {
            actorAccountId: shared.custodian.id, authentication: shared.input.authentication,
            input: { resourceId: shared.resource.id, expectedRevision: shared.resource.revision,
                allMembersAllowedRoutes: null, groupGrants: [], memberGrants: [], accountGrants: [] },
        }));
        expect(withdrawn).toMatchObject({ ok: true });
        expect(await listOptions(shared.recipient.id)).toEqual([]);
        expectRefused(await run(shared.recipient.id));
    });

    it.each([
        { platform: 'Vercel', manifest: vercelManifest, purposeId: 'deploy.manage', servicePluginId: 'happier.machine.vercel', serviceId: 'vercel-account' },
        { platform: 'Railway', manifest: railwayManifest, purposeId: 'cloud-api', servicePluginId: 'happier.machine.railway', serviceId: 'railway-account' },
    ])('opens the Team $platform inspection for the signed action.invoke operand only', async ({ manifest, purposeId, servicePluginId, serviceId }) => {
        const inspect = 'targets-inspect-v1';
        const create = 'project-create';
        const shared = await createTeamDirectActionMaterialFixture({
            manifest: PluginManifestV2Schema.parse(manifest),
            actionId: inspect, purposeId, servicePluginId, serviceId,
            deliveryMode: 'brokered',
        });
        if (!shared.broker) throw new Error('Missing fixture broker');
        const keys = installationKeyPairFixture();
        const installationId = crypto.randomUUID();
        await db.machine.update({ where: { id: shared.machine.id }, data: {
            installationId, installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
        } });
        const serverId = await getOrCreateServerIdentityId();
        const target = { kind: 'machine' as const, machineId: shared.machine.id };
        const actor = shared.recipient;
        const app = Fastify().withTypeProvider<ZodTypeProvider>();
        enableSchemaValidation(app);
        enableAuthentication(app);
        app.decorate('forwardRpcForUser', async () => { throw new Error('Broker placement must use the published Machine'); });
        const onlineMachines = [shared.machine, shared.broker];
        app.decorate('machineDaemonPresence', { in: () => ({ fetchSockets: async () => onlineMachines.map(machine => ({
            data: { clientType: 'machine-scoped', userId: machine.accountId, machineId: machine.id },
        })) }) });
        registerTeamCredentialProviderBrokerRoutes(app);

        const open = async (invoked: string, consumer: string) => {
            const actionId = ACTION_INVOKE_ACTION_ID_V1;
            const requested = { pluginId: shared.manifest.id, localId: consumer };
            const input = { credentialRef: { teamId: shared.team.id,
                selection: { source: 'team_resource', resourceId: shared.resource.id, deliveryMode: 'brokered' } } };
            const request = { v: 1 as const, requestId: crypto.randomUUID(), target,
                input: { action: { ...requested, localId: invoked }, input } };
            const authorization = await auth.mintExternalActionExecutionAuthorization({
                accountId: actor.id, authentication: { kind: 'account', tokenEpoch: actor.tokenEpoch },
                serverIdentityId: serverId, actionId, machineId: shared.machine.id, target, requestId: request.requestId,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request),
            }, { input: request.input });
            const consumerActionId = formatQualifiedPluginActionId(requested);
            const payload = { v: 3, resourceId: shared.resource.id, initiatorMachineId: shared.machine.id,
                consumer: { ...shared.consumer, operationId: request.requestId, actionId: consumerActionId,
                    purpose: { ...shared.purpose, consumer: requested } },
                inputDigest: computeActionInputApprovalDigestV1(consumerActionId, input) };
            const url = PROVIDER_BROKER_OPEN_HTTP_PATH_V1;
            const response = await app.inject({ method: 'POST', url, payload, headers: {
                [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: actionId,
                [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
                [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                    authorizationToken: authorization.token, effectActionId: actionId, target, installationId,
                    requestId: request.requestId, privateKey: keys.secretKey, method: 'POST', path: url, body: payload,
                }),
            } });
            return { status: response.statusCode, body: response.json() };
        };

        try {
            await expect(open(create, inspect)).resolves.toMatchObject({ status: 200, body: { ok: false, reasonCode: 'action_not_declared' } });
            await expect(open(create, create)).resolves.toMatchObject({ status: 200, body: { ok: false, reasonCode: 'action_not_declared' } });
            await expect(open(create, 'target-options-read')).resolves.toMatchObject({ status: 200, body: { ok: false, reasonCode: 'action_not_declared' } });
            await expect(open(inspect, create)).resolves.toMatchObject({ status: 200, body: { ok: false, reasonCode: 'action_not_declared' } });
            await expect.soft(open(inspect, inspect)).resolves.toMatchObject({ status: 200, body: { ok: true, authority: { payload: {
                initiator: { accountId: actor.id }, target: { custodianAccountId: shared.custodian.id },
            } } } });
            await expect(inTx(tx => setTeamCredentialAudienceInTx(tx, {
                actorAccountId: shared.custodian.id, authentication: shared.input.authentication,
                input: { resourceId: shared.resource.id, expectedRevision: shared.resource.revision,
                    allMembersAllowedRoutes: null, groupGrants: [], memberGrants: [], accountGrants: [] },
            }))).resolves.toMatchObject({ ok: true });
            await expect(open(inspect, inspect)).resolves.toMatchObject({ status: 200, body: { ok: false, reasonCode: 'resource_forbidden' } });
        } finally {
            await app.close();
        }
    });

    it('lets the sharer select and use a Vercel brokered Team grant when it includes them', async () => {
        const shared = await createTeamDirectActionMaterialFixture({
            manifest: PluginManifestV2Schema.parse(vercelManifest),
            actionId: 'project-create', purposeId: 'deploy.manage',
            servicePluginId: 'happier.machine.vercel', serviceId: 'vercel-account',
            deliveryMode: 'brokered',
        });
        if (!shared.broker) throw new Error('Missing fixture broker');
        const broker = shared.broker;
        const actorAccountId = shared.custodian.id;
        await db.accountPluginIntent.create({ data: {
            accountId: actorAccountId, pluginId: vercelManifest.id, enabled: true, writableCollections: [],
            desiredVersion: null, releaseLessDeclaration: createReleaseLessDeclarationV1(PluginManifestV2Schema.parse(vercelManifest)),
        } });
        const listOptions = async () => {
            const catalog = await inTx(tx => readTeamCredentialDiscoveryInTx(tx, {
                actorAccountId, authentication: shared.input.authentication, teamIds: [shared.team.id], includeOwnBrokeredTeamShares: true,
            }));
            if (!catalog.ok) throw new Error('Fixture catalog unavailable');
            return projectConnectedAccountActionFormOptions({
                inventory: [], serviceRefs: [shared.sourceAccount.service], selectOption: option => option,
                teamResources: catalog.page.resources.map(resource => ({ ...resource, displayName: null })),
            });
        };
        const selection = ConnectedAccountActionFormSelectionV1Schema.parse({
            teamId: shared.team.id,
            selection: { source: 'team_resource', resourceId: shared.resource.id, deliveryMode: 'brokered' },
        });
        const open = () => openTeamCredentialActionBroker({
            actorAccountId, rootActionId: shared.consumer.actionId,
            initiatorInstallation: { accountId: actorAccountId, installationId: shared.input.actionAdmission.installationId },
            authentication: shared.input.sessionAuthentication,
            request: { v: 3, resourceId: shared.resource.id, initiatorMachineId: broker.id,
                consumer: { ...shared.consumer, operationId: crypto.randomUUID() },
                inputDigest: computeActionInputApprovalDigestV1(shared.consumer.actionId, { credentialRef: selection }) },
            readCurrentPresence: async () => ({
                initiatorPresence: { state: 'known', machineIds: new Set([broker.id]) },
                brokerPresence: { state: 'known', machineIds: new Set([broker.id]) },
            }),
            nowMs: Date.now(), grantId: crypto.randomUUID(),
            signingKey: { keyId: 'test-home', secretKey: routeGrantKeyFixture().secretKey },
        });

        expect(await listOptions()).toEqual([]);
        expect(await open()).toMatchObject({ ok: false, reasonCode: 'resource_forbidden' });
        await expect(inTx(tx => setTeamCredentialAudienceInTx(tx, {
            actorAccountId, authentication: shared.input.authentication,
            input: { resourceId: shared.resource.id, expectedRevision: shared.resource.revision,
                allMembersAllowedRoutes: ['brokered'], groupGrants: [], memberGrants: [] },
        }))).resolves.toMatchObject({ ok: true });

        const application = {
            agentTargetKey: 'agent:happier.agent.codex/codex',
            implementationIdentity: { pluginId: 'happier.provider.openai', localId: 'openai' },
            endpointTemplateId: 'responses', protocol: 'openai-responses',
        } as const;
        const readDiscovery = (options: { applications?: readonly [typeof application] }) => inTx(tx =>
            readTeamCredentialDiscoveryInTx(tx, {
                actorAccountId, authentication: shared.input.authentication, teamIds: [shared.team.id], ...options,
            }));
        await expect.soft(readDiscovery({})).resolves.toMatchObject({ ok: true, page: { resources: [] } });
        await expect.soft(readDiscovery({ applications: [application] })).resolves.toMatchObject({
            ok: true, page: { resources: [] },
        });
        expect.soft(await listOptions()).toEqual([expect.objectContaining({ value: selection })]);
        expect(await open()).toMatchObject({ ok: true, authority: { payload: {
            teamId: shared.team.id, resourceId: shared.resource.id,
            initiator: { accountId: actorAccountId }, target: { custodianAccountId: actorAccountId },
        } } });
    });

    it('checks requester and purpose before probing and refuses a source disconnected during the probe', async () => {
        const shared = await createTeamDirectActionMaterialFixture({ deliveryMode: 'brokered' });
        if (!shared.broker) throw new Error('Missing fixture broker');
        const broker = shared.broker;
        const pool = await db.machinePool.create({ data: {
            id: crypto.randomUUID(), accountId: shared.custodian.id, name: 'Action broker Pool',
            members: { create: [{ machineId: broker.id, priorityTier: 0, enabled: true }] },
        } });
        const updateResource = (patch: Parameters<typeof updateTeamCredentialResourceInTx>[1]['patch']) =>
            inTx(tx => updateTeamCredentialResourceInTx(tx, { actorAccountId: shared.custodian.id,
                authentication: { authenticationAuthority: 'present_user', authenticationEvidence: [] }, patch }));
        const placed = await updateResource({ resourceId: shared.resource.id, expectedRevision: shared.resource.revision,
            brokerPlacement: { kind: 'machine_pool', poolId: pool.id } });
        if (!placed.ok) throw new Error(`Fixture Pool placement refused: ${placed.error}`);

        const readCurrentPresence = vi.fn(async () => ({
            initiatorPresence: { state: 'known' as const, machineIds: new Set([shared.machine.id]) },
            brokerPresence: { state: 'known' as const, machineIds: new Set([broker.id]) },
        }));
        const readPoolSourceEligibility = vi.fn(async () => ({
            eligibleMachineIds: new Set<string>(),
            reasons: new Map([[broker.id, 'connected_service_credential_reconnect_required']]),
        }));
        const openInput = { actorAccountId: shared.recipient.id, rootActionId: shared.consumer.actionId,
            initiatorInstallation: { accountId: shared.recipient.id, installationId: shared.input.actionAdmission.installationId },
            authentication: readSessionAccessAuthenticationFromRequest({ authAuthority: 'present_user', authTokenAuthenticationEvidence: [] }),
            request: { v: 3 as const, resourceId: shared.resource.id, initiatorMachineId: shared.machine.id,
                consumer: shared.consumer, inputDigest: computeActionInputApprovalDigestV1(shared.consumer.actionId, {}) },
            readCurrentPresence, readPoolSourceEligibility, nowMs: Date.now(), grantId: crypto.randomUUID(),
            signingKey: { keyId: 'test-home', secretKey: routeGrantKeyFixture().secretKey } };
        expect(await openTeamCredentialActionBroker(openInput))
            .toEqual({ ok: false, reasonCode: 'connected_service_credential_reconnect_required' });
        expect(readPoolSourceEligibility).toHaveBeenCalledOnce();
        readPoolSourceEligibility.mockClear();
        readCurrentPresence.mockClear();

        const ungranted = await db.account.create({ data: { encryptionMode: 'plain' } });
        await db.teamMembership.create({ data: { teamId: shared.team.id, accountId: ungranted.id, role: 'member' } });
        expect.soft(await openTeamCredentialActionBroker({ ...openInput, actorAccountId: ungranted.id }))
            .toEqual({ ok: false, reasonCode: 'resource_forbidden' });
        expect.soft(readCurrentPresence).not.toHaveBeenCalled();
        expect.soft(readPoolSourceEligibility).not.toHaveBeenCalled();

        const undeclaredPurpose = { ...shared.consumer, purpose: { ...shared.consumer.purpose, purpose: 'undeclared-purpose' } };
        expect.soft(await openTeamCredentialActionBroker({ ...openInput, request: {
            ...openInput.request, consumer: undeclaredPurpose,
        } })).toEqual({ ok: false, reasonCode: 'purpose_not_declared' });
        expect.soft(readCurrentPresence).not.toHaveBeenCalled();
        expect.soft(readPoolSourceEligibility).not.toHaveBeenCalled();

        const result = await openTeamCredentialActionBroker({ ...openInput,
            readPoolSourceEligibility: async () => {
                expect(await shared.disconnectPrimary()).toEqual({ status: 'deleted' });
                return { eligibleMachineIds: new Set([broker.id]), reasons: new Map() };
            },
        });
        expect(result).toEqual({ ok: false, reasonCode: 'resource_unavailable' });
    });

    it.each(['member', 'sharer'] as const)('continues an admitted deployment after withdrawal for the %s while refusing new opens and cross-Team resources', async requesterKind => {
        const shared = await createTeamDirectActionMaterialFixture({
            manifest: PluginManifestV2Schema.parse(railwayManifest),
            actionId: 'deploy', servicePluginId: 'happier.machine.railway', serviceId: 'railway-account',
            deliveryMode: 'brokered',
        });
        if (!shared.broker) throw new Error('Missing fixture broker');
        const broker = shared.broker;
        const sharerIsRequester = requesterKind === 'sharer';
        const requester = sharerIsRequester ? shared.custodian : shared.recipient;
        const controller = sharerIsRequester ? broker : shared.machine;
        if (sharerIsRequester) {
            await db.accountPluginIntent.create({ data: {
                accountId: requester.id, pluginId: railwayManifest.id, enabled: true, writableCollections: [],
                desiredVersion: null, releaseLessDeclaration: createReleaseLessDeclarationV1(PluginManifestV2Schema.parse(railwayManifest)),
            } });
            const membership = await db.teamMembership.findUniqueOrThrow({
                where: { teamId_accountId: { teamId: shared.team.id, accountId: requester.id } },
                select: { id: true },
            });
            await expect(inTx(tx => setTeamCredentialAudienceInTx(tx, {
                actorAccountId: requester.id, authentication: shared.input.authentication,
                input: { resourceId: shared.resource.id, expectedRevision: shared.resource.revision,
                    allMembersAllowedRoutes: null, groupGrants: [],
                    memberGrants: [{ teamMembershipId: membership.id, allowedRoutes: ['brokered'] }] },
            }))).resolves.toMatchObject({ ok: true });
        }
        const keys = routeGrantKeyFixture();
        const signingKey = { keyId: 'test-home', secretKey: keys.secretKey };
        const readCurrentPresence = async () => {
            const presence = async (accountId: string, machineId: string) => await getMachineDaemonPresenceInventory({
                accountId, machineIds: [machineId], io: { in: () => ({ fetchSockets: async () => [
                    { data: { clientType: 'machine-scoped', userId: accountId, machineId } },
                ] }) },
            });
            return { initiatorPresence: await presence(requester.id, controller.id),
                brokerPresence: await presence(shared.custodian.id, broker.id) };
        };
        const teamSource = await db.projectSource.create({ data: {
            name: 'Team deploy source',
            owner: { kind: 'team', teamId: shared.team.id },
            createdByAccountId: shared.custodian.id,
            audience: [],
            attachments: [],
        } });
        const createEnvArtifact = async (accountId: string) => {
            const id = crypto.randomUUID();
            await db.artifact.create({ data: { id, accountId, header: new Uint8Array([1]), body: new Uint8Array([1]),
                dataEncryptionKey: new Uint8Array([1]) } });
            return id;
        };
        const teamEnv = await db.deploymentEnvironment.create({ data: {
            projectSourceId: teamSource.id,
            createdByAccountId: requester.id,
            controllerMachineId: controller.id,
            protection: 'nonProduction',
            purpose: 'standard',
            deployerMode: 'managers',
            contentArtifactId: await createEnvArtifact(requester.id),
            contentHeaderVersion: 1,
            contentBodyVersion: 1,
        } });
        const selectedResourceRow = await db.teamCredentialResource.findUniqueOrThrow({ where: { id: shared.resource.id } });
        const unselectedResource = await db.teamCredentialResource.create({ data: {
            teamId: shared.team.id,
            custodianAccountId: shared.custodian.id,
            displayName: 'Unselected same-Team same-service credential',
            sourceBindingJson: selectedResourceRow.sourceBindingJson,
            disclosureCeiling: selectedResourceRow.disclosureCeiling,
            sessionUsePolicy: selectedResourceRow.sessionUsePolicy,
            brokerMachineId: selectedResourceRow.brokerMachineId,
            allMembersDeliveryMode: sharerIsRequester ? null : 'brokered',
            enabled: true,
        } });
        const otherTeam = await db.team.create({ data: { name: 'Other team' } });
        const otherSource = await db.projectSource.create({ data: {
            name: 'Other team source',
            owner: { kind: 'team', teamId: otherTeam.id },
            createdByAccountId: shared.custodian.id,
            audience: [],
            attachments: [],
        } });
        const otherEnv = await db.deploymentEnvironment.create({ data: {
            projectSourceId: otherSource.id,
            createdByAccountId: shared.custodian.id,
            controllerMachineId: controller.id,
            protection: 'nonProduction',
            purpose: 'standard',
            deployerMode: 'managers',
            contentArtifactId: await createEnvArtifact(shared.custodian.id),
            contentHeaderVersion: 1,
            contentBodyVersion: 1,
        } });
        await expect(inTx(tx => upsertTeamCredentialUsageLimitInTx(tx, {
            actorAccountId: shared.custodian.id, authentication: shared.input.authentication,
            body: { resourceId: shared.resource.id, expectedRevision: selectedResourceRow.revision, limit: {
                subjectKind: 'team_member', subjectId: requester.id, period: 'day', metric: 'inference_requests',
                maximum: '2', enabled: true,
            } },
        }))).resolves.toMatchObject({ ok: true });

        const deploymentId = crypto.randomUUID();
        const baseOpen = { actorAccountId: requester.id, rootActionId: DEPLOYMENT_DEPLOY_ACTION_ID_V1,
            admittedReviewedChildActionId: shared.consumer.actionId,
            initiatorInstallation: { accountId: requester.id, installationId: shared.input.actionAdmission.installationId },
            authentication: readSessionAccessAuthenticationFromRequest({ authAuthority: 'present_user', authTokenAuthenticationEvidence: [] }),
            request: { v: 3 as const, resourceId: shared.resource.id, initiatorMachineId: controller.id,
                consumer: shared.consumer, inputDigest: computeActionInputApprovalDigestV1(shared.consumer.actionId, {}) },
            readCurrentPresence, nowMs: Date.now(), signingKey };
        // Before Team withdrawal, a current Team member WITHOUT a grant to this resource MUST be refused even with an active acceptedDeployment.
        const ungrantedMember = await db.account.create({ data: { encryptionMode: 'plain' } });
        await db.teamMembership.create({ data: { teamId: shared.team.id, accountId: ungrantedMember.id, role: 'member' } });
        expect(await openTeamCredentialActionBroker({ ...baseOpen, actorAccountId: ungrantedMember.id,
            grantId: crypto.randomUUID(),
            acceptedDeployment: { deploymentId, environmentId: teamEnv.id } }))
            .toMatchObject({ ok: false, reasonCode: 'resource_forbidden' });
        // Before Team withdrawal, the admitted deployment opens and consumes its exact selected credential.
        const effect = { deploymentId, environmentId: teamEnv.id, reviewedChildRole: 'deploy' };
        const initialOpen = await openTeamCredentialActionBroker({ ...baseOpen, grantId: crypto.randomUUID(),
            acceptedDeployment: effect });
        expect(initialOpen).toMatchObject({ ok: true });
        if (!initialOpen.ok) throw new Error('Initial deployment open failed');
        const consume = (authority: typeof initialOpen.authority) => admitTeamCredentialActionBrokerRequest({
            authenticatedBrokerAccountId: shared.custodian.id,
            request: { v: 3, authority },
            verifyAuthority: candidate => verifyProviderBrokerActionRouteGrantSignatureV3({ authority: candidate,
                trustRoots: [{ keyId: signingKey.keyId, publicKey: Buffer.from(keys.publicKey).toString('base64url'), expiresAt: null }],
                nowMs: Date.now() }),
        });
        expect(await consume(initialOpen.authority)).toEqual({ ok: true });
        const nextEffect = { ...baseOpen, request: { ...baseOpen.request,
            consumer: { ...shared.consumer, operationId: crypto.randomUUID() } } };
        const observation = { ...effect, reviewedChildRole: 'observe' };
        expect(await openTeamCredentialActionBroker({ ...nextEffect, grantId: crypto.randomUUID(),
            acceptedDeployment: observation })).toMatchObject({ ok: false });

        const observeActionId = formatQualifiedPluginActionId({ pluginId: railwayManifest.id, localId: 'observe' });
        const observeOpen = { ...baseOpen, admittedReviewedChildActionId: observeActionId,
            request: { ...baseOpen.request, inputDigest: computeActionInputApprovalDigestV1(observeActionId, {}),
                consumer: { ...shared.consumer, actionId: observeActionId,
                    purpose: { ...shared.purpose, consumer: { ...shared.purpose.consumer, localId: 'observe' } } } } };
        const firstPoll = await openTeamCredentialActionBroker({ ...observeOpen, grantId: crypto.randomUUID(),
            acceptedDeployment: observation });
        expect.soft(firstPoll).toMatchObject({ ok: true });
        if (firstPoll.ok) await expect(consume(firstPoll.authority)).resolves.toEqual({ ok: true });

        // Withdraw the requester's grant. A sharer stays a Team member to keep the broker source available.
        if (sharerIsRequester) {
            await db.teamCredentialMemberGrant.deleteMany({ where: { resourceId: shared.resource.id } });
        } else {
            await db.teamMembership.deleteMany({ where: { teamId: shared.team.id, accountId: requester.id } });
        }
        // Ordinary new open without an active admitted deployment is refused.
        expect(await openTeamCredentialActionBroker({ ...baseOpen, grantId: crypto.randomUUID() }))
            .toMatchObject({ ok: false, reasonCode: 'resource_forbidden' });
        // Cross-Team admitted deployment cannot borrow this Team's credential.
        expect(await openTeamCredentialActionBroker({ ...baseOpen, grantId: crypto.randomUUID(),
            acceptedDeployment: { deploymentId, environmentId: otherEnv.id } }))
            .toMatchObject({ ok: false, reasonCode: 'resource_forbidden' });
        // Same-Team, same-service, enabled & brokered, effective custodian — but unselected resourceId — MUST be refused.
        expect(await openTeamCredentialActionBroker({ ...baseOpen, grantId: crypto.randomUUID(),
            request: { ...baseOpen.request, resourceId: unselectedResource.id },
            acceptedDeployment: { deploymentId, environmentId: teamEnv.id } }))
            .toMatchObject({ ok: false, reasonCode: 'resource_forbidden' });
        // The accepted deployment can finish with the same credential and a fresh signed use.
        const continued = await openTeamCredentialActionBroker({ ...nextEffect, grantId: crypto.randomUUID(),
            acceptedDeployment: effect });
        if (!continued.ok) throw new Error(continued.reasonCode);
        await expect(consume(continued.authority)).resolves.toEqual({ ok: true });
        for (const [usedRequest, authority] of [[baseOpen, initialOpen.authority], [nextEffect, continued.authority]] as const) {
            await expect(consume(authority)).resolves.toEqual({ ok: false, reasonCode: 'operation_not_current' });
            await expect(openTeamCredentialActionBroker({ ...usedRequest, grantId: crypto.randomUUID(),
                acceptedDeployment: effect })).resolves.toEqual({ ok: false, reasonCode: 'operation_not_current' });
        }
        const freshEffect = { ...baseOpen.request, consumer: { ...shared.consumer, operationId: crypto.randomUUID() } };
        await expect(openTeamCredentialActionBroker({ ...baseOpen, request: freshEffect, grantId: crypto.randomUUID(),
            acceptedDeployment: effect })).resolves.toMatchObject({ ok: false, reasonCode: 'team_credential_usage_limit' });
        // The cap is exhausted. An admitted observation can still open without a charge.
        const admitted = await openTeamCredentialActionBroker({ ...observeOpen, grantId: crypto.randomUUID(),
            acceptedDeployment: observation });
        if (!admitted.ok) throw new Error(admitted.reasonCode);
        await expect(consume(admitted.authority)).resolves.toEqual({ ok: true });
        expect(await db.usageEvent.findMany({
            where: { teamCredentialResourceId: shared.resource.id }, select: { requestCount: true },
        })).toEqual([{ requestCount: 1 }, { requestCount: 1 }]);
        // Disabling the resource itself still stops further broker opens.
        await db.teamCredentialResource.update({ where: { id: shared.resource.id }, data: { enabled: false } });
        expect(await openTeamCredentialActionBroker({ ...baseOpen, grantId: crypto.randomUUID(),
            acceptedDeployment: { deploymentId, environmentId: teamEnv.id } }))
            .toMatchObject({ ok: false });
    });
});
