import { z } from 'zod/mini';
import { ScheduledMediaWorkerRecipientSchema } from '@happier-dev/protocol/artifacts/scheduledMediaKeyHandoff';
import type { Fastify } from '@/app/api/types';
import { readConfiguredGrowthWorkerRecipientPublic } from '@/app/growth/growthWorkerRecipient';

/** The authenticated Home boundary publishes the recipient used at schedule time. */
export function registerScheduledArtifactRecipientRoute(app: Fastify): void {
    app.get('/v1/artifacts/scheduled-media/recipient', {
        preHandler: app.authenticate,
        schema: { response: {
            200: ScheduledMediaWorkerRecipientSchema,
            503: z.object({ error: z.literal('growth_worker_recipient_unavailable') }),
        } },
    }, async (_request, reply) => {
        const recipient = readConfiguredGrowthWorkerRecipientPublic();
        return recipient ? reply.code(200).send(recipient)
            : reply.code(503).send({ error: 'growth_worker_recipient_unavailable' });
    });
}
