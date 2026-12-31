import { readRestrictedDeploymentTeamPickerV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import {
    formatBrokerQuotaFreshnessHeader, PROVIDER_BROKER_QUOTA_FRESHNESS_HEADER,
    ProviderBrokerQuotaOpenRequestV4Schema, ProviderBrokerQuotaOpenResponseV4Schema,
    ProviderBrokerQuotaAdmissionV4Schema, ProviderBrokerQuotaAdmissionResponseV4Schema,
} from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { admitTeamCredentialQuotaRead, openTeamCredentialQuotaBroker } from './quotaBrokerAdmission';
import { ProviderBrokerActionOpenRequestV3Schema, ProviderBrokerActionOpenResponseV3Schema, ProviderBrokerActionAdmissionV3Schema, ProviderBrokerActionAdmissionResponseV3Schema } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { openTeamCredentialActionBroker, admitTeamCredentialActionBrokerRequest } from './actionBrokerAdmission';
import { verifyProviderBrokerActionRouteGrantSignatureV3, verifyProviderBrokerQuotaRouteGrantSignatureV4 } from '@/app/machines/peer/mediation/signProviderBrokerRouteGrantV1';
import { ProviderBrokerWatcherOpenRequestV1Schema, ProviderBrokerWatcherOpenResponseV1Schema, ProviderBrokerWatcherRefreshRequestV1Schema, ProviderBrokerWatcherRefreshResponseV1Schema } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { PROVIDER_BROKER_OPEN_HTTP_PATH_V1, PROVIDER_BROKER_MODEL_CATALOG_AUTHORIZE_HTTP_PATH_V1, PROVIDER_BROKER_REQUEST_ADMISSION_HTTP_PATH_V1, ProviderBrokerOpenRequestV1Schema, ProviderBrokerModelCatalogAuthorizationV1Schema, ProviderBrokerModelCatalogAuthorizationResponseV1Schema, ProviderBrokerOpenResponseV1Schema, ProviderBrokerRequestAdmissionV1Schema, ProviderBrokerRequestAdmissionResponseV1Schema } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { TEAM_CREDENTIAL_EXTERNAL_PROVIDER_ADMISSION_HTTP_PATH_V1, TEAM_CREDENTIAL_EXTERNAL_PROVIDER_TERMINAL_USAGE_HTTP_PATH_V1, TEAM_CREDENTIAL_RESOURCE_TEST_ADMISSION_HTTP_PATH_V1, TeamCredentialExternalProviderAdmissionResponseV1Schema, TeamCredentialExternalProviderAdmissionV1Schema, TeamCredentialExternalProviderTerminalUsageResponseV1Schema, TeamCredentialExternalProviderTerminalUsageV1Schema, TeamCredentialExternalProviderModelCatalogAuthorizationV1Schema, TeamCredentialResourceTestAdmissionResponseV1Schema, TeamCredentialResourceTestAdmissionV1Schema } from '@happier-dev/protocol/teams/credentials/externalProviderApiV1';

import { z } from 'zod/mini';
import type { Fastify } from '@/app/api/types';
import { getMachineDaemonPresenceInventory } from '@/app/machines/machineDaemonPresence';
import { resolvePeerMediationGrantSigningConfig } from '@/app/machines/peer/mediation/mintDirectRouteGrantV1';
import { verifyProviderBrokerRouteGrantSignatureV1 } from '@/app/machines/peer/mediation/signProviderBrokerRouteGrantV1';
import { readSessionAccessAuthenticationFromRequest, type SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { inTx } from '@/storage/inTx';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { createExecutionRunBrokerCurrentnessResolver } from './executionRunBrokerAuthorityResolver';
import { createTeamCredentialPoolSourceEligibilityReader } from './poolSourceEligibility';
import {
    admitTeamCredentialProviderBrokerRequest,
    authorizeTeamCredentialProviderModelCatalog,
    createTeamCredentialBrokerPresenceReader,
    openRunnerTeamCredentialProviderBroker,
    openTeamCredentialProviderBroker,
    type TeamCredentialProviderBrokerOpenInput,
} from './providerBrokerAdmission';
import {
    admitTeamCredentialExternalProviderRequestInTx,
    authorizeTeamCredentialExternalProviderModelCatalogInTx,
    recordTeamCredentialExternalProviderTerminalUsageInTx,
} from './externalProviderBrokerAdmission';
import { admitTeamCredentialResourceTestRequestInTx } from './resourceTestBrokerAdmission';
import { readRequestHomeEnv } from '@/app/home/settings/requestHomeEnv';
import {
    PROVIDER_BROKER_ACCOUNT_OPEN_HTTP_PATH_V2, PROVIDER_BROKER_ACCOUNT_ADMIT_HTTP_PATH_V2,
    ProviderBrokerAccountOpenRequestV2Schema, ProviderBrokerAccountOpenResponseV2Schema,
    ProviderBrokerAccountAdmissionV2Schema, ProviderBrokerAccountAdmissionResponseV2Schema,
} from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { openAccountConnectionProviderBroker, admitAccountConnectionProviderBroker } from '@/app/providers/providerBrokerAdmission';
import { verifyProviderBrokerRouteGrantSignatureV2 } from '@/app/machines/peer/mediation/signProviderBrokerRouteGrantV1';
import { readProvidersFeatureEnv } from '@/app/features/catalog/readFeatureEnv';
import { admitResponse } from '@/app/api/utils/enableSchemaValidation';
import { reportBrokerAdmissionFailure } from '@/app/providers/brokerRefusalDiagnostic';
import { PluginInstallationPublisherProofError, verifyPluginInstallationPublisherHeader } from '@/app/plugins/installations/publisherProof';
import { openTeamCredentialWatcherBroker, refreshTeamCredentialWatcherBroker } from './providerBrokerWatcherOpen';
import { projectTeamCredentialSourceCatalogQuery } from './providerModelProjection';
import { registerGitHubChannelRepositoryCredentialRoute } from './githubChannelRepositoryCredentialRoute';

export function registerTeamCredentialProviderBrokerRoutes(app: Fastify, personalApp: Fastify = app, env: NodeJS.ProcessEnv = process.env): void {
    registerGitHubChannelRepositoryCredentialRoute(personalApp, env);
    const resolveExecutionRunCurrentness = createExecutionRunBrokerCurrentnessResolver({
        app,
        resolveServerIdentityId: () => getOrCreateServerIdentityId(process.env),
        createNonce: () => crypto.randomUUID(),
    });
    const readAccountConnectionPresence: Parameters<typeof openAccountConnectionProviderBroker>[0]['readCurrentPresence'] = async input => {
        if (input.initiatorAccountId === input.targetAccountId) {
            const presence = await getMachineDaemonPresenceInventory({ accountId: input.targetAccountId, io: app.machineDaemonPresence,
                machineIds: [input.initiatorMachineId, input.targetMachineId] });
            return { initiatorPresence: presence, targetPresence: presence };
        }
        const [initiatorPresence, targetPresence] = await Promise.all([
            getMachineDaemonPresenceInventory({ accountId: input.initiatorAccountId, io: app.machineDaemonPresence,
                machineIds: [input.initiatorMachineId] }),
            getMachineDaemonPresenceInventory({ accountId: input.targetAccountId, io: app.machineDaemonPresence,
                machineIds: [input.targetMachineId] }),
        ]);
        return { initiatorPresence, targetPresence };
    };
    personalApp.post(PROVIDER_BROKER_ACCOUNT_OPEN_HTTP_PATH_V2, {
        preHandler: app.authenticate, attachValidation: true,
        config: { restrictedCredentialBinding: { scope: 'session', session: 'body.consumer.sessionId', machine: 'body.initiatorMachineId' } },
        schema: { body: ProviderBrokerAccountOpenRequestV2Schema, response: {
            200: ProviderBrokerAccountOpenResponseV2Schema, 400: ProviderBrokerAccountOpenResponseV2Schema,
        } },
    }, async (request, reply) => {
        const parsed = ProviderBrokerAccountOpenRequestV2Schema.safeParse(request.body);
        if (!parsed.success) return reply.code(400).send({ ok: false, reasonCode: 'invalid_request' });
        const env = await readRequestHomeEnv(request);
        if (!readProvidersFeatureEnv(env).enabled) return reply.send(reportBrokerAdmissionFailure('account_open',
            { ok: false, reasonCode: 'resource_unavailable', refusalReason: 'providers_disabled' }));
        const signing = resolvePeerMediationGrantSigningConfig(env);
        if (!signing.ok) return reply.send(reportBrokerAdmissionFailure('account_open',
            { ok: false, reasonCode: 'update_required', refusalReason: signing.reasonCode }));
        // Restricted Runner credentials have a different activation/selection
        // authority. They cannot impersonate an ordinary Account connection.
        if (request.sessionRuntimePrincipal) return reply.send(reportBrokerAdmissionFailure('account_open',
            { ok: false, reasonCode: 'update_required', refusalReason: 'restricted_runner_principal' }));
        const result = await openAccountConnectionProviderBroker({
            actorAccountId: request.userId, homeId: await getOrCreateServerIdentityId(process.env),
            readCurrentPresence: readAccountConnectionPresence,
            request: parsed.data, tokenEpoch: readSessionAccessAuthenticationFromRequest(request).tokenEpoch,
            nowMs: Date.now(), grantId: crypto.randomUUID(),
            signingKey: { keyId: signing.keyId, secretKey: signing.secretKey }, resolveExecutionRunCurrentness,
            verifyRefreshAuthority: authority => verifyProviderBrokerRouteGrantSignatureV2({
                authority, signingCapability: signing.capability, nowMs: Date.now(),
            }),
        });
        return reply.send(ProviderBrokerAccountOpenResponseV2Schema.parse(result));
    });
    personalApp.post(PROVIDER_BROKER_ACCOUNT_ADMIT_HTTP_PATH_V2, {
        preHandler: app.authenticate, attachValidation: true,
        schema: { body: ProviderBrokerAccountAdmissionV2Schema, response: {
            200: ProviderBrokerAccountAdmissionResponseV2Schema, 400: ProviderBrokerAccountAdmissionResponseV2Schema,
        } },
    }, async (request, reply) => {
        const parsed = ProviderBrokerAccountAdmissionV2Schema.safeParse(request.body);
        if (!parsed.success) return reply.code(400).send({ ok: false, reasonCode: 'invalid_request' });
        const env = await readRequestHomeEnv(request);
        if (!readProvidersFeatureEnv(env).enabled) return reply.send(reportBrokerAdmissionFailure('account_admit',
            { ok: false, reasonCode: 'resource_unavailable', refusalReason: 'providers_disabled' }));
        const signing = resolvePeerMediationGrantSigningConfig(env);
        if (!signing.ok) return reply.send(reportBrokerAdmissionFailure('account_admit',
            { ok: false, reasonCode: 'update_required', refusalReason: signing.reasonCode }));
        const result = await admitAccountConnectionProviderBroker({
            actorAccountId: request.userId, homeId: await getOrCreateServerIdentityId(process.env),
            readCurrentPresence: readAccountConnectionPresence,
            request: parsed.data, resolveExecutionRunCurrentness,
            verifyAuthority: authority => verifyProviderBrokerRouteGrantSignatureV2({
                authority, signingCapability: signing.capability, nowMs: Date.now(),
            }),
        });
        return reply.send(ProviderBrokerAccountAdmissionResponseV2Schema.parse(result));
    });
    const modelCatalogAuthorizationSchema = z.union([ProviderBrokerModelCatalogAuthorizationV1Schema,
        TeamCredentialExternalProviderModelCatalogAuthorizationV1Schema]);
    app.post(PROVIDER_BROKER_MODEL_CATALOG_AUTHORIZE_HTTP_PATH_V1, {
        preHandler: app.authenticate,
        attachValidation: true,
        schema: {
            body: modelCatalogAuthorizationSchema,
            response: {
                200: ProviderBrokerModelCatalogAuthorizationResponseV1Schema,
                400: ProviderBrokerModelCatalogAuthorizationResponseV1Schema,
            },
        },
    }, async (request, reply) => {
        const requestHomeEnv = await readRequestHomeEnv(request);
        const parsed = modelCatalogAuthorizationSchema.safeParse(request.body);
        if (!parsed.success) return reply.code(400).send({ ok: false, reasonCode: 'invalid_request' });
        const external = TeamCredentialExternalProviderModelCatalogAuthorizationV1Schema.safeParse(parsed.data);
        if (external.success) {
            const result = await inTx(tx => authorizeTeamCredentialExternalProviderModelCatalogInTx(tx, {
                authenticatedBrokerAccountId: request.userId,
                request: external.data,
                observedAt: new Date(),
            }), { isolationLevel: "Serializable" /* External model disclosure composes key authority, entitlement and resource currentness. */ });
            return reply.send(admitResponse(ProviderBrokerModelCatalogAuthorizationResponseV1Schema, result));
        }
        const broker = ProviderBrokerModelCatalogAuthorizationV1Schema.parse(parsed.data);
        const signing = resolvePeerMediationGrantSigningConfig(requestHomeEnv);
        if (!signing.ok) return reply.send(reportBrokerAdmissionFailure('catalog',
            { ok: false, reasonCode: 'update_required', refusalReason: signing.reasonCode }));
        const result = await authorizeTeamCredentialProviderModelCatalog({
            authenticatedBrokerAccountId: request.userId,
            authority: broker.authority,
            ...('expectedResourceRevision' in broker
                ? { expectedResourceRevision: broker.expectedResourceRevision }
                : { includeRequestPolicy: broker.includeRequestPolicy }),
            verifyAuthority: authority => verifyProviderBrokerRouteGrantSignatureV1({
                authority,
                signingCapability: signing.capability,
                nowMs: Date.now(),
            }),
        });
        return reply.send(admitResponse(ProviderBrokerModelCatalogAuthorizationResponseV1Schema, result));
    });
    app.post(TEAM_CREDENTIAL_RESOURCE_TEST_ADMISSION_HTTP_PATH_V1, {
        preHandler: app.authenticate,
        attachValidation: true,
        schema: {
            body: TeamCredentialResourceTestAdmissionV1Schema,
            response: { 200: TeamCredentialResourceTestAdmissionResponseV1Schema, 400: TeamCredentialResourceTestAdmissionResponseV1Schema },
        },
    }, async (request, reply) => {
        const requestHomeEnv = await readRequestHomeEnv(request);
        const parsed = TeamCredentialResourceTestAdmissionV1Schema.safeParse(request.body);
        if (!parsed.success) return reply.code(400).send({ ok: false, reasonCode: 'invalid_request' });
        const relaySigning = resolvePeerMediationGrantSigningConfig(requestHomeEnv);
        if (!relaySigning.ok) return reply.send(reportBrokerAdmissionFailure('resource_test',
            { ok: false, reasonCode: 'invalid_request', refusalReason: relaySigning.reasonCode }));
        const result = await inTx(tx => admitTeamCredentialResourceTestRequestInTx(tx, {
            authenticatedBrokerAccountId: request.userId,
            request: parsed.data,
            observedAt: new Date(),
            relayAuthorizationTrustRoots: [{
                keyId: relaySigning.capability.keyId,
                publicKeyBase64Url: relaySigning.capability.publicKey,
                expiresAt: relaySigning.capability.expiresAt,
            }],
        }), { isolationLevel: "ReadCommitted" /* Admission reads recorded period spend; in-flight requests may overlap. */ });
        return reply.send(admitResponse(TeamCredentialResourceTestAdmissionResponseV1Schema, result));
    });
    app.post(TEAM_CREDENTIAL_EXTERNAL_PROVIDER_ADMISSION_HTTP_PATH_V1, {
        preHandler: app.authenticate,
        attachValidation: true,
        schema: {
            body: TeamCredentialExternalProviderAdmissionV1Schema,
            response: { 200: TeamCredentialExternalProviderAdmissionResponseV1Schema, 400: TeamCredentialExternalProviderAdmissionResponseV1Schema },
        },
    }, async (request, reply) => {
        const parsed = TeamCredentialExternalProviderAdmissionV1Schema.safeParse(request.body);
        if (!parsed.success) return reply.code(400).send({ ok: false, reasonCode: 'invalid_request' });
        const result = await inTx(tx => admitTeamCredentialExternalProviderRequestInTx(tx, {
            authenticatedBrokerAccountId: request.userId,
            request: parsed.data,
            observedAt: new Date(),
        }), { isolationLevel: "ReadCommitted" /* Admission reads recorded period spend; in-flight requests may overlap. */ });
        return reply.send(admitResponse(TeamCredentialExternalProviderAdmissionResponseV1Schema, result));
    });
    app.post(TEAM_CREDENTIAL_EXTERNAL_PROVIDER_TERMINAL_USAGE_HTTP_PATH_V1, {
        preHandler: app.authenticate,
        attachValidation: true,
        schema: {
            body: TeamCredentialExternalProviderTerminalUsageV1Schema,
            response: {
                200: TeamCredentialExternalProviderTerminalUsageResponseV1Schema,
                400: TeamCredentialExternalProviderTerminalUsageResponseV1Schema,
            },
        },
    }, async (request, reply) => {
        const parsed = TeamCredentialExternalProviderTerminalUsageV1Schema.safeParse(request.body);
        if (!parsed.success) return reply.code(400).send({ ok: false, reasonCode: 'invalid_request' });
        const result = await inTx(tx => recordTeamCredentialExternalProviderTerminalUsageInTx(tx, {
            authenticatedBrokerAccountId: request.userId,
            request: parsed.data,
        }), { isolationLevel: "Serializable" /* Terminal observation replay remains in its existing write family. */ });
        return reply.send(admitResponse(TeamCredentialExternalProviderTerminalUsageResponseV1Schema, result));
    });
    const brokerOpenSchema = z.union([ProviderBrokerQuotaOpenRequestV4Schema, ProviderBrokerOpenRequestV1Schema, ProviderBrokerActionOpenRequestV3Schema, ProviderBrokerWatcherOpenRequestV1Schema, ProviderBrokerWatcherRefreshRequestV1Schema]);
    const brokerOpenResponseSchema = z.union([ProviderBrokerQuotaOpenResponseV4Schema, ProviderBrokerOpenResponseV1Schema, ProviderBrokerActionOpenResponseV3Schema, ProviderBrokerWatcherOpenResponseV1Schema, ProviderBrokerWatcherRefreshResponseV1Schema]);
    const brokerAdmissionSchema = z.union([ProviderBrokerRequestAdmissionV1Schema, ProviderBrokerActionAdmissionV3Schema, ProviderBrokerQuotaAdmissionV4Schema]);
    const brokerAdmissionResponseSchema = z.union([ProviderBrokerRequestAdmissionResponseV1Schema, ProviderBrokerActionAdmissionResponseV3Schema, ProviderBrokerQuotaAdmissionResponseV4Schema]);
    app.post(PROVIDER_BROKER_OPEN_HTTP_PATH_V1, {
        preHandler: app.authenticate,
        config: {
            restrictedCredentialBinding: {
                scope: 'session',
                session: 'body.consumer.sessionId',
                machine: 'body.initiatorMachineId',
            },
        },
        attachValidation: true,
        schema: {
            body: brokerOpenSchema,
            response: { 200: brokerOpenResponseSchema, 400: brokerOpenResponseSchema, 403: brokerOpenResponseSchema },
        },
    }, async (request, reply) => {
        const requestHomeEnv = await readRequestHomeEnv(request);
        const parsed = brokerOpenSchema.safeParse(request.body);
        if (!parsed.success) {
            return reply.code(400).send({ ok: false, reasonCode: 'invalid_request' });
        }
        const signing = resolvePeerMediationGrantSigningConfig(requestHomeEnv);
        const sessionRuntimePrincipal = request.sessionRuntimePrincipal;
        const openRequest = parsed.data;
        const readCurrentPresence = createTeamCredentialBrokerPresenceReader(app.machineDaemonPresence);
        const eligibilityAbort = new AbortController();
        const abortEligibility = () => eligibilityAbort.abort(new Error('broker_open_client_closed'));
        request.raw.once('aborted', abortEligibility);
        reply.raw.once('close', abortEligibility);
        try {
        if (openRequest.v === 4) {
            reply.header('Cache-Control', 'no-store');
            const action = request.externalActionQuotaBrokerAdmission;
            if (request.externalActionExecutionAuthorized && (!action
                || action.resourceId !== openRequest.resourceId || action.machineId !== openRequest.initiatorMachineId)) {
                return reply.send({ ok: false, reasonCode: 'resource_forbidden' });
            }
            const result = await openTeamCredentialQuotaBroker({
                actorAccountId: request.userId, request: openRequest, readCurrentPresence,
                nowMs: Date.now(), grantId: crypto.randomUUID(),
                ...(signing.ok ? { signingKey: { keyId: signing.keyId, secretKey: signing.secretKey } } : {}),
                signal: eligibilityAbort.signal,
            });
            const { freshness, ...response } = result;
            if (response.ok && freshness && request.headers[PROVIDER_BROKER_QUOTA_FRESHNESS_HEADER] === '1') {
                reply.header(PROVIDER_BROKER_QUOTA_FRESHNESS_HEADER, formatBrokerQuotaFreshnessHeader(freshness));
            }
            return reply.code(!response.ok && response.reasonCode === 'team_seat_required' ? 403 : 200)
                .send(admitResponse(ProviderBrokerQuotaOpenResponseV4Schema, response));
        }
        if (!signing.ok) return reply.send(reportBrokerAdmissionFailure('open',
            { ok: false, reasonCode: 'update_required', refusalReason: signing.reasonCode }));
        if ('scope' in openRequest) {
            reply.header('Cache-Control', 'no-store');
            const preview = 'preview' in openRequest ? openRequest.preview : undefined;
            const requesterOperation = openRequest.caller.requesterOperation;
            if (sessionRuntimePrincipal || request.externalActionExecutionAuthorized || (requesterOperation && !preview)) {
                return reply.send({ ok: false, reasonCode: 'resource_forbidden' });
            }
            let requesterAuthentication: SessionAccessAuthentication | undefined;
            const publisher = await verifyPluginInstallationPublisherHeader({
                accountId: request.userId, request, path: PROVIDER_BROKER_OPEN_HTTP_PATH_V1, required: true,
                ...(preview && requesterOperation ? {
                    requesterOperation,
                    previewCreate: { templateEnvironmentId: preview.environmentId, pullRequestId: preview.pullRequestId },
                    onVerifiedRequesterAuthentication: authentication => { requesterAuthentication = authentication; },
                } : {}),
            }).catch(error => {
                if (error instanceof PluginInstallationPublisherProofError) return null;
                throw error;
            });
            if (!publisher || publisher.machineId !== openRequest.initiatorMachineId
                || publisher.machineId !== openRequest.caller.materialization.machineId
                || (requesterOperation && !requesterAuthentication)) {
                return reply.send({ ok: false, reasonCode: 'resource_forbidden' });
            }
            const watcherAdmission = {
                actorAccountId: publisher.requesterOperation?.accountId ?? request.userId,
                authentication: requesterAuthentication ?? readSessionAccessAuthenticationFromRequest(request),
                admittedPreviewCreate: Boolean(preview && publisher.requesterOperation),
                publisherAccountId: request.userId,
                publisherInstallationId: publisher.installationId, serverIdentityId: await getOrCreateServerIdentityId(process.env),
                nowMs: Date.now(), grantId: crypto.randomUUID(),
                signingKey: { keyId: signing.keyId, secretKey: signing.secretKey }, signal: eligibilityAbort.signal,
            };
            if ('refreshAuthority' in openRequest) {
                const result = await refreshTeamCredentialWatcherBroker({
                    ...watcherAdmission, request: openRequest, signingCapability: signing.capability,
                });
                return reply.send(admitResponse(ProviderBrokerWatcherRefreshResponseV1Schema, result));
            }
            const result = await openTeamCredentialWatcherBroker({
                ...watcherAdmission, request: openRequest, readCurrentPresence,
                readPoolSourceEligibility: createTeamCredentialPoolSourceEligibilityReader(app.forwardRpcForUser),
            });
            return reply.send(admitResponse(ProviderBrokerWatcherOpenResponseV1Schema, result));
        }
        if (openRequest.v === 3) {
            const admission = request.externalActionActionBrokerAdmission;
            const binding = request.externalActionExecutionAuthorizationBinding;
            if (!binding || !admission || admission.resourceId !== openRequest.resourceId
                || admission.machineId !== openRequest.initiatorMachineId) {
                return reply.send({ ok: false, reasonCode: 'resource_forbidden' });
            }
            const teamPicker = readRestrictedDeploymentTeamPickerV1(binding);
            const result = await openTeamCredentialActionBroker({
                actorAccountId: request.userId, rootActionId: admission.rootActionId,
                initiatorInstallation: { accountId: binding.custodianAccountId, installationId: binding.installationId },
                admittedInvokedActionId: binding.contributedActionId,
                ...(admission.admittedReviewedChildActionId ? { admittedReviewedChildActionId: admission.admittedReviewedChildActionId } : {}),
                ...(admission.acceptedDeployment ? { acceptedDeployment: admission.acceptedDeployment } : {}),
                ...(teamPicker ? { teamPicker } : {}),
                authentication: readSessionAccessAuthenticationFromRequest(request), request: openRequest,
                readCurrentPresence, readPoolSourceEligibility: createTeamCredentialPoolSourceEligibilityReader(app.forwardRpcForUser),
                nowMs: Date.now(), grantId: crypto.randomUUID(),
                signingKey: { keyId: signing.keyId, secretKey: signing.secretKey }, signal: eligibilityAbort.signal,
            });
            return reply.send(admitResponse(ProviderBrokerActionOpenResponseV3Schema, result));
        }
        const attachedRun = openRequest.consumer.kind === 'execution_run' && openRequest.consumer.sessionId
            ? { sessionId: openRequest.consumer.sessionId, executionRunId: openRequest.consumer.executionRunId } : null;
        if (attachedRun && request.restrictedMachineSessionAdmission?.kind !== 'team_model') {
            return reply.send({ ok: false, reasonCode: 'resource_forbidden' });
        }
        const openInput: TeamCredentialProviderBrokerOpenInput = {
            actorAccountId: request.userId,
            authentication: readSessionAccessAuthenticationFromRequest(request),
            request: attachedRun ? { ...openRequest, consumer: { kind: 'execution_run', executionRunId: attachedRun.executionRunId } } : openRequest,
            ...(attachedRun ? { restrictedAttachedSessionId: attachedRun.sessionId } : {}),
            readCurrentPresence: sessionRuntimePrincipal
                ? createTeamCredentialBrokerPresenceReader(app.machineDaemonPresence, sessionRuntimePrincipal)
                : readCurrentPresence,
            nowMs: Date.now(),
            grantId: crypto.randomUUID(),
            signingKey: { keyId: signing.keyId, secretKey: signing.secretKey },
            verifyRefreshAuthority: authority => verifyProviderBrokerRouteGrantSignatureV1({
                authority,
                signingCapability: signing.capability,
                nowMs: Date.now(),
            }),
            signal: eligibilityAbort.signal,
            readPoolSourceEligibility: createTeamCredentialPoolSourceEligibilityReader(app.forwardRpcForUser),
            resolveExecutionRunCurrentness,
            readProviderProjection: async projection => {
                const rpcResult = await app.forwardRpcForUser({
                    userId: projection.custodianAccountId,
                    method: `${projection.brokerMachineId}:${RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION}`,
                    params: {
                        machineId: projection.brokerMachineId,
                        agentTargetKey: projection.agentTargetKey,
                        application: projection.application,
                        sourceCatalog: true,
                        ...projectTeamCredentialSourceCatalogQuery(projection.source, projection),
                    },
                });
                if (!rpcResult.ok) throw new Error('Provider projection unavailable');
                return rpcResult.result;
            },
        };
        const result = await (sessionRuntimePrincipal
            ? openRunnerTeamCredentialProviderBroker({
                ...openInput,
                principal: sessionRuntimePrincipal,
            })
            : openTeamCredentialProviderBroker(openInput));
        return reply.code(!result.ok && result.reasonCode === 'team_seat_required' ? 403 : 200)
            .send(admitResponse(ProviderBrokerOpenResponseV1Schema, result));
        } finally {
            request.raw.off('aborted', abortEligibility);
            reply.raw.off('close', abortEligibility);
        }
    });

    app.post(PROVIDER_BROKER_REQUEST_ADMISSION_HTTP_PATH_V1, {
        preHandler: app.authenticate,
        attachValidation: true,
        schema: {
            body: brokerAdmissionSchema,
            response: { 200: brokerAdmissionResponseSchema, 400: brokerAdmissionResponseSchema },
        },
    }, async (request, reply) => {
        const requestHomeEnv = await readRequestHomeEnv(request);
        const parsed = brokerAdmissionSchema.safeParse(request.body);
        if (!parsed.success) {
            return reply.code(400).send({ ok: false, reasonCode: 'invalid_request' });
        }
        const signing = resolvePeerMediationGrantSigningConfig(requestHomeEnv);
        if (!signing.ok) return reply.send(reportBrokerAdmissionFailure('request',
            { ok: false, reasonCode: 'update_required', refusalReason: signing.reasonCode }));
        const observedAt = new Date();
        if (parsed.data.v === 4) {
            const result = await admitTeamCredentialQuotaRead({
                authenticatedBrokerAccountId: request.userId, authority: parsed.data.authority, signingSecretKey: signing.secretKey,
                verifyAuthority: authority => verifyProviderBrokerQuotaRouteGrantSignatureV4({
                    authority, signingCapability: signing.capability, nowMs: observedAt.getTime(),
                }),
            });
            return reply.send(admitResponse(ProviderBrokerQuotaAdmissionResponseV4Schema, result));
        }
        if (parsed.data.v === 3) {
            const result = await admitTeamCredentialActionBrokerRequest({ authenticatedBrokerAccountId: request.userId,
                request: parsed.data, verifyAuthority: authority => verifyProviderBrokerActionRouteGrantSignatureV3({
                    authority, signingCapability: signing.capability, nowMs: observedAt.getTime(),
                }) });
            return reply.send(admitResponse(ProviderBrokerActionAdmissionResponseV3Schema, result));
        }
        const result = await admitTeamCredentialProviderBrokerRequest({
            authenticatedBrokerAccountId: request.userId,
            request: parsed.data,
            observedAt,
            verifyAuthority: authority => verifyProviderBrokerRouteGrantSignatureV1({
                authority,
                signingCapability: signing.capability,
                nowMs: observedAt.getTime(),
            }),
            resolveExecutionRunCurrentness,
        });
        return reply.send(admitResponse(ProviderBrokerRequestAdmissionResponseV1Schema, result));
    });
}
