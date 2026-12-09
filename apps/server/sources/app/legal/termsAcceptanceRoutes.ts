import { z } from 'zod/mini';
import { HAPPIER_CLOUD_TERMS_VERSION, HostedTermsOptInContextSchema, HostedTermsOptInInputSchema, HostedTermsOptInStatusSchema } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import type { Fastify } from '@/app/api/types';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { acceptHostedTermsOptInInTx, requiresHappierCloudTerms } from './termsAcceptance';
import { requirePresentUser, PresentUserRequiredResponseSchema } from '@/app/api/utils/requirePresentUser';

const PATH = '/v1/account/legal/terms-acceptance';

export function registerTermsAcceptanceRoutes(app: Fastify, env: NodeJS.ProcessEnv = process.env): void {
    app.get(PATH, { preHandler: app.authenticate, schema: {
        querystring: z.strictObject({ context: HostedTermsOptInContextSchema }),
        response: { 200: HostedTermsOptInStatusSchema },
    } }, async (request, reply) => {
        if (!requiresHappierCloudTerms(env)) return reply.send({ accepted: true });
        const row = await inReadSnapshot(tx => tx.accountLegalAcceptance.findFirst({
            where: { accountId: request.userId, termsVersion: HAPPIER_CLOUD_TERMS_VERSION, context: request.query.context },
            select: { id: true },
        }));
        return reply.send({ accepted: row !== null });
    });
    app.post(PATH, { preHandler: requiresHappierCloudTerms(env) ? [app.authenticate, requirePresentUser] : app.authenticate, schema: {
        body: HostedTermsOptInInputSchema,
        response: { 200: HostedTermsOptInStatusSchema, 403: z.union([PresentUserRequiredResponseSchema,
            z.strictObject({ error: z.literal('terms_acceptance_required') }),
        ]) },
    } }, async (request, reply) => {
        if (request.body.context === 'backup_vault' && requiresHappierCloudTerms(env)) {
            return reply.code(403).send({ error: 'terms_acceptance_required' });
        }
        await inTx(tx => acceptHostedTermsOptInInTx(tx, {
            accountId: request.userId,
            context: request.body.context,
            acceptance: request.body.termsAcceptance,
            env,
        }));
        return reply.send({ accepted: true });
    });
}
