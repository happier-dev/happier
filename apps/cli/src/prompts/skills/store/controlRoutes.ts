import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod/mini';
import { EnsureSkillSessionDirInputSchema, EnsureSkillSessionDirResultSchema, SkillOwnerKeySchema, skillOwnerKind, type SkillStore } from './skillStore';
import { SessionStartedSuccessReportSchema } from '@/daemon/sessions/sessionStartedReportSchema';
import { bindTrackedSessionIdentity, adoptTrackedSessionRunnerIdentity, resolveSessionReportTrackedCorrelation } from '@/daemon/sessions/sessionReportCorrelation';
import type { TrackedSession } from '@/daemon/types';
import { configuration } from '@/configuration';
import { registerExternalSessionIdentity } from '@/daemon/sessions/onHappySessionWebhook';
import type { SkillUsageRecorder } from './skillUsage';
import type { TrackedSessionMap } from '@/daemon/sessions/sessionTrackingKey';
import { DAEMON_CONTROL_HOME_PROFILE_HEADER } from '@/daemon/controlHttp';

export const SKILL_SESSION_DIR_PATH = '/skills/session-dir';
export const SKILL_SESSION_DIR_RELEASE_PATH = '/skills/session-dir/release';
export const SKILL_USAGE_PATH = '/skills/usage';
export const SkillSessionDirUnavailableSchema = z.strictObject({
    errorCode: z.literal('skills_unavailable'),
    cause: z.enum(['daemon_shutting_down', 'skill_store_unavailable', 'skill_parent_identity_missing',
        'skill_session_identity_mismatch', 'skill_session_correlation_refused', 'skill_session_identity_unavailable',
        'skill_session_tracking_unavailable', 'skill_session_registration_failed']),
});
export const RecordSkillUseInputSchema = z.strictObject({
    skillIds: z.array(z.string().check(z.minLength(1))),
    account: z.strictObject({ accountId: z.string().check(z.minLength(1)), serverHttpBaseUrl: z.string().check(z.url()) }),
});
export const RecordSkillUseResultSchema = z.strictObject({ ok: z.literal(true) });
export const SkillSessionStartupIdentitySchema = (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(z.pick(SessionStartedSuccessReportSchema, { metadata: true }), { pid: z.number().check(z.int(), z.positive()) }));
export const SkillSessionDirControlRequestSchema = (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(EnsureSkillSessionDirInputSchema, {
    startupIdentity: z.optional(SkillSessionStartupIdentitySchema),
}));
export const ReleaseSkillSessionDirInputSchema = z.strictObject({ ownerKey: SkillOwnerKeySchema }).check(z.refine(
    ({ ownerKey }) => skillOwnerKind(ownerKey) === 'detached_run',
    { message: 'Only detached Run skill folders are released through this route' },
));
export const ReleaseSkillSessionDirResultSchema = z.strictObject({ ok: z.literal(true) });
export function registerSkillControlRoutes(app: FastifyInstance, input: Readonly<{
    skillStore?: SkillStore;
    skillUsageRecorder?: SkillUsageRecorder;
    getChildren: () => TrackedSession[];
    trackedSessionsByKey?: TrackedSessionMap;
    requireAuth: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
    isShuttingDown: () => boolean;
}>): void {
    app.withTypeProvider<ZodTypeProvider>().post(SKILL_USAGE_PATH, {
        schema: { body: RecordSkillUseInputSchema, response: { 200: RecordSkillUseResultSchema,
            503: z.strictObject({ errorCode: z.literal('skills_unavailable') }) } },
        preHandler: input.requireAuth,
    }, async (request, reply) => {
        if (input.isShuttingDown() || !input.skillUsageRecorder) return reply.code(503).send({ errorCode: 'skills_unavailable' });
        const serverId = request.headers[DAEMON_CONTROL_HOME_PROFILE_HEADER];
        if (serverId === undefined) await input.skillUsageRecorder.recordSkillUse(request.body);
        else if (typeof serverId === 'string') await input.skillUsageRecorder.recordSkillUse({
            ...request.body, account: { ...request.body.account, serverId },
        });
        return { ok: true as const };
    });
    app.withTypeProvider<ZodTypeProvider>().post(SKILL_SESSION_DIR_PATH, {
        schema: { body: SkillSessionDirControlRequestSchema, response: { 200: EnsureSkillSessionDirResultSchema,
            503: SkillSessionDirUnavailableSchema } },
        preHandler: input.requireAuth,
    }, async (request, reply) => {
        const unavailable = (cause: z.infer<typeof SkillSessionDirUnavailableSchema>['cause']) =>
            reply.code(503).send({ errorCode: 'skills_unavailable' as const, cause });
        if (input.isShuttingDown()) return unavailable('daemon_shutting_down');
        if (!input.skillStore) return unavailable('skill_store_unavailable');
        const { startupIdentity, ...content } = request.body;
        // Only a Session-owned Run uses its parent's existing process custody.
        // A detached Run owns `runs/<id>` and deliberately has no Session identity.
        const owner = skillOwnerKind(content.ownerKey);
        if (owner === 'session_run' && !startupIdentity) return unavailable('skill_parent_identity_missing');
        if (owner === 'detached_run' && startupIdentity) return unavailable('skill_session_identity_mismatch');
        if (startupIdentity) {
            const { metadata, pid } = startupIdentity;
            if (!metadata || typeof metadata !== 'object' || metadata.hostPid !== pid || typeof metadata.path !== 'string'
                || (metadata.happyHomeDir && metadata.happyHomeDir !== configuration.happyHomeDir)) {
                return unavailable('skill_session_identity_mismatch');
            }
            const sessionId = content.ownerKey.split('/')[0]!;
            const correlated = await resolveSessionReportTrackedCorrelation({ metadata, pid, sessionId,
                trackedSessionsByKey: new Map(input.getChildren().map(tracked => [tracked.trackingKey, tracked])),
                // Identity binding must not claim or settle the readiness waiter.
                spawnAwaiterByKey: new Map(),
            });
            if (correlated.kind === 'refused') {
                return unavailable('skill_session_correlation_refused');
            }
            if (correlated.kind === 'matched') {
                if (!input.getChildren().includes(correlated.tracked)
                    || correlated.tracked.reportMarkerCustody?.retiring
                    || !bindTrackedSessionIdentity(correlated.tracked, sessionId)) {
                    return unavailable('skill_session_identity_unavailable');
                }
                if ('cancellationIdentity' in correlated) {
                    adoptTrackedSessionRunnerIdentity(correlated.tracked, correlated.cancellationIdentity);
                }
            } else {
                if (!input.trackedSessionsByKey) return unavailable('skill_session_tracking_unavailable');
                const tracked = await registerExternalSessionIdentity({ trackedSessionsByKey: input.trackedSessionsByKey, pid, sessionId, metadata });
                if (!tracked) {
                    return unavailable('skill_session_registration_failed');
                }
            }
        }
        return input.skillStore.ensureSkillSessionDir(content);
    });
    app.withTypeProvider<ZodTypeProvider>().post(SKILL_SESSION_DIR_RELEASE_PATH, {
        schema: { body: ReleaseSkillSessionDirInputSchema, response: { 200: ReleaseSkillSessionDirResultSchema,
            503: SkillSessionDirUnavailableSchema } },
        preHandler: input.requireAuth,
    }, async (request, reply) => {
        const unavailable = (cause: z.infer<typeof SkillSessionDirUnavailableSchema>['cause']) =>
            reply.code(503).send({ errorCode: 'skills_unavailable' as const, cause });
        if (input.isShuttingDown()) return unavailable('daemon_shutting_down');
        if (!input.skillStore) return unavailable('skill_store_unavailable');
        await input.skillStore.releaseSkillSessionDirs(request.body.ownerKey);
        return { ok: true as const };
    });
}
