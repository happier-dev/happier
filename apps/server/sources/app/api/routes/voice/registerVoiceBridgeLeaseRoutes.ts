import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod/mini";
import { emptyHostedVoiceProviderUsage, hostedVoiceProviderUsageSchema } from "@happier-dev/protocol/voice/hostedVoice";
import { afterTx, inTx } from "@/storage/inTx";
import { inHostedVoiceLeaseWrite } from "@/app/voice/inHostedVoiceWrite";
import { hostedVoiceLeaseHeartbeatWhere, mergeHostedVoiceProviderUsage, voiceReconnectWindowMs } from "@/app/voice/hostedVoiceLeaseLifecycle";
import { hostedRealtimeBridgeProviderId } from "@/voice/providers/hostedRealtimeBridge";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { Fastify } from "../../types";
import { voiceProviderConversationIdSchema, voiceSessionLeaseIdSchema } from "./voiceSessionLifecycleSchemas";

const digest = (secret: string) => createHash("sha256").update(secret).digest();
const params = z.object({ leaseId: voiceSessionLeaseIdSchema });
const duration = z.number().check(z.int(), z.minimum(0), z.maximum(2_147_483_647));
const timestamp = z.number().check(z.int(), z.minimum(0), z.maximum(8.64e15));
const reportedUsage = { sessionId: voiceProviderConversationIdSchema, durationSeconds: duration,
    providerUsage: z.optional(hostedVoiceProviderUsageSchema) };
const ok = z.object({ ok: z.literal(true) });
const refusal = z.object({ ok: z.literal(false), reason: z.string() });
const response = { 200: ok, 401: refusal, 404: refusal, 503: refusal };
const notFound = { ok: false, reason: "not_found" } as const;

export function registerVoiceBridgeLeaseRoutes(app: Fastify, onLeaseCommitted?: () => void): void {
    const authorize = async (request: FastifyRequest, reply: FastifyReply) => {
        const secret = process.env.VOICE_BRIDGE_INTERNAL_SECRET?.trim();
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

    app.post(`${path}/claim`, {
        onRequest: authorize,
        schema: {
            params,
            body: z.object({ sessionId: voiceProviderConversationIdSchema }),
            response: {
                ...response, 200: z.object({ ok: z.literal(true), reservedSeconds: duration, attestedDurationSeconds: duration,
                    providerUsage: hostedVoiceProviderUsageSchema }), 409: refusal,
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
            const claim = await tx.voiceSessionLease.updateMany({
                where: {
                    ...available, expiresAt: lease.expiresAt,
                    providerConversationId: lease.providerConversationId, endedAt: lease.endedAt,
                },
                data: {
                    providerConversationId: sessionId, claimedAt: lease.claimedAt ?? now,
                    attestedDurationSeconds, endedAt: null, lastHeartbeatAt: now,
                },
            });
            if (claim.count === 0) return conflict;
            const providerUsage = lease.providerUsage === null ? emptyHostedVoiceProviderUsage
                : hostedVoiceProviderUsageSchema.parse(lease.providerUsage);
            if (onLeaseCommitted) afterTx(tx, onLeaseCommitted);
            return { ok: true, reservedSeconds: lease.reservedSeconds, attestedDurationSeconds, providerUsage } as const;
        });
        if (result.ok) return reply.send(result);
        return reply.code(result.reason === "already_claimed" ? 409 : 404).send(result);
    });

    app.post(`${path}/heartbeat`, {
        onRequest: authorize,
        schema: { params, body: z.object(reportedUsage), response },
    }, async (request, reply) => {
        const { leaseId } = request.params;
        const { sessionId, durationSeconds, providerUsage } = request.body;
        const found = await inHostedVoiceLeaseWrite(leaseId, async tx => {
            const now = new Date();
            const where = { ...admitted(leaseId, sessionId), ...hostedVoiceLeaseHeartbeatWhere(now, "live"), expiresAt: { gt: now } };
            const lease = await tx.voiceSessionLease.findFirst({ where,
                select: { reservedSeconds: true, attestedDurationSeconds: true, providerUsage: true } });
            if (!lease) return false;
            if (durationSeconds > lease.reservedSeconds) return true;
            await tx.voiceSessionLease.updateMany({
                where,
                data: { attestedDurationSeconds: Math.max(lease.attestedDurationSeconds ?? 0, durationSeconds),
                    lastHeartbeatAt: now, providerUsage: mergeHostedVoiceProviderUsage(lease.providerUsage, providerUsage) },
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
        const found = await inHostedVoiceLeaseWrite(leaseId, async tx => {
            const lease = await tx.voiceSessionLease.findFirst({
                where: { ...forProvider(leaseId), providerConversationId: sessionId },
                select: { claimedAt: true, endedAt: true, expiresAt: true, reservedSeconds: true, attestedDurationSeconds: true, providerUsage: true },
            });
            if (!lease?.claimedAt) return false;
            if (lease.endedAt) return true;
            const close = await tx.voiceSessionLease.updateMany({
                where: admitted(leaseId, sessionId),
                data: {
                    attestedDurationSeconds: Math.min(lease.reservedSeconds, Math.max(lease.attestedDurationSeconds ?? 0, durationSeconds)),
                    providerUsage: mergeHostedVoiceProviderUsage(lease.providerUsage, providerUsage),
                    endedAt: new Date(Math.max(lease.claimedAt.getTime(), Math.min(endedAtMs, Date.now(), lease.expiresAt.getTime()))),
                },
            });
            if (close.count > 0 && onLeaseCommitted) afterTx(tx, onLeaseCommitted);
            return true;
        });
        return found ? reply.send({ ok: true as const }) : reply.code(404).send(notFound);
    });
}
