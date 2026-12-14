import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';

import { computeSavedDatabaseQueryContentDigestV1 } from '@happier-dev/database-protocol/v1';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { openPrivateBrokerCredentialV1, type PrivateBrokerPublicKeyV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';
import {
    PRIVATE_BROKER_DATA_VIEW_PRIVATE_ARM_HTTP_PATH_V1, PRIVATE_BROKER_DATA_VIEW_PRIVATE_RUN_HTTP_PATH_V1,
    PRIVATE_BROKER_DATA_VIEW_PRIVATE_CANCEL_HTTP_PATH_V1, SignedPrivateBrokerDataViewCancelV1Schema,
    createPrivateBrokerDataViewCancelSigningInputV1,
    PrivateBrokerDataViewArmV1Schema, PrivateBrokerDataViewPinV1Schema, PrivateBrokerDataViewRunV1Schema,
    SignedPrivateBrokerDataViewArmV1Schema, computePrivateBrokerDataViewSourceDigestV1,
    createPrivateBrokerDataViewArmSigningInputV1, type PrivateBrokerDataViewArmV1, type PrivateBrokerDataViewPinV1,
} from '@happier-dev/protocol/dataViews/privateBrokerDataViewV1';
import { AutomationValidationError, assertHostedDataViewSchedule } from '@/app/automations/automationValidation';
import { computeNextDueAtForAutomation } from '@/app/automations/automationSchedulingService';
import { hostedAnalyticsPartition } from '@/app/deployments/hostedAnalyticsPartitionReads';
import { HostedDatabaseViewDefinitionSchema } from '@/app/dataViews/hostedDatabaseViewDefinition';
import { runHostedDatabaseViewEffect } from '@/app/dataViews/hostedDatabaseViewEffect';
import { runHostedAnalyticsViewEffect } from '@/app/dataViews/hostedAnalyticsViewEffect';
import { PrivateBrokerDataViewResultSchema } from '@/app/dataViews/privateBrokerDataViewResult';
import { HOSTED_DATA_VIEW_LIMITS } from '@/app/dataViews/hostedDataViewEffect';
import { readHostedDatabaseNetworkPolicy } from '@/app/home/settings/hostedDatabaseNetworkPolicy';
import type { connectPrivateBrokerStore } from './privateBrokerStore';
import { brokerFailure, brokerUnavailable, brokerUncertain, runPrivateBrokerOperation, verifyBrokerRequest } from './runPrivateBrokerOperation';


function matchesPin(arm: PrivateBrokerDataViewArmV1, pin: PrivateBrokerDataViewPinV1): boolean {
    const { source } = arm;
    if (source.kind === 'analytics_view' && pin.kind === 'analytics_view') {
        return source.definition.input.environmentId === pin.environmentId
            && source.definition.input.serverId === arm.homeId;
    }
    return source.kind === 'database_query' && pin.kind === 'database_query' && source.engine === pin.engine
        && createCanonicalJsonSigningInput(source.connectionRef) === createCanonicalJsonSigningInput(pin.connectionRef)
        && createCanonicalJsonSigningInput(source.savedQuery) === createCanonicalJsonSigningInput(pin.savedQuery);
}

function scheduleOccurrence(arm: PrivateBrokerDataViewArmV1, scheduledFor: number, now: number): boolean {
    const { schedule, startsAt } = arm;
    if (scheduledFor < startsAt || scheduledFor > now) return false;
    if (schedule.kind === 'once') return scheduledFor === schedule.scheduledAt;
    return computeNextDueAtForAutomation({ now: new Date(scheduledFor - 1), scheduleKind: schedule.kind,
        everyMs: schedule.everyMs, scheduleExpr: schedule.scheduleExpr, timezone: schedule.timezone,
        intervalAnchor: new Date(startsAt),
    })?.getTime() === scheduledFor;
}

function occurrenceOperationId(arm: PrivateBrokerDataViewArmV1, scheduledFor: number): string {
    const digest = createHash('sha256').update(createCanonicalJsonSigningInput([
        'private-data-view-occurrence-v1', arm.homeId, arm.accountId, arm.triggerId, scheduledFor,
    ])).digest('hex');
    return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-8${digest.slice(13, 16)}-8${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
}

export function registerPrivateBrokerDataViewRoutes(app: FastifyInstance, store: Awaited<ReturnType<typeof connectPrivateBrokerStore>>,
    settings: Readonly<{ brokerId: string; key: PrivateBrokerPublicKeyV1 & { privateKey: Uint8Array };
        authenticatedHome: (request: FastifyRequest) => string | undefined;
        analyticsEnv?: NodeJS.ProcessEnv; databaseEnv?: NodeJS.ProcessEnv }>,
) {
    app.post(PRIVATE_BROKER_DATA_VIEW_PRIVATE_ARM_HTTP_PATH_V1, async (request, reply) => {
        const signed = SignedPrivateBrokerDataViewArmV1Schema.safeParse(request.body);
        if (!signed.success || signed.data.request.brokerId !== settings.brokerId) return reply.code(400).send(brokerUnavailable());
        const { request: input, signature } = signed.data;
        if (input.homeId !== settings.authenticatedHome(request)) return reply.code(403).send(brokerUnavailable());
        const binding = await store.read(input.resourceId).catch(() => null);
        if (binding === null) return reply.code(503).send(brokerUncertain());
        if (!binding || !('kind' in binding.target)) return reply.code(403).send(brokerFailure('broker_signer_unavailable'));
        const message = createPrivateBrokerDataViewArmSigningInputV1(input);
        const refusal = await verifyBrokerRequest(binding, input, signature, message);
        if (refusal) return reply.code(refusal.status).send(refusal.result);
        if (input.operation === 'dataView.arm' || input.operation === 'dataView.disarm') {
            if (input.operation === 'dataView.arm') {
                if (!matchesPin(input, binding.target)) return reply.code(403).send(brokerUnavailable());
                try {
                    assertHostedDataViewSchedule(input.schedule);
                } catch (error) {
                    if (!(error instanceof AutomationValidationError)) throw error;
                    return reply.code(400).send(brokerFailure('invalid_data_view_schedule'));
                }
                if (!scheduleOccurrence(input, input.startsAt, input.startsAt)) {
                    return reply.code(400).send(brokerFailure('invalid_data_view_schedule'));
                }
            }
            const { issuedAt: _issuedAt, expiresAt: _expiresAt, ...consent } = input;
            const digest = createHash('sha256').update(createCanonicalJsonSigningInput(consent)).digest('base64url');
            const applied = await store.writeStandingDataView(input, digest);
            return applied ? { ok: true } : reply.code(409).send(brokerUnavailable());
        }
        if (binding.target.kind !== 'database_query') return reply.code(403).send(brokerUnavailable());
        const scope = { resourceId: input.resourceId, resourceRevision: input.resourceRevision };
        if (input.operation === 'dataView.withdraw') {
            return await store.mutate({ ...scope, operation: 'withdraw' }) ? { ok: true } : reply.code(409).send(brokerUnavailable());
        }
        if (!await openPrivateBrokerCredentialV1(settings.key, input, input.envelope)) return reply.code(400).send(brokerUnavailable());
        const operation = input.operation === 'dataView.enroll' ? 'enroll' : 'rotate';
        return await store.mutate({ ...scope, operation, envelope: input.envelope })
            ? { ok: true } : reply.code(409).send(brokerUnavailable());
    });

    app.post(PRIVATE_BROKER_DATA_VIEW_PRIVATE_CANCEL_HTTP_PATH_V1, async (request, reply) => {
        const signed = SignedPrivateBrokerDataViewCancelV1Schema.safeParse(request.body);
        if (!signed.success) return reply.code(400).send(brokerUnavailable());
        const { request: input, signature } = signed.data;
        if (input.homeId !== settings.authenticatedHome(request)) return reply.code(403).send(brokerUnavailable());
        const standing = await store.readStandingDataView(input).catch(() => null);
        if (standing === null) return reply.code(503).send(brokerUncertain());
        // An unarmed schedule and a tombstone both already have no protected effect to withdraw.
        if (!standing?.arm) return { ok: true };
        if (standing.automation_id !== input.automationId || Number(standing.revision) !== input.triggerRevision) {
            return reply.code(409).send(brokerFailure('data_view_rearm_required'));
        }
        const { brokerId, homeId, accountId, tenantId, projectId, resourceId, resourceRevision } = standing.arm;
        const { binding } = standing;
        if (!binding || brokerId !== settings.brokerId || !('kind' in binding.target)) {
            return reply.code(403).send(brokerFailure('broker_signer_unavailable'));
        }
        const scope = { brokerId, homeId, accountId, tenantId, projectId, resourceId, resourceRevision };
        const refusal = await verifyBrokerRequest(binding, { ...scope, issuedAt: input.issuedAt,
            expiresAt: input.issuedAt + Number(binding.proof_lifetime_ms) }, signature, createPrivateBrokerDataViewCancelSigningInputV1(input));
        if (refusal) return reply.code(refusal.status).send(refusal.result);
        const { automationId, triggerId, triggerRevision } = input;
        const consent = { ...scope, operation: 'dataView.disarm' as const, automationId, triggerId, triggerRevision };
        const digest = createHash('sha256').update(createCanonicalJsonSigningInput(consent)).digest('base64url');
        const applied = await store.writeStandingDataView({ ...consent, issuedAt: input.issuedAt,
            expiresAt: input.issuedAt + Number(binding.proof_lifetime_ms) }, digest);
        return applied ? { ok: true } : reply.code(409).send(brokerFailure('data_view_rearm_required'));
    });

    app.post(PRIVATE_BROKER_DATA_VIEW_PRIVATE_RUN_HTTP_PATH_V1, async (request, reply) => {
        const parsed = PrivateBrokerDataViewRunV1Schema.safeParse(request.body);
        if (!parsed.success) return reply.code(400).send(brokerUnavailable());
        const run = parsed.data;
        if (run.homeId !== settings.authenticatedHome(request)) return reply.code(403).send(brokerUnavailable());
        const stored = await store.readStandingDataView(run).catch(() => null);
        if (stored === null) return reply.code(503).send(brokerUncertain());
        const arm = stored?.arm;
        if (!arm || arm.automationId !== run.automationId || arm.triggerRevision !== run.triggerRevision
            || arm.dataViewId !== run.dataViewId || arm.dataViewRevision !== run.dataViewRevision) {
            return reply.code(409).send(brokerFailure('data_view_rearm_required'));
        }
        const now = Date.now();
        if (!scheduleOccurrence(arm, run.scheduledFor, now) || run.leaseExpiresAt <= now) {
            return reply.code(409).send(brokerFailure('data_view_occurrence_unavailable'));
        }
        const { queryTimeoutMs, ...limits } = HOSTED_DATA_VIEW_LIMITS;
        const deadlines = { leaseExpiresAt: new Date(run.leaseExpiresAt), queryExpiresAt: new Date(now + queryTimeoutMs) };
        const source = arm.source;
        const pin = stored.binding?.target;
        if (!pin || !('kind' in pin)) return reply.code(403).send(brokerUnavailable());
        if (source.kind === 'analytics_view') {
            const address = run.analyticsAddress;
            // Stored Analytics arms and pins must use the current Source address before the first query or a retained replay.
            if (!address || pin.kind !== 'analytics_view'
                || address.projectSourceId !== arm.projectId || address.serverId !== arm.homeId
                || address.environmentId !== pin.environmentId
                || !PrivateBrokerDataViewPinV1Schema.safeParse(pin).success
                || !PrivateBrokerDataViewArmV1Schema.shape.source.safeParse(source).success
                || !matchesPin(arm, pin)) {
                return reply.code(409).send(brokerFailure('data_view_rearm_required'));
            }
        }
        const definition = source.kind === 'database_query' ? HostedDatabaseViewDefinitionSchema.safeParse(run.databaseDefinition) : undefined;
        if (source.kind === 'database_query' && (pin.kind !== 'database_query' || !definition?.success
            || definition.data.connectionRef.ownerAccountId !== arm.accountId
            || createCanonicalJsonSigningInput(definition.data.connectionRef) !== createCanonicalJsonSigningInput(pin.connectionRef)
            || computePrivateBrokerDataViewSourceDigestV1(definition.data) !== source.contentDigest
            || computeSavedDatabaseQueryContentDigestV1({ ...definition.data, sql: definition.data.statement.sql }) !== pin.queryContentDigest)) {
            return reply.code(409).send(brokerFailure('data_view_rearm_required'));
        }

        const controller = new AbortController();
        const abort = () => controller.abort();
        reply.raw.once('close', abort);
        if (reply.raw.destroyed) controller.abort();
        try {
            const result = await runPrivateBrokerOperation({
                store, request: { ...arm, operationId: occurrenceOperationId(arm, run.scheduledFor) }, digest: stored.digest,
                success: PrivateBrokerDataViewResultSchema, standing: { ...run, digest: stored.digest, needsCredential: source.kind === 'database_query' },
                signal: controller.signal, async run(envelope) {
                    const common = {
                        ...deadlines,
                        signal: controller.signal,
                        ...(arm.series?.kind === 'digest' ? { digestScheduledFor: run.scheduledFor } : {}),
                        ...(arm.series?.kind === 'alert' ? { alertSeries: { scheduledFor: run.scheduledFor, seasonality: arm.series.seasonality } } : {}),
                    };
                    const credential = envelope && await openPrivateBrokerCredentialV1(settings.key, arm, envelope);
                    const outcome = source.kind === 'database_query' && credential && definition?.success
                        ? await runHostedDatabaseViewEffect({ ...common, view: { ...limits, engine: source.engine },
                            source: definition.data, queryRef: source.savedQuery, secretValue: credential,
                            networkPolicy: readHostedDatabaseNetworkPolicy(settings.databaseEnv ?? {}, source.engine) })
                        : source.kind === 'analytics_view' && pin.kind === 'analytics_view'
                            ? await runHostedAnalyticsViewEffect({ ...common,
                                view: { ...limits, id: run.dataViewId, revision: run.dataViewRevision },
                                source: source.definition, env: settings.analyticsEnv ?? {},
                                partition: hostedAnalyticsPartition(arm.projectId, pin.environmentId) })
                            : null;
                    if (!outcome) return brokerUnavailable();
                    const { ok, ...body } = outcome.body;
                    return { ok: true, result: { kind: ok ? source.kind : 'refusal', ...body } };
                },
            });
            return result.ok ? result : reply.code(409).send(result);
        } finally {
            reply.raw.off('close', abort);
        }
    });
}
