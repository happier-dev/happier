import { isDeepStrictEqual } from "node:util";
import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod/mini";
import { hostedVoiceProviderUsageReportSchema, hostedVoiceProviderUsageSchema } from "@happier-dev/protocol/voice/hostedVoice";
import { afterTx, inTx } from "@/storage/inTx";
import { reopenVoiceDayInTx } from "@/app/economics/operatorVoiceSettlementCoverage";
import { inHostedVoiceLeaseWrite } from "@/app/voice/inHostedVoiceWrite";
import { getHostedVoiceLeaseRecoveryDeadlineMs, hostedVoiceHeartbeatCutoff, hostedVoiceImageInputBindingRef,
    mergeHostedVoiceProviderUsage, readSettledHostedVoiceProviderUsage, storeHostedVoiceProviderUsage,
    voiceReconnectWindowMs, wakeHostedVoiceConversationAfterCommit } from "@/app/voice/hostedVoiceLeaseLifecycle";
import { hostedRealtimeBridgeProviderId } from "@/voice/providers/hostedRealtimeBridge";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { Fastify } from "../../types";
import { voiceProviderConversationIdSchema, voiceSessionLeaseIdSchema } from "./voiceSessionLifecycleSchemas";

const digest = (secret: string) => createHash("sha256").update(secret).digest();
const params = z.object({ leaseId: voiceSessionLeaseIdSchema });
const duration = z.number().check(z.int(), z.minimum(0), z.maximum(2_147_483_647));
const timestamp = z.number().check(z.int(), z.minimum(0), z.maximum(8.64e15));
const reportedUsage = { sessionId: voiceProviderConversationIdSchema, durationSeconds: duration,
    providerUsage: z.optional(hostedVoiceProviderUsageReportSchema) };
const ok = z.object({ ok: z.literal(true) });
const refusal = z.object({ ok: z.literal(false), reason: z.string() });
const response = { 200: ok, 401: refusal, 404: refusal, 503: refusal };
const notFound = { ok: false, reason: "not_found" } as const;

export function registerVoiceBridgeLeaseRoutes(
    app: Fastify,
    onLeaseCommitted?: (deadlineMs: number) => void,
    secret = process.env.VOICE_BRIDGE_INTERNAL_SECRET?.trim(),
): void {
    const authorize = async (request: FastifyRequest, reply: FastifyReply) => {
        if (!secret) return reply.code(503).send({ ok: false, reason: "misconfigured" });
        const token = request.headers.authorization?.match(/^Bearer (\S+)$/i)?.[1];
        if (!token || !timingSafeEqual(digest(token), digest(secret))) {
            return reply.code(401).send({ ok: false, reason: "unauthorized" });
        }
    };
    const path = "/internal/voice/leases/:leaseId";
    const forProvider = (id: string) => ({ id, providerId: hostedRealtimeBridgeProviderId });
    const admitted = (id: string, sessionId: string) => ({
        ...forProvider(id), providerConversationId: sessionId, endedAt: null, conversation: null,
    });
    const matchesSocket = (lease: { providerId: string | null; providerConversationId: string | null }, sessionId: string) =>
        lease.providerId === hostedRealtimeBridgeProviderId && lease.providerConversationId === sessionId;

    app.post(`${path}/claim`, {
        onRequest: authorize,
        schema: {
            params,
            body: z.object({ sessionId: voiceProviderConversationIdSchema }),
            response: {
                ...response, 200: z.object({ ok: z.literal(true), reservedSeconds: duration, attestedDurationSeconds: duration,
                    providerUsage: hostedVoiceProviderUsageSchema, supportsImageInput: z.optional(z.literal(true)) }), 409: refusal,
            },
        },
    }, async (request, reply) => {
        const { leaseId } = request.params;
        const { sessionId } = request.body;
        const result = await inTx(async tx => {
            const now = new Date();
            const available = { ...forProvider(leaseId), expiresAt: { gt: now }, conversation: null };
            const lease = await tx.voiceSessionLease.findFirst({
                where: available,
                select: {
                    reservedSeconds: true, attestedDurationSeconds: true, claimedAt: true,
                    endedAt: true, providerConversationId: true, providerUsage: true, expiresAt: true,
                    providerBindingRef: true, accountId: true, purpose: true,
                },
            });
            if (!lease) return notFound;
            const conflict = { ok: false, reason: "already_claimed" } as const;
            if (lease.providerConversationId !== null && lease.endedAt === null) return conflict;
            if (lease.endedAt && lease.endedAt.getTime() + voiceReconnectWindowMs <= now.getTime()) return notFound;
            const attestedDurationSeconds = lease.attestedDurationSeconds ?? 0;
            if (attestedDurationSeconds >= lease.reservedSeconds) return notFound;

            // The observed expiry also makes a concurrent unclaimed release win if it writes first.
            // The previous socket id fences late reports and simultaneous reconnects.
            const claimedAt = lease.claimedAt ?? now;
            const accumulatedUsage = mergeHostedVoiceProviderUsage(lease.providerUsage);
            const claim = await tx.voiceSessionLease.updateMany({
                where: {
                    ...available, expiresAt: lease.expiresAt,
                    providerConversationId: lease.providerConversationId, endedAt: lease.endedAt,
                },
                data: {
                    providerConversationId: sessionId, claimedAt,
                    attestedDurationSeconds, endedAt: null, lastHeartbeatAt: now,
                    ...(lease.providerUsage === null ? {} : {
                        // A new socket has its own billable time.
                        providerUsage: storeHostedVoiceProviderUsage(lease.providerUsage, accumulatedUsage, { type: "claim" }),
                    }),
                },
            });
            if (claim.count === 0) return conflict;
            wakeHostedVoiceConversationAfterCommit(tx, [lease]);
            const providerUsage = lease.claimedAt === null
                ? { ...accumulatedUsage, modelRequestCount: 0 }
                : accumulatedUsage;
            if (onLeaseCommitted) {
                afterTx(tx, () => onLeaseCommitted(getHostedVoiceLeaseRecoveryDeadlineMs({ claimedAt, lastHeartbeatAt: now })));
            }
            return { ok: true, reservedSeconds: lease.reservedSeconds, attestedDurationSeconds, providerUsage,
                ...(lease.providerBindingRef === hostedVoiceImageInputBindingRef ? { supportsImageInput: true as const } : {}),
            } as const;
        });
        if (result.ok) return reply.send(result);
        return reply.code(result.reason === "already_claimed" ? 409 : 404).send(result);
    });

    app.post(`${path}/heartbeat`, {
        onRequest: authorize,
        schema: { params, body: z.object({ ...reportedUsage, billableForMs: z.optional(duration) }), response },
    }, async (request, reply) => {
        const { leaseId } = request.params;
        const { sessionId, durationSeconds, billableForMs, providerUsage } = request.body;
        const found = await inHostedVoiceLeaseWrite(leaseId, "heartbeat", async (tx, lease) => {
            const now = new Date();
            const lastContact = lease.lastHeartbeatAt ?? lease.claimedAt;
            if (!matchesSocket(lease, sessionId) || lease.endedAt || lease.expiresAt <= now
                || !lastContact || lastContact <= hostedVoiceHeartbeatCutoff(now)) return false;
            // Keep receipt and billing cutoff paired with the newer attestation.
            if (durationSeconds < (lease.attestedDurationSeconds ?? 0) || durationSeconds > lease.reservedSeconds) return true;
            await tx.voiceSessionLease.updateMany({
                where: admitted(leaseId, sessionId),
                data: { attestedDurationSeconds: durationSeconds,
                    lastHeartbeatAt: now,
                    providerUsage: storeHostedVoiceProviderUsage(
                        lease.providerUsage, mergeHostedVoiceProviderUsage(lease.providerUsage, providerUsage),
                        { type: "heartbeat", billableThroughMs: billableForMs === undefined ? null : now.getTime() + billableForMs },
                    ),
                },
            });
            return true;
        });
        // Repeated or out-of-order reports are safe no-ops.
        return found ? reply.send({ ok: true as const }) : reply.code(404).send(notFound);
    });

    app.post(`${path}/close`, {
        onRequest: authorize,
        schema: {
            params,
            body: z.object({ ...reportedUsage, startedAtMs: timestamp, endedAtMs: timestamp }),
            response,
        },
    }, async (request, reply) => {
        const { leaseId } = request.params;
        const { sessionId, durationSeconds, startedAtMs, endedAtMs, providerUsage } = request.body;
        if (endedAtMs < startedAtMs) return reply.code(404).send(notFound);
        const found = await inHostedVoiceLeaseWrite(leaseId, "close", async (tx, lease) => {
            if (!matchesSocket(lease, sessionId) || !lease.claimedAt) return false;
            if (lease.endedAt) {
                // The Home ended this call first, from the last report. Its seconds stand; what it used since then is still a cost.
                if (providerUsage) {
                    const stored = storeHostedVoiceProviderUsage(
                        lease.providerUsage, mergeHostedVoiceProviderUsage(lease.providerUsage, providerUsage), { type: "close" },
                    );
                    if (isDeepStrictEqual(lease.providerUsage, stored)) return true;
                    await tx.voiceSessionLease.updateMany({ where: { ...forProvider(leaseId), providerConversationId: sessionId },
                        data: { providerUsage: stored } });
                    const settled = await tx.voiceConversation.findFirst({ where: { leaseId, providerConversationId: sessionId },
                        select: { id: true, accountId: true, createdAt: true } });
                    if (settled) {
                        await tx.voiceConversation.updateMany({ where: { id: settled.id },
                            data: { providerUsage: readSettledHostedVoiceProviderUsage(stored) } });
                        await reopenVoiceDayInTx(tx, settled.accountId, settled.createdAt);
                    }
                }
                return true;
            }
            const endedAt = new Date(Math.max(lease.claimedAt.getTime(), Math.min(endedAtMs, Date.now(), lease.expiresAt.getTime())));
            const close = await tx.voiceSessionLease.updateMany({
                where: admitted(leaseId, sessionId),
                data: {
                    attestedDurationSeconds: Math.min(lease.reservedSeconds, Math.max(lease.attestedDurationSeconds ?? 0, durationSeconds)),
                    ...(providerUsage === undefined ? {} : {
                        providerUsage: storeHostedVoiceProviderUsage(
                            lease.providerUsage, mergeHostedVoiceProviderUsage(lease.providerUsage, providerUsage), { type: "close" },
                        ),
                    }),
                    endedAt,
                },
            });
            if (close.count > 0) {
                wakeHostedVoiceConversationAfterCommit(tx, [lease]);
                if (onLeaseCommitted) {
                    afterTx(tx, () => onLeaseCommitted(getHostedVoiceLeaseRecoveryDeadlineMs({ expiresAt: lease.expiresAt, endedAt })));
                }
            }
            return true;
        });
        return found ? reply.send({ ok: true as const }) : reply.code(404).send(notFound);
    });
}
