import { randomBytes as nodeRandomBytes } from "node:crypto";

import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { PluginWebhookInvocationReferenceV1Schema, type PluginWebhookClaimRequestV1, type PluginWebhookClaimResultV1, type PluginWebhookInvocationReferenceV1, type PluginWebhookRenewResultV1, type PluginWebhookSettleResultV1 } from '@happier-dev/protocol/plugins/webhooks/deliveryV1';
import { PluginWebhookAutomationAdmissionUnresolvedV1Schema, type PluginWebhookAutomationAdmissionUnresolvedV1 } from '@happier-dev/protocol/plugins/webhooks/statusV1';

import { acquireAccountEncryptionTransitionFenceInTx } from "@/app/encryption/accountEncryptionTransition";
import {
    resolveCurrentClaimablePluginMachineMaterializationTx,
    resolveCurrentClaimablePluginMachineMaterializationsTx,
} from "@/app/plugins/availability/claimableMaterializations";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { inReadSnapshot, inTx, type Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { getActivePrismaRuntime, getDbProviderFromEnv } from "@/storage/prisma";
import { storageSql } from "@/storage/storageSql";
import { resolvePluginWebhookRetryDelayMsV1 } from "./retryPolicy";
import { activePluginWebhookEndpointWithRouteWhereV1 } from "./routeStore";
import {
    resolveCurrentPluginWebhookClaimAuthoritiesTxV1,
    resolveCurrentPluginWebhookContributionTxV1,
} from "./currentContribution";
import {
    validatePluginWebhookStoredEnvelopeForAccountCurrentnessV1,
} from "./storedEnvelope";
import { markPluginWebhookAccountChangedInTxV1, markPluginWebhookAccountsChangedBatchInTxV1 } from "./accountChange";
import { PLUGIN_WEBHOOK_MAX_QUEUED_AGE_MS_V1, PLUGIN_WEBHOOK_SUCCESS_METADATA_RETENTION_MS_V1 } from "./policy";
import {
    isWorkerLeaseActive,
    workerLeaseActiveWhere,
    workerLeaseExpiredWhere,
} from "@/app/workers/workerLeaseContract";

const DAY_MS = 24 * 60 * 60 * 1_000;
export const PLUGIN_WEBHOOK_LEASE_MS_V1 = 120_000;
export const PLUGIN_WEBHOOK_MAX_CONTINUOUS_CLAIM_MS_V1 = 10 * 60_000;
export const PLUGIN_WEBHOOK_MAX_ATTEMPTS_V1 = 12;
const PLUGIN_WEBHOOK_DEAD_PAYLOAD_RETENTION_MS_V1 = 30 * DAY_MS;
const PLUGIN_WEBHOOK_DEAD_METADATA_RETENTION_MS_V1 = 90 * DAY_MS;
const DEFAULT_RECOVERY_BATCH_SIZE_V1 = 100;
const MAX_RECOVERY_BATCH_SIZE_V1 = 500;
// A claim deadline is armed with a platform timer on the daemon.
const PLUGIN_WEBHOOK_MAX_CLAIM_DEADLINE_MS_V1 = 2_147_483_647;
const CLEAR_LEASE_FIELD_NAMES = Object.freeze([
    "leaseId",
    "claimedByMachineId",
    "claimedByMachineInstallationId",
    "firstClaimAt",
    "executionStartedAt",
    "leaseExpiresAt",
] as const);
const LEASE_LOST_RENEW_RESULT: PluginWebhookRenewResultV1 = Object.freeze({ kind: "leaseLost" });
const ACCOUNT_TRANSITION_RENEW_RESULT: PluginWebhookRenewResultV1 = Object.freeze({ kind: "unavailable", code: "account_transition" });
const LEASE_LOST_SETTLE_RESULT: PluginWebhookSettleResultV1 = Object.freeze({ kind: "leaseLost" });
const SETTLED_SUCCEEDED_RESULT: PluginWebhookSettleResultV1 = Object.freeze({ kind: "settled", state: "succeeded" });
const SETTLED_QUEUED_RESULT: PluginWebhookSettleResultV1 = Object.freeze({ kind: "settled", state: "queued" });
const SETTLED_DEAD_LETTER_RESULT: PluginWebhookSettleResultV1 = Object.freeze({ kind: "settled", state: "dead_letter" });

type ClaimTargetV1 = Extract<PluginWebhookClaimResultV1, { kind: "delivery" }>["target"];

type ClaimMachineInstallationV1 = PluginWebhookClaimRequestV1["machine"];

type LeaseIdentityV1 = Readonly<{ leaseId: string; revision: number }>;

function targetWhere(target: ClaimTargetV1) {
    return {
        targetMachineId: target.materialization.machineId,
        targetMachineInstallationId: target.machineInstallationId,
        targetMaterializationId: target.materialization.materializationId,
        targetPluginId: target.materialization.pluginId,
    } as const;
}

/**
 * Custody of an exact claimed attempt: the frozen delivery target, claimant
 * machine installation, lease identity and row revision, plus an unexpired
 * lease and the required execution-start state.
 *
 * Plugin, materialization and endpoint currentness are deliberately absent.
 * They are proven strictly *before* the effect — at claim, at every renewal
 * (including the `executionStarted` transition immediately before dispatch),
 * and again by the invocation-reference validator the handler's host calls run
 * through. Re-deriving them here would refuse the settlement of a result the
 * plugin already produced, leaving the row claimed until its lease expires and
 * then re-executing the same delivery — the one duplicate the at-least-once
 * contract asks the queue not to manufacture on its own.
 */
function attemptCustodyWhereV1(params: Readonly<{
    accountId: string;
    deliveryId: string;
    target: ClaimTargetV1;
    lease: LeaseIdentityV1;
    now: Date;
    execution: "started" | "startedOrPreExecutionContentUnavailable";
}>) {
    return {
        id: params.deliveryId,
        accountId: params.accountId,
        ...targetWhere(params.target),
        state: "claimed",
        leaseId: params.lease.leaseId,
        revision: params.lease.revision,
        claimedByMachineId: params.target.materialization.machineId,
        claimedByMachineInstallationId: params.target.machineInstallationId,
        ...(params.execution === "started"
            ? { executionStartedAt: { not: null } }
            : {
                OR: [
                    { executionStartedAt: { not: null } },
                    { executionStartedAt: null, attemptCount: 0 },
                ],
            }),
        leaseExpiresAt: workerLeaseActiveWhere(params.now),
    } as const;
}

function clearLeaseFields() {
    return {
        leaseId: null,
        claimedByMachineId: null,
        claimedByMachineInstallationId: null,
        firstClaimAt: null,
        executionStartedAt: null,
        leaseExpiresAt: null,
    } as const;
}

function deadLetterMutation(
    now: Date,
    code: string,
    automationAdmissionUnresolved: PluginWebhookAutomationAdmissionUnresolvedV1 | null = null,
) {
    return {
        state: "dead_letter",
        ...clearLeaseFields(),
        lastErrorCode: code,
        automationAdmissionUnresolved: automationAdmissionUnresolved ?? getActivePrismaRuntime().DbNull,
        terminalDisposition: "dead_letter",
        deadLetteredAt: now,
        payloadPurgeAt: new Date(now.getTime() + PLUGIN_WEBHOOK_DEAD_PAYLOAD_RETENTION_MS_V1),
        metadataDeleteAt: new Date(now.getTime() + PLUGIN_WEBHOOK_DEAD_METADATA_RETENTION_MS_V1),
        revision: { increment: 1 },
    } as const;
}

async function isCurrentAuthenticatedTargetInTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    target: ClaimTargetV1;
    version: string;
    serverIdentityId: string;
}>): Promise<boolean> {
    const current = await resolveCurrentClaimablePluginMachineMaterializationTx({
        tx: params.tx,
        accountId: params.accountId,
        serverIdentityId: params.serverIdentityId,
        machineId: params.target.materialization.machineId,
        machineInstallationId: params.target.machineInstallationId,
        materializationId: params.target.materialization.materializationId,
        pluginId: params.target.materialization.pluginId,
        version: params.version,
        requiredMachineOperationCapability: "pluginWebhookClaim",
    });
    return current.kind === "current";
}

type ClaimCandidateRowV1 = PluginWebhookPreEffectRowV1 & {
    id: string;
    revision: number;
    attemptCount: number;
    replayCount: number;
    receivedAt: Date;
    payload: unknown;
    endpointId: string;
    endpointRevision: number;
    endpointWebhookContributionId: string;
    endpointHandlerActionId: string;
    endpointSourceInstanceId: string;
    verifierKind: string;
    targetMachineId: string;
    targetMachineInstallationId: string;
    targetMaterializationId: string;
    targetPluginId: string;
    targetPluginVersion: string;
    offlineSinceAt: Date | null;
    state: string;
    executionStartedAt: Date | null;
};

type EligibleClaimTargetV1 = Readonly<{
    materializationId: string;
    pluginId: string;
    version: string;
    machineId: string;
    machineInstallationId: string;
}>;

type EligibleClaimPathV1 = Readonly<{
    materializationId: string;
    pluginId: string;
    version: string;
    webhookContributionId: string;
    handlerActionId: string;
    verifierKind: string;
    routingKind: string;
}>;

async function resolveEligibleClaimPathsTxV1(params: Readonly<{
    tx: Tx;
    accountId: string;
    targets: readonly EligibleClaimTargetV1[];
}>): Promise<readonly EligibleClaimPathV1[]> {
    const authorities = await resolveCurrentPluginWebhookClaimAuthoritiesTxV1({
        tx: params.tx,
        accountId: params.accountId,
        targets: params.targets,
    });
    if (authorities.length === 0) return [];
    return authorities.flatMap((authority): EligibleClaimPathV1[] => authority.contribution.handlerActionLocalId === null ? [] : [Object.freeze({
        materializationId: authority.materializationId,
        pluginId: authority.pluginId,
        version: authority.version,
        webhookContributionId: authority.contribution.localId,
        handlerActionId: authority.contribution.handlerActionLocalId,
        verifierKind: authority.contribution.verifierKind,
        routingKind: authority.contribution.routingKind,
    })]);
}

function eligibleClaimPathDeliveryFields(path: EligibleClaimPathV1) {
    return {
        endpointWebhookContributionId: path.webhookContributionId,
        endpointHandlerActionId: path.handlerActionId,
        verifierKind: path.verifierKind,
        targetMaterializationId: path.materializationId,
        targetPluginId: path.pluginId,
        targetPluginVersion: path.version,
    };
}

/**
 * Reads the ordered due head delivery for the authenticated machine
 * installation, optionally restricted to exact current target/contribution/
 * endpoint paths resolved by their canonical owners.
 */
async function readServerSelectedClaimCandidateTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    machine: ClaimMachineInstallationV1;
    now: Date;
    eligiblePaths?: readonly EligibleClaimPathV1[];
}>): Promise<Readonly<{ candidate: ClaimCandidateRowV1; selectedTarget: ClaimTargetV1 }> | null> {
    if (params.eligiblePaths?.length === 0) return null;
    const candidate = await params.tx.pluginWebhookDelivery.findFirst({
        where: {
            accountId: params.accountId,
            targetMachineId: params.machine.machineId,
            targetMachineInstallationId: params.machine.machineInstallationId,
            targetMaterializationId: { not: null },
            payloadBytes: { gt: 0n },
            AND: [{
                OR: [
                    // Due work. A queued row past its custody deadline is overdue: it
                    // reads as dead-lettered (statusStore) and is never offered.
                    {
                        state: "queued",
                        nextAttemptAt: { lte: params.now },
                        metadataDeleteAt: { gt: params.now },
                    },
                    // This installation's own lapsed lease; the claim recovers it first.
                    { state: "claimed", leaseExpiresAt: workerLeaseExpiredWhere(params.now) },
                ],
            }],
            endpoint: activePluginWebhookEndpointWithRouteWhereV1,
            ...(params.eligiblePaths === undefined ? {} : {
                OR: params.eligiblePaths.map((eligible) => ({
                    ...eligibleClaimPathDeliveryFields(eligible),
                    endpoint: {
                        ...activePluginWebhookEndpointWithRouteWhereV1,
                        routingKind: eligible.routingKind,
                        route: {
                            ...activePluginWebhookEndpointWithRouteWhereV1.route,
                            verifierKind: eligible.verifierKind,
                        },
                    },
                })),
            }),
        },
        orderBy: [{ nextAttemptAt: "asc" }, { receivedAt: "asc" }, { id: "asc" }],
        select: {
            id: true,
            revision: true,
            attemptCount: true,
            replayCount: true,
            receivedAt: true,
            payload: true,
            endpointId: true,
            endpointRevision: true,
            endpointWebhookContributionId: true,
            endpointHandlerActionId: true,
            endpointSourceInstanceId: true,
            verifierKind: true,
            targetMachineId: true,
            targetMachineInstallationId: true,
            targetMaterializationId: true,
            targetPluginId: true,
            targetPluginVersion: true,
            offlineSinceAt: true,
            state: true,
            executionStartedAt: true,
            endpoint: {
                select: {
                    id: true,
                    routingKind: true,
                    enabled: true,
                    revokedAt: true,
                    releasedAt: true,
                    route: { select: { enabled: true, revokedAt: true, verifierKind: true } },
                },
            },
        },
    });
    if (!candidate?.targetMachineId || !candidate.targetMachineInstallationId || !candidate.targetMaterializationId) return null;
    const binding = {
        targetMachineId: candidate.targetMachineId,
        targetMachineInstallationId: candidate.targetMachineInstallationId,
        targetMaterializationId: candidate.targetMaterializationId,
    };
    return {
        candidate: { ...candidate, ...binding },
        selectedTarget: {
            materialization: {
                machineId: candidate.targetMachineId,
                materializationId: candidate.targetMaterializationId,
                pluginId: candidate.targetPluginId,
            },
            machineInstallationId: candidate.targetMachineInstallationId,
        },
    };
}

/**
 * The installation's own next claim deadline when nothing is due: the earliest
 * future retry of its queued work or expiry of a lease it holds, under the same
 * endpoint eligibility as the claim. Null when it owns neither: new work then
 * reaches the daemon as the post-commit Machine-socket wake (`wake.ts`), so an
 * idle installation is never re-claimed on a cadence.
 */
async function readNextOwnedClaimDeadlineMsTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    machine: ClaimMachineInstallationV1;
    now: Date;
    eligiblePaths?: readonly EligibleClaimPathV1[];
}>): Promise<number | null> {
    const { sql, raw, join, empty } = getActivePrismaRuntime();
    const mysql = getDbProviderFromEnv(process.env, "postgres") === "mysql";
    const name = (identifier: string) => raw(mysql ? `\`${identifier}\`` : `"${identifier}"`);
    const eligible = sql`
        FROM ${name("PluginWebhookDelivery")} AS delivery
        JOIN ${name("PluginWebhookEndpoint")} AS endpoint ON endpoint.id = delivery.${name("endpointId")}
        JOIN ${name("PluginWebhookRoute")} AS route_row ON route_row.id = endpoint.${name("routeId")}
        WHERE delivery.${name("accountId")} = ${params.accountId}
          AND delivery.${name("targetMachineId")} = ${params.machine.machineId}
          AND delivery.${name("targetMachineInstallationId")} = ${params.machine.machineInstallationId}
          AND delivery.${name("payloadBytes")} > 0
          AND endpoint.enabled AND endpoint.${name("revokedAt")} IS NULL AND endpoint.${name("releasedAt")} IS NULL
          AND route_row.enabled AND route_row.${name("revokedAt")} IS NULL`;
    let retryEligibility = empty;
    if (params.eligiblePaths !== undefined) {
        const paths = params.eligiblePaths.map(path => {
            const deliveryFields = Object.entries(eligibleClaimPathDeliveryFields(path))
                .map(([field, value]) => sql`delivery.${name(field)} = ${value}`);
            return sql`(
                ${join(deliveryFields, " AND ")}
                AND endpoint.${name("routingKind")} = ${path.routingKind}
                AND route_row.${name("verifierKind")} = ${path.verifierKind}
            )`;
        });
        retryEligibility = paths.length === 0 ? sql`AND FALSE` : sql`AND (${join(paths, " OR ")})`;
    }
    const retryAt = sql`delivery.${name("nextAttemptAt")}`;
    const leaseAt = sql`delivery.${name("leaseExpiresAt")}`;
    type StoredDate = Date | bigint | number | string | null;
    const [row] = await params.tx.$queryRaw<Array<{ retry_at: StoredDate; lease_at: StoredDate }>>(sql`
        SELECT (
            SELECT ${retryAt} ${eligible}
              AND delivery.state = 'queued' AND ${retryAt} > ${params.now}
              AND delivery.${name("metadataDeleteAt")} > ${params.now}
              ${retryEligibility}
            ORDER BY ${retryAt} LIMIT 1
        ) AS retry_at, (
            SELECT ${leaseAt} ${eligible}
              AND delivery.state = 'claimed' AND ${leaseAt} > ${params.now}
            ORDER BY ${leaseAt} LIMIT 1
        ) AS lease_at
    `);
    const deadlines = [row.retry_at, row.lease_at].flatMap(at => at === null ? [] : [
        new Date(typeof at === "bigint" ? Number(at) : at).getTime() - params.now.getTime(),
    ]);
    return deadlines.length === 0 ? null
        : Math.min(PLUGIN_WEBHOOK_MAX_CLAIM_DEADLINE_MS_V1, Math.max(1, Math.min(...deadlines)));
}

export async function claimPluginWebhookDeliveryV1(params: Readonly<{
    accountId: string;
    machine: ClaimMachineInstallationV1;
    now?: Date;
    randomBytes?: (length: number) => Uint8Array;
}>): Promise<PluginWebhookClaimResultV1> {
    const now = params.now ?? new Date();
    const none = (retryAfterMs: number | null): PluginWebhookClaimResultV1 => Object.freeze({
        kind: "none",
        retryAfterMs,
    });
    const serverIdentityId = await getOrCreateServerIdentityId(process.env);
    const randomBytes = params.randomBytes
        ?? ((length: number) => Uint8Array.from(nodeRandomBytes(length)));

    return await inTx(async (tx) => {
        // A lapsed lease of this installation is recovered here, at its claimant's next
        // claim, by the same transition the hourly retention pass applies to leases
        // whose installation never returns. Each recovery changes the row's state, so
        // the loop ends once the due head is queued work (or nothing).
        const readDueHead = async (eligible?: readonly EligibleClaimPathV1[]) => {
            for (;;) {
                const due = await readServerSelectedClaimCandidateTx({
                    tx,
                    accountId: params.accountId,
                    machine: params.machine,
                    now,
                    ...(eligible === undefined ? {} : { eligiblePaths: eligible }),
                });
                if (due === null || due.candidate.state !== "claimed") return due;
                const recovered = await recoverExpiredPluginWebhookClaimTxV1(tx, {
                    ...due.candidate,
                    accountId: params.accountId,
                }, now);
                if (recovered === "raced") return null;
            }
        };
        const nothingDue = async (eligiblePaths?: readonly EligibleClaimPathV1[]) => none(await readNextOwnedClaimDeadlineMsTx({
            tx, accountId: params.accountId, machine: params.machine, now, eligiblePaths,
        }));
        const head = await readDueHead();
        if (head === null) return await nothingDue();
        const recordUnavailableCandidate = async (candidate: ClaimCandidateRowV1): Promise<boolean> => {
            const expired = candidate.offlineSinceAt !== null
                && now.getTime() - candidate.offlineSinceAt.getTime() >= PLUGIN_WEBHOOK_MAX_QUEUED_AGE_MS_V1;
            if (candidate.offlineSinceAt !== null && !expired) return true;
            const updated = await tx.pluginWebhookDelivery.updateMany({
                where: {
                    id: candidate.id,
                    revision: candidate.revision,
                    state: "queued",
                },
                data: expired
                    ? deadLetterMutation(now, "target_offline")
                    : {
                        offlineSinceAt: now,
                        lastErrorCode: "target_offline",
                        automationAdmissionUnresolved: getActivePrismaRuntime().DbNull,
                        revision: { increment: 1 },
                    },
            });
            if (updated.count !== 1) return false;
            await markPluginWebhookAccountChangedInTxV1(tx, {
                accountId: params.accountId,
                pluginId: candidate.targetPluginId,
            });
            return true;
        };
        const hasCurrentClaimAuthority = async (
            selection: Readonly<{ candidate: ClaimCandidateRowV1; selectedTarget: ClaimTargetV1 }>,
        ) => selection.candidate.verifierKind === selection.candidate.endpoint.route.verifierKind
            && await hasCurrentPluginWebhookPreEffectAuthorityTxV1({
                tx,
                accountId: params.accountId,
                current: selection.candidate,
                target: selection.selectedTarget,
                serverIdentityId,
            });
        let selected = head;
        if (!(await hasCurrentClaimAuthority(head))) {
            if (!(await recordUnavailableCandidate(head.candidate))) return none(250);
            // Classify the installation only to find work behind an unavailable head.
            // The batch keeps stale targets from starving eligible deliveries.
            const targets = await resolveCurrentClaimablePluginMachineMaterializationsTx({
                tx,
                accountId: params.accountId,
                serverIdentityId,
                machineId: params.machine.machineId,
                machineInstallationId: params.machine.machineInstallationId,
                requiredMachineOperationCapability: "pluginWebhookClaim",
            });
            const eligiblePaths = await resolveEligibleClaimPathsTxV1({ tx, accountId: params.accountId, targets });
            const eligible = await readDueHead(eligiblePaths);
            if (eligible === null) return await nothingDue(eligiblePaths);
            // Fallback selection can observe newer rows under Read Committed.
            if (!(await hasCurrentClaimAuthority(eligible))) {
                if (!(await recordUnavailableCandidate(eligible.candidate))) return none(250);
                return await nothingDue(eligiblePaths);
            }
            selected = eligible;
        }
        const candidate = selected.candidate;
        const target = selected.selectedTarget;
            const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, params.accountId, "content");
            if (fence.status !== "ready") {
                return none(5_000);
            }
            const storedEnvelope =
                validatePluginWebhookStoredEnvelopeForAccountCurrentnessV1({
                    currentness: fence.account.currentness,
                    envelope: candidate.payload,
                });
            if (!storedEnvelope.ok) {
                const updated = await tx.pluginWebhookDelivery.updateMany({
                    where: {
                        id: candidate.id,
                        revision: candidate.revision,
                        state: "queued",
                        payloadBytes: { gt: 0n },
                        nextAttemptAt: { lte: now },
                    },
                    data: deadLetterMutation(
                        now,
                        storedEnvelope.code,
                    ),
                });
                if (updated.count === 1) {
                    await markPluginWebhookAccountChangedInTxV1(tx, {
                        accountId: params.accountId,
                        pluginId: candidate.targetPluginId,
                    });
                }
                return none(5_000);
            }
            const leaseBytes = randomBytes(16);
            if (leaseBytes.byteLength !== 16) throw new TypeError("Plugin webhook lease identity requires exactly 16 bytes");
            const leaseId = `wh_lease_${encodeBase64(leaseBytes, "base64url")}`;
            const firstClaimAt = now;
            const maxClaimUntil = new Date(now.getTime() + PLUGIN_WEBHOOK_MAX_CONTINUOUS_CLAIM_MS_V1);
            const expiresAt = new Date(Math.min(
                now.getTime() + PLUGIN_WEBHOOK_LEASE_MS_V1,
                maxClaimUntil.getTime(),
            ));
            const claimed = await tx.pluginWebhookDelivery.updateMany({
                where: {
                    id: candidate.id,
                    revision: candidate.revision,
                    state: "queued",
                    payloadBytes: { gt: 0n },
                    nextAttemptAt: { lte: now },
                },
                data: {
                    state: "claimed",
                    leaseId,
                    claimedByMachineId: target.materialization.machineId,
                    claimedByMachineInstallationId: target.machineInstallationId,
                    firstClaimAt,
                    executionStartedAt: null,
                    leaseExpiresAt: expiresAt,
                    offlineSinceAt: null,
                    automationAdmissionUnresolved: getActivePrismaRuntime().DbNull,
                    revision: { increment: 1 },
                },
            });
            if (claimed.count !== 1) return none(250);
            await markPluginWebhookAccountChangedInTxV1(tx, {
                accountId: params.accountId,
                pluginId: candidate.targetPluginId,
            });

            return Object.freeze({
                kind: "delivery" as const,
                deliveryId: candidate.id,
                target,
                pluginVersion: candidate.targetPluginVersion,
                endpoint: Object.freeze({
                    webhookEndpointId: candidate.endpointId,
                    revision: candidate.endpointRevision,
                    webhookContribution: Object.freeze({
                        pluginId: target.materialization.pluginId,
                        localId: candidate.endpointWebhookContributionId,
                    }),
                    handlerActionLocalId: candidate.endpointHandlerActionId,
                    sourceInstanceId: candidate.endpointSourceInstanceId,
                }),
                attempt: candidate.attemptCount + 1,
                replay: candidate.replayCount,
                receivedAtMs: candidate.receivedAt.getTime(),
                envelope: storedEnvelope.envelope,
                lease: Object.freeze({
                    leaseId,
                    revision: candidate.revision + 1,
                    firstClaimAtMs: firstClaimAt.getTime(),
                    expiresAtMs: expiresAt.getTime(),
                    maxClaimUntilMs: maxClaimUntil.getTime(),
                }),
            });
    }, { /* Webhook endpoint, credential and contribution authority is read before the Account fence. */ isolationLevel: "Serializable" });
}

export type PluginWebhookInvocationReferenceValidationResultV1 = Readonly<
    | {
        kind: "ready";
        webhookEndpointId: string;
        revision: number;
        webhookContribution: Readonly<{ pluginId: string; localId: string }>;
        sourceInstanceId: string;
        target: ClaimTargetV1;
    }
    | { kind: "unavailable"; code: "endpoint_unavailable" | "delivery_lease_unavailable" }
>;

type PluginWebhookPreEffectRowV1 = Readonly<{
    endpointId: string;
    endpointRevision: number;
    endpointWebhookContributionId: string;
    endpointHandlerActionId: string;
    endpointSourceInstanceId: string;
    targetPluginId: string;
    targetPluginVersion: string;
    endpoint: Readonly<{
        id: string;
        routingKind: string;
        enabled: boolean;
        revokedAt: Date | null;
        releasedAt: Date | null;
        route: Readonly<{
            enabled: boolean;
            revokedAt: Date | null;
            verifierKind: string;
        }>;
    }>;
}>;

async function hasCurrentPluginWebhookPreEffectAuthorityTxV1(params: Readonly<{
    tx: Tx;
    accountId: string;
    current: PluginWebhookPreEffectRowV1;
    target: ClaimTargetV1;
    serverIdentityId: string;
}>): Promise<boolean> {
    const { current } = params;
    const endpoint = current.endpoint;
    if (
        endpoint.id !== current.endpointId
        || !endpoint.enabled
        || endpoint.revokedAt !== null
        || endpoint.releasedAt !== null
        || !endpoint.route.enabled
        || endpoint.route.revokedAt !== null
    ) {
        return false;
    }
    if (!(await isCurrentAuthenticatedTargetInTx({
        tx: params.tx,
        accountId: params.accountId,
        target: params.target,
        version: current.targetPluginVersion,
        serverIdentityId: params.serverIdentityId,
    }))) {
        return false;
    }
    const contribution = await resolveCurrentPluginWebhookContributionTxV1({
        tx: params.tx,
        accountId: params.accountId,
        contribution: {
            pluginId: current.targetPluginId,
            localId: current.endpointWebhookContributionId,
        },
        target: {
            materialization: params.target.materialization,
            machineInstallationId: params.target.machineInstallationId,
            pluginVersion: current.targetPluginVersion,
        },
    });
    return contribution !== null
        && contribution.handlerActionLocalId === current.endpointHandlerActionId
        && contribution.routingKind === endpoint.routingKind
        && contribution.verifierKind === endpoint.route.verifierKind;
}

export async function validateCurrentPluginWebhookInvocationReferenceTxV1(params: Readonly<{
    tx: Tx;
    accountId: string;
    reference: PluginWebhookInvocationReferenceV1;
    serverIdentityId: string;
    now?: Date;
}>): Promise<PluginWebhookInvocationReferenceValidationResultV1> {
    const parsed = PluginWebhookInvocationReferenceV1Schema.safeParse(params.reference);
    if (!parsed.success) return { kind: "unavailable", code: "delivery_lease_unavailable" };
    const reference = parsed.data;
    const now = params.now ?? new Date();
    const current = await params.tx.pluginWebhookDelivery.findFirst({
        where: { id: reference.deliveryId, accountId: params.accountId },
        select: {
            endpointId: true,
            endpointRevision: true,
            endpointWebhookContributionId: true,
            endpointHandlerActionId: true,
            endpointSourceInstanceId: true,
            state: true,
            revision: true,
            leaseId: true,
            executionStartedAt: true,
            leaseExpiresAt: true,
            claimedByMachineId: true,
            claimedByMachineInstallationId: true,
            targetMachineId: true,
            targetMachineInstallationId: true,
            targetMaterializationId: true,
            targetPluginId: true,
        },
    });
    if (
        !current
        || current.state !== "claimed"
        || current.leaseId !== reference.lease.leaseId
        || reference.lease.revision > current.revision
        || current.executionStartedAt === null
        || !isWorkerLeaseActive(current.leaseExpiresAt, now)
        || current.claimedByMachineId !== reference.target.materialization.machineId
        || current.claimedByMachineInstallationId !== reference.target.machineInstallationId
        || current.targetMachineId !== reference.target.materialization.machineId
        || current.targetMachineInstallationId !== reference.target.machineInstallationId
        || current.targetMaterializationId !== reference.target.materialization.materializationId
        || current.targetPluginId !== reference.target.materialization.pluginId
    ) {
        return { kind: "unavailable", code: "delivery_lease_unavailable" };
    }
    // Admission belongs to executionStarted. An admitted finite attempt keeps
    // its captured endpoint and lease without re-authorizing live policy.
    if (
        current.endpointId !== reference.endpoint.webhookEndpointId
        || current.endpointRevision !== reference.endpoint.revision
        || current.targetPluginId !== reference.endpoint.webhookContribution.pluginId
        || current.endpointWebhookContributionId !== reference.endpoint.webhookContribution.localId
        || current.endpointHandlerActionId !== reference.endpoint.handlerActionLocalId
        || current.endpointSourceInstanceId !== reference.endpoint.sourceInstanceId
    ) {
        return { kind: "unavailable", code: "endpoint_unavailable" };
    }
    return {
        kind: "ready",
        webhookEndpointId: current.endpointId,
        revision: current.endpointRevision,
        webhookContribution: reference.endpoint.webhookContribution,
        sourceInstanceId: current.endpointSourceInstanceId,
        target: reference.target,
    };
}

export async function renewPluginWebhookDeliveryV1(params: Readonly<{
    accountId: string;
    deliveryId: string;
    target: ClaimTargetV1;
    lease: LeaseIdentityV1;
    transition: "renew" | "executionStarted";
    now?: Date;
}>): Promise<PluginWebhookRenewResultV1> {
    const now = params.now ?? new Date();
    const serverIdentityId = await getOrCreateServerIdentityId(process.env);
    return await inTx(async (tx) => {
        const current = await tx.pluginWebhookDelivery.findFirst({
            where: {
                id: params.deliveryId,
                accountId: params.accountId,
                ...targetWhere(params.target),
                state: "claimed",
                leaseId: params.lease.leaseId,
                revision: params.lease.revision,
                claimedByMachineId: params.target.materialization.machineId,
                claimedByMachineInstallationId: params.target.machineInstallationId,
            },
            select: {
                endpointId: true,
                endpointRevision: true,
                endpointWebhookContributionId: true,
                endpointHandlerActionId: true,
                endpointSourceInstanceId: true,
                targetPluginId: true,
                firstClaimAt: true,
                executionStartedAt: true,
                leaseExpiresAt: true,
                targetPluginVersion: true,
                endpoint: {
                    select: {
                        id: true,
                        routingKind: true,
                        enabled: true,
                        revokedAt: true,
                        releasedAt: true,
                        route: { select: { enabled: true, revokedAt: true, verifierKind: true } },
                    },
                },
            },
        });
        if (
            !current
            || !current.firstClaimAt
            || !isWorkerLeaseActive(current.leaseExpiresAt, now)
        ) {
            return LEASE_LOST_RENEW_RESULT;
        }
        if (current.executionStartedAt === null && !(await hasCurrentPluginWebhookPreEffectAuthorityTxV1({
            tx,
            accountId: params.accountId,
            current,
            target: params.target,
            serverIdentityId,
        }))) {
            return LEASE_LOST_RENEW_RESULT;
        }
        const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, params.accountId, "content");
        if (fence.status !== "ready") {
            return ACCOUNT_TRANSITION_RENEW_RESULT;
        }
        const maxClaimUntilMs = current.firstClaimAt.getTime() + PLUGIN_WEBHOOK_MAX_CONTINUOUS_CLAIM_MS_V1;
        if (now.getTime() >= maxClaimUntilMs) {
            return LEASE_LOST_RENEW_RESULT;
        }
        const expiresAt = new Date(Math.min(now.getTime() + PLUGIN_WEBHOOK_LEASE_MS_V1, maxClaimUntilMs));
        const executionStarts = params.transition === "executionStarted" && current.executionStartedAt === null;
        const updated = await tx.pluginWebhookDelivery.updateMany({
            where: {
                id: params.deliveryId,
                accountId: params.accountId,
                state: "claimed",
                leaseId: params.lease.leaseId,
                revision: params.lease.revision,
                leaseExpiresAt: workerLeaseActiveWhere(now),
            },
            data: {
                leaseExpiresAt: expiresAt,
                ...(executionStarts
                    ? { executionStartedAt: now, attemptCount: { increment: 1 } }
                    : {}),
                revision: { increment: 1 },
            },
        });
        if (updated.count !== 1) return LEASE_LOST_RENEW_RESULT;
        await markPluginWebhookAccountChangedInTxV1(tx, {
            accountId: params.accountId,
            pluginId: params.target.materialization.pluginId,
        });
        return Object.freeze({
            kind: "renewed" as const,
            revision: params.lease.revision + 1,
            expiresAtMs: expiresAt.getTime(),
        });
    }, { /* Webhook endpoint, credential and contribution authority is read before the Account fence. */ isolationLevel: "Serializable" });
}

export async function completePluginWebhookDeliveryV1(params: Readonly<{
    accountId: string;
    deliveryId: string;
    target: ClaimTargetV1;
    lease: LeaseIdentityV1;
    disposition: "accepted" | "ignored";
    now?: Date;
}>): Promise<PluginWebhookSettleResultV1> {
    const now = params.now ?? new Date();
    return await inTx(async (tx) => {
        const updated = await tx.pluginWebhookDelivery.updateMany({
            where: attemptCustodyWhereV1({
                accountId: params.accountId,
                deliveryId: params.deliveryId,
                target: params.target,
                lease: params.lease,
                now,
                execution: "started",
            }),
            data: {
                state: "succeeded",
                payload: getActivePrismaRuntime().DbNull,
                payloadBytes: 0n,
                ...clearLeaseFields(),
                lastErrorCode: null,
                automationAdmissionUnresolved: getActivePrismaRuntime().DbNull,
                terminalDisposition: params.disposition,
                succeededAt: now,
                payloadPurgeAt: null,
                metadataDeleteAt: new Date(now.getTime() + PLUGIN_WEBHOOK_SUCCESS_METADATA_RETENTION_MS_V1),
                revision: { increment: 1 },
            },
        });
        if (updated.count !== 1) return LEASE_LOST_SETTLE_RESULT;
        await markPluginWebhookAccountChangedInTxV1(tx, {
            accountId: params.accountId,
            pluginId: params.target.materialization.pluginId,
        });
        return SETTLED_SUCCEEDED_RESULT;
    });
}

export async function failPluginWebhookDeliveryV1(params: Readonly<{
    accountId: string;
    deliveryId: string;
    target: ClaimTargetV1;
    lease: LeaseIdentityV1;
    result: Readonly<{ kind: "retry" | "deadLetter"; code: string }>;
    /** Host-derived only; direct plugin Action results cannot author this. */
    automationAdmissionUnresolved?: PluginWebhookAutomationAdmissionUnresolvedV1;
    retryDelayMs?: number;
    random?: () => number;
    now?: Date;
}>): Promise<PluginWebhookSettleResultV1> {
    const now = params.now ?? new Date();
    if (params.retryDelayMs !== undefined && (
        !Number.isSafeInteger(params.retryDelayMs)
        || params.retryDelayMs < 1
        || params.retryDelayMs > DAY_MS
    )) {
        throw new TypeError("Plugin webhook retry delay must be an integer from 1 through one day");
    }
    if (params.automationAdmissionUnresolved !== undefined && params.result.kind !== "retry") {
        throw new TypeError("Plugin webhook unresolved Automation diagnostics require a retry result");
    }
    const automationAdmissionUnresolved = params.automationAdmissionUnresolved === undefined
        ? null
        : PluginWebhookAutomationAdmissionUnresolvedV1Schema.parse(params.automationAdmissionUnresolved);
    return await inTx(async (tx) => {
        const permitsPreExecutionContentUnavailable = params.result.kind === "deadLetter"
            && params.result.code === "content_unavailable";
        const custodyWhere = attemptCustodyWhereV1({
            accountId: params.accountId,
            deliveryId: params.deliveryId,
            target: params.target,
            lease: params.lease,
            now,
            execution: permitsPreExecutionContentUnavailable
                ? "startedOrPreExecutionContentUnavailable"
                : "started",
        });
        let deadLetter = params.result.kind === "deadLetter";
        let attemptCount = 0;
        if (!deadLetter) {
            const current = await tx.pluginWebhookDelivery.findFirst({
                where: custodyWhere,
                select: { attemptCount: true },
            });
            if (!current) return LEASE_LOST_SETTLE_RESULT;
            attemptCount = current.attemptCount;
            deadLetter = attemptCount >= PLUGIN_WEBHOOK_MAX_ATTEMPTS_V1;
        }
        const updated = await tx.pluginWebhookDelivery.updateMany({
            where: custodyWhere,
            data: deadLetter
                ? deadLetterMutation(
                    now,
                    params.result.code,
                    params.result.kind === "retry" ? automationAdmissionUnresolved : null,
                )
                : {
                    state: "queued",
                    ...clearLeaseFields(),
                    lastErrorCode: params.result.code,
                    automationAdmissionUnresolved: getActivePrismaRuntime().DbNull,
                    nextAttemptAt: new Date(now.getTime() + (
                        params.retryDelayMs ?? resolvePluginWebhookRetryDelayMsV1({
                            attempt: attemptCount,
                            ...(params.random ? { random: params.random } : {}),
                        })
                    )),
                    revision: { increment: 1 },
                },
        });
        if (updated.count !== 1) return LEASE_LOST_SETTLE_RESULT;
        await markPluginWebhookAccountChangedInTxV1(tx, {
            accountId: params.accountId,
            pluginId: params.target.materialization.pluginId,
        });
        return deadLetter ? SETTLED_DEAD_LETTER_RESULT : SETTLED_QUEUED_RESULT;
    });
}

export async function recoverExpiredPluginWebhookClaimsV1(params: Readonly<{
    now?: Date;
    batchSize?: number;
    accountId?: string;
}> = {}): Promise<Readonly<{ requeued: number; deadLettered: number }>> {
    const now = params.now ?? new Date();
    const batchSize = params.batchSize ?? DEFAULT_RECOVERY_BATCH_SIZE_V1;
    if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > MAX_RECOVERY_BATCH_SIZE_V1) {
        throw new TypeError("Plugin webhook claim recovery batch size must be an integer from 1 through 500");
    }
    const candidates = await inReadSnapshot(tx => tx.pluginWebhookDelivery.findMany({
        where: {
            state: "claimed",
            leaseExpiresAt: workerLeaseExpiredWhere(now),
            ...(params.accountId === undefined ? {} : { accountId: params.accountId }),
        },
        orderBy: [{ leaseExpiresAt: "asc" }, { id: "asc" }],
        take: batchSize,
        select: { id: true, accountId: true, targetPluginId: true, revision: true, attemptCount: true, executionStartedAt: true },
    }), { singleStatementRead: true });
    if (candidates.length === 0) return { requeued: 0, deadLettered: 0 };
    const prepared = candidates.map(candidate => ({
        ...candidate,
        retryDelayMs: resolveExpiredClaimRetryDelay(candidate),
    }));
    return await inTx(async (tx) => {
        const { requeued, deadLettered } = await writeExpiredPluginWebhookClaimsBatch(tx, prepared, now);
        const totalChanged = requeued + deadLettered;
        if (totalChanged > 0) {
            const changedPluginsByAccount = new Map<string, Set<string>>();
            const recordTarget = (accountId: string, pluginId: string) => {
                let plugins = changedPluginsByAccount.get(accountId);
                if (!plugins) {
                    plugins = new Set();
                    changedPluginsByAccount.set(accountId, plugins);
                }
                plugins.add(pluginId);
            };
            if (totalChanged === prepared.length) {
                for (const candidate of prepared) {
                    recordTarget(candidate.accountId, candidate.targetPluginId);
                }
            } else {
                const candidateById = new Map(prepared.map(item => [item.id, item] as const));
                for (const ids of portableQueryChunks({ values: prepared.map(item => item.id), bindingsPerValue: 1, fixedBindings: 1 })) {
                    const updatedRows = await tx.pluginWebhookDelivery.findMany({
                        where: { id: { in: [...ids] } },
                        select: { id: true, accountId: true, targetPluginId: true, revision: true, state: true },
                    });
                    for (const row of updatedRows) {
                        const before = candidateById.get(row.id);
                        if (before && row.revision > before.revision && row.state !== "claimed") {
                            recordTarget(row.accountId, row.targetPluginId);
                        }
                    }
                }
            }
            await markPluginWebhookAccountsChangedBatchInTxV1(tx, changedPluginsByAccount);
        }
        return { requeued, deadLettered };
    });
}

/**
 * The one lapsed-lease transition: work that never started is offered again at once
 * without charging an attempt; started work retries after its backoff or, once
 * attempts are exhausted, dead-letters. Callers: the claimant's next claim and the
 * hourly retention pass.
 */
function resolveExpiredClaimRetryDelay(candidate: Readonly<{ attemptCount: number; executionStartedAt: Date | null }>): number | null {
    if (candidate.executionStartedAt === null) return 0;
    if (candidate.attemptCount >= PLUGIN_WEBHOOK_MAX_ATTEMPTS_V1) return null;
    return resolvePluginWebhookRetryDelayMsV1({ attempt: candidate.attemptCount });
}

type WebhookMaintenanceTarget = Readonly<{ accountId: string; targetPluginId: string }>;
type WebhookMaintenanceRow = Readonly<{ id: string; revision: number }>;

function groupWebhookMaintenanceByTarget<T extends WebhookMaintenanceTarget>(rows: readonly T[]): Iterable<readonly [T, ...T[]]> {
    const byAccount = new Map<string, Map<string, [T, ...T[]]>>();
    const ordered: Array<[T, ...T[]]> = [];
    for (const row of rows) {
        let byPlugin = byAccount.get(row.accountId);
        if (!byPlugin) {
            byPlugin = new Map();
            byAccount.set(row.accountId, byPlugin);
        }
        const group = byPlugin.get(row.targetPluginId);
        if (group) {
            group.push(row);
        } else {
            const created: [T, ...T[]] = [row];
            byPlugin.set(row.targetPluginId, created);
            ordered.push(created);
        }
    }
    return ordered;
}

async function writeExpiredPluginWebhookClaimsBatch(
    tx: Tx,
    rows: readonly (WebhookMaintenanceTarget & WebhookMaintenanceRow & Readonly<{ retryDelayMs: number | null }>)[],
    now: Date,
): Promise<Readonly<{ requeued: number; deadLettered: number }>> {
    const retryRows: Array<WebhookMaintenanceTarget & WebhookMaintenanceRow & { nextAttemptAt: Date }> = [];
    const terminalRows: Array<WebhookMaintenanceTarget & WebhookMaintenanceRow> = [];
    for (const { id, accountId, targetPluginId, revision, retryDelayMs } of rows) {
        if (retryDelayMs === null) terminalRows.push({ id, accountId, targetPluginId, revision });
        else retryRows.push({ id, accountId, targetPluginId, revision, nextAttemptAt: new Date(now.getTime() + retryDelayMs) });
    }
    let deadLettered = 0;
    for (const chunk of portableQueryChunks({ values: terminalRows, bindingsPerValue: 4, fixedBindings: 16 })) {
        const result = await tx.pluginWebhookDelivery.updateMany({
            where: {
                state: "claimed",
                leaseExpiresAt: workerLeaseExpiredWhere(now),
                OR: chunk.map(({ id, accountId, targetPluginId, revision }) => ({
                    id,
                    accountId,
                    targetPluginId,
                    revision,
                })),
            },
            data: deadLetterMutation(now, "lease_expired"),
        });
        deadLettered += result.count;
    }

    let requeued = 0;
    if (retryRows.length > 0) {
        const { sql, identifier } = storageSql();
        const id = identifier("id");
        const accountId = identifier("accountId");
        const targetPluginId = identifier("targetPluginId");
        const revision = identifier("revision");
        const nextAttemptAt = identifier("nextAttemptAt");
        const clearedLease = sql.join(CLEAR_LEASE_FIELD_NAMES.map(field => sql.sql`${identifier(field)} = NULL`));
        const updatedAt = new Date();
        for (const chunk of portableQueryChunks({ values: retryRows, bindingsPerValue: 6, fixedBindings: 2 })) {
            const deadlines = sql.join(chunk.map(row => sql.sql`WHEN ${row.id} THEN ${row.nextAttemptAt}`), " ");
            const leases = sql.join(
                chunk.map(row => sql.sql`(${id} = ${row.id} AND ${accountId} = ${row.accountId} AND ${targetPluginId} = ${row.targetPluginId} AND ${revision} = ${row.revision})`),
                " OR ",
            );
            requeued += await tx.$executeRaw(sql.sql`
                UPDATE ${identifier("PluginWebhookDelivery")}
                SET ${identifier("state")} = 'queued',
                    ${identifier("lastErrorCode")} = CASE WHEN ${identifier("executionStartedAt")} IS NULL THEN NULL ELSE 'lease_expired' END,
                    ${clearedLease},
                    ${identifier("automationAdmissionUnresolved")} = NULL,
                    ${nextAttemptAt} = CASE ${id} ${deadlines} ELSE ${nextAttemptAt} END,
                    ${revision} = ${revision} + 1,
                    ${identifier("updatedAt")} = ${updatedAt}
                WHERE ${identifier("state")} = 'claimed'
                    AND ${identifier("leaseExpiresAt")} <= ${now}
                    AND (${leases})
            `);
        }
    }
    return { requeued, deadLettered };
}

async function writeExpiredPluginWebhookClaims(
    tx: Tx,
    target: WebhookMaintenanceTarget,
    rows: readonly (WebhookMaintenanceRow & Readonly<{ retryDelayMs: number | null }>)[],
    now: Date,
): Promise<Readonly<{ requeued: number; deadLettered: number }>> {
    const where = { accountId: target.accountId, targetPluginId: target.targetPluginId,
        state: "claimed", leaseExpiresAt: workerLeaseExpiredWhere(now) };
    const retryRows: Array<WebhookMaintenanceRow & { nextAttemptAt: Date }> = [];
    const terminalRows: WebhookMaintenanceRow[] = [];
    for (const { id, revision, retryDelayMs } of rows) {
        if (retryDelayMs === null) terminalRows.push({ id, revision });
        else retryRows.push({ id, revision, nextAttemptAt: new Date(now.getTime() + retryDelayMs) });
    }
    let deadLettered = 0;
    for (const chunk of portableQueryChunks({ values: terminalRows, bindingsPerValue: 2, fixedBindings: 16 })) {
        const result = await tx.pluginWebhookDelivery.updateMany({
            where: { ...where, OR: [...chunk] },
            data: deadLetterMutation(now, "lease_expired"),
        });
        deadLettered += result.count;
    }

    let requeued = 0;
    if (retryRows.length > 0) {
        const { sql, identifier } = storageSql();
        const id = identifier("id");
        const revision = identifier("revision");
        const nextAttemptAt = identifier("nextAttemptAt");
        const clearedLease = sql.join(CLEAR_LEASE_FIELD_NAMES.map(field => sql.sql`${identifier(field)} = NULL`));
        const updatedAt = new Date();
        for (const chunk of portableQueryChunks({ values: retryRows, bindingsPerValue: 4, fixedBindings: 4 })) {
            const deadlines = sql.join(chunk.map(row => sql.sql`WHEN ${row.id} THEN ${row.nextAttemptAt}`), " ");
            const leases = sql.join(chunk.map(row => sql.sql`(${id} = ${row.id} AND ${revision} = ${row.revision})`), " OR ");
            // These predicates keep the stored execution state and its retry decision at the same revision.
            requeued += await tx.$executeRaw(sql.sql`
                UPDATE ${identifier("PluginWebhookDelivery")}
                SET ${identifier("state")} = 'queued',
                    ${identifier("lastErrorCode")} = CASE WHEN ${identifier("executionStartedAt")} IS NULL THEN NULL ELSE 'lease_expired' END,
                    ${clearedLease},
                    ${identifier("automationAdmissionUnresolved")} = NULL,
                    ${nextAttemptAt} = CASE ${id} ${deadlines} ELSE ${nextAttemptAt} END,
                    ${revision} = ${revision} + 1,
                    ${identifier("updatedAt")} = ${updatedAt}
                WHERE ${identifier("accountId")} = ${target.accountId}
                    AND ${identifier("targetPluginId")} = ${target.targetPluginId}
                    AND ${identifier("state")} = 'claimed'
                    AND ${identifier("leaseExpiresAt")} <= ${now}
                    AND (${leases})
            `);
        }
    }
    return { requeued, deadLettered };
}

async function recoverExpiredPluginWebhookClaimTxV1(
    tx: Tx,
    candidate: WebhookMaintenanceTarget & WebhookMaintenanceRow &
        Readonly<{ attemptCount: number; executionStartedAt: Date | null }>,
    now: Date,
): Promise<"requeued" | "deadLettered" | "raced"> {
    const retryDelayMs = resolveExpiredClaimRetryDelay(candidate);
    const { requeued, deadLettered } = await writeExpiredPluginWebhookClaims(tx, candidate, [{ ...candidate, retryDelayMs }], now);
    if (requeued + deadLettered !== 1) return "raced";
    await markPluginWebhookAccountChangedInTxV1(tx, {
        accountId: candidate.accountId,
        pluginId: candidate.targetPluginId,
    });
    return deadLettered === 1 ? "deadLettered" : "requeued";
}

/**
 * Persists the dead-letter of queued work whose deadline has passed: custody expiry
 * (`metadataDeleteAt`) or a target proven offline for the maximum queued age. Claims
 * never offer such work, so persisting it is a projection step: the Account status
 * read runs it for its Account before reading, and the hourly retention pass runs it
 * for everyone else.
 */
export async function ageOverduePluginWebhookDeliveriesV1(params: Readonly<{
    now?: Date;
    batchSize?: number;
    accountId?: string;
}> = {}): Promise<Readonly<{ deadLettered: number }>> {
    const now = params.now ?? new Date();
    const batchSize = params.batchSize ?? DEFAULT_RECOVERY_BATCH_SIZE_V1;
    if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > MAX_RECOVERY_BATCH_SIZE_V1) {
        throw new TypeError("Plugin webhook queue aging batch size must be an integer from 1 through 500");
    }
    const offlineDeadline = new Date(now.getTime() - PLUGIN_WEBHOOK_MAX_QUEUED_AGE_MS_V1);
    const candidates = await inReadSnapshot(tx => tx.pluginWebhookDelivery.findMany({
        where: {
            ...(params.accountId === undefined ? {} : { accountId: params.accountId }),
            state: "queued",
            payloadBytes: { gt: 0n },
            OR: [
                {
                    nextAttemptAt: { lte: now },
                    offlineSinceAt: { lte: offlineDeadline },
                },
                { metadataDeleteAt: { lte: now } },
            ],
        },
        orderBy: [{ nextAttemptAt: "asc" }, { id: "asc" }],
        take: batchSize,
        select: {
            id: true,
            accountId: true,
            targetPluginId: true,
            revision: true,
            offlineSinceAt: true,
            metadataDeleteAt: true,
        },
    }), { singleStatementRead: true });
    if (candidates.length === 0) return { deadLettered: 0 };
    const offlineRows: typeof candidates = [];
    const retentionRows: typeof candidates = [];
    for (const candidate of candidates) {
        const overdue = candidate.offlineSinceAt !== null && candidate.offlineSinceAt <= offlineDeadline;
        (overdue ? offlineRows : retentionRows).push(candidate);
    }
    const deadLettered = await inTx(async (tx) => {
        let count = 0;
        for (const [code, rows] of [["target_offline", offlineRows], ["retention_expired", retentionRows]] as const) {
            for (const chunk of portableQueryChunks({ values: rows, bindingsPerValue: 6, fixedBindings: 16 })) {
                const updated = await tx.pluginWebhookDelivery.updateMany({
                    where: {
                        state: "queued",
                        payloadBytes: { gt: 0n },
                        OR: chunk.map(({ id, accountId, targetPluginId, revision, metadataDeleteAt }) => ({
                            id,
                            accountId,
                            targetPluginId,
                            revision,
                            metadataDeleteAt,
                            ...(metadataDeleteAt > now ? { nextAttemptAt: { lte: now } } : {}),
                        })),
                    },
                    data: deadLetterMutation(now, code),
                });
                count += updated.count;
            }
        }
        if (count > 0) {
            const changedPluginsByAccount = new Map<string, Set<string>>();
            const recordTarget = (accountId: string, pluginId: string) => {
                let plugins = changedPluginsByAccount.get(accountId);
                if (!plugins) {
                    plugins = new Set();
                    changedPluginsByAccount.set(accountId, plugins);
                }
                plugins.add(pluginId);
            };
            if (count === candidates.length) {
                for (const candidate of candidates) {
                    recordTarget(candidate.accountId, candidate.targetPluginId);
                }
            } else {
                const candidateById = new Map(candidates.map(item => [item.id, item] as const));
                for (const ids of portableQueryChunks({ values: candidates.map(item => item.id), bindingsPerValue: 1, fixedBindings: 1 })) {
                    const updatedRows = await tx.pluginWebhookDelivery.findMany({
                        where: { id: { in: [...ids] } },
                        select: { id: true, accountId: true, targetPluginId: true, revision: true, state: true },
                    });
                    for (const row of updatedRows) {
                        const before = candidateById.get(row.id);
                        if (before && row.revision > before.revision && row.state === "dead_letter") {
                            recordTarget(row.accountId, row.targetPluginId);
                        }
                    }
                }
            }
            await markPluginWebhookAccountsChangedBatchInTxV1(tx, changedPluginsByAccount);
        }
        return count;
    });
    return { deadLettered };
}
