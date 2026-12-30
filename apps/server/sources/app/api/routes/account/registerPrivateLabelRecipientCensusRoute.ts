import { z } from 'zod/mini';
import { ACCOUNT_ENCRYPTION_SEAL_RECIPIENT_V1 } from '@happier-dev/protocol/account/encryptionMode';

import {
    PrivateLabelRecipientCensusRequestV1Schema,
    PrivateLabelRecipientCensusResponseV1Schema,
    PRIVATE_LABEL_RECIPIENT_CENSUS_PATH,
    ACCOUNT_DIRECTORY_PRIVATE_LABEL_RECIPIENT_CENSUS_PATH,
} from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';

import { AccountRouteAuthenticationForbiddenResponseSchema } from '@/app/api/utils/enableAuthentication';
import { resolveEffectiveAccountEncryptionModeFromAccountRow } from '@/app/encryption/accountEncryptionMode';
import {
    projectPrivateLabelRecipientCensusInTx,
    type PrivateLabelRecipientCensusPurpose,
} from '@/app/encryption/savedSecretRecipientEnvelopeCensus';
import {
    qualifyTeamOperationAuthenticationInTx,
    readTeamOperationAuthenticationFromRequest,
    resolveTeamActorContextInTx,
    type TeamActorContext,
} from '@/app/teams/actorContext';
import { readOwnTeamUsageNamesAudienceInTx } from '@/app/teams/usageNames';
import { areTeamCredentialAccountGrantSubjectsEligibleInTx } from '@/app/teams/credentials/resourceAccountGrantEligibility';
import { AccountStatus } from '@/storage/enums.generated';
import { inReadSnapshot } from '@/storage/inTx';
import type { Fastify } from '../../types';

const PrivateLabelRecipientCensusErrorV1Schema = z.strictObject({
    error: z.enum(['forbidden', 'encryption_unavailable', 'invalid_request']),
});

export { PRIVATE_LABEL_RECIPIENT_CENSUS_PATH, ACCOUNT_DIRECTORY_PRIVATE_LABEL_RECIPIENT_CENSUS_PATH }
    from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';

async function admitTeamRecipientCensusReadInTx(
    tx: Parameters<typeof resolveTeamActorContextInTx>[0],
    input: Readonly<{ teamId: string; accountId: string; request: Parameters<typeof readTeamOperationAuthenticationFromRequest>[0] }>,
): Promise<TeamActorContext | null> {
    const context = await resolveTeamActorContextInTx(tx, { teamId: input.teamId, actorAccountId: input.accountId });
    if (!context || !context.readsTeamForRecovery) return null;
    if (context.ownerRequired && context.homeAuthority.manageAllTeams) return context;
    const qualification = await qualifyTeamOperationAuthenticationInTx(tx, {
        context,
        ...readTeamOperationAuthenticationFromRequest(input.request),
    });
    return qualification.ok ? context : null;
}

/** Register one authenticated projection of the canonical census handler. */
function registerRecipientCensusRoute(app: Fastify, input: Readonly<{
    path: string;
    /** Directory credentials may only prepare labels whose audience is themselves. */
    accountDirectoryOnly: boolean;
}>): void {
    app.post(input.path, {
        ...(input.accountDirectoryOnly ? { config: { allowAccountDirectoryToken: true as const } } : {}),
        preHandler: input.accountDirectoryOnly ? [app.authenticate] : app.authenticate,
        schema: {
            body: PrivateLabelRecipientCensusRequestV1Schema,
            querystring: z.object({ recipient: z.optional(z.string()) }),
            response: {
                200: PrivateLabelRecipientCensusResponseV1Schema,
                400: PrivateLabelRecipientCensusErrorV1Schema,
                // `app.authenticate` can refuse the wrong credential class
                // before this handler with its canonical person-required body.
                403: z.union([
                    PrivateLabelRecipientCensusErrorV1Schema,
                    AccountRouteAuthenticationForbiddenResponseSchema,
                ]),
                409: PrivateLabelRecipientCensusErrorV1Schema,
            },
        },
    }, async (request, reply) => {
        const { owner } = request.body;
        // Directory credentials can prepare their own Account labels.
        if (input.accountDirectoryOnly && owner.kind !== 'account') {
            return reply.code(403).send({ error: 'forbidden' });
        }
        const result = await inReadSnapshot(async tx => {
            if (owner.kind === 'account' && owner.accountId !== request.userId) {
                return { kind: 'forbidden' } as const;
            }
            if (owner.kind === 'team') {
                const admitted = await admitTeamRecipientCensusReadInTx(tx, {
                    teamId: owner.teamId,
                    accountId: request.userId,
                    request,
                });
                if (!admitted) return { kind: 'forbidden' } as const;
            }
            const managers = owner.kind === 'team_managers' ? await readOwnTeamUsageNamesAudienceInTx(tx, {
                teamId: owner.teamId, actorAccountId: request.userId,
                authentication: readTeamOperationAuthenticationFromRequest(request),
            }) : undefined;
            if (managers === null) return { kind: 'forbidden' } as const;
            const author = await tx.account.findUnique({
                where: { id: request.userId },
                select: { encryptionMode: true, status: true },
            });
            let accountIds = managers;
            if (owner.kind === 'account_audience') {
                if (author?.status !== AccountStatus.active) return { kind: 'forbidden' } as const;
                const existing = await tx.teamCredentialResource.findFirst({
                    where: { id: owner.resourceId, custodianAccountId: request.userId, teamId: null },
                    select: { accountGrants: { select: { accountId: true } } },
                });
                const eligible = await areTeamCredentialAccountGrantSubjectsEligibleInTx(tx, {
                    custodianAccountId: request.userId,
                    accountIds: owner.accountIds,
                    ...(existing ? { existingAccountGrants: existing.accountGrants } : {}),
                });
                if (!eligible) return { kind: 'forbidden' } as const;
                accountIds = owner.accountIds;
            }
            const mode = author && resolveEffectiveAccountEncryptionModeFromAccountRow(author);
            if (!mode || mode.status !== 'ready') return { kind: 'encryption_unavailable' } as const;
            const teamIds = owner.kind === 'team' ? [owner.teamId] : [];
            let purpose: PrivateLabelRecipientCensusPurpose = 'classical';
            if (request.query?.recipient === ACCOUNT_ENCRYPTION_SEAL_RECIPIENT_V1) {
                purpose = mode.mode === 'e2ee' && owner.kind !== 'account' ? 'team-seal' : 'seal';
            }
            const census = await projectPrivateLabelRecipientCensusInTx(tx, {
                ownerAccountId: request.userId, teamIds, purpose, ...(accountIds ? { accountIds } : {}),
                ...(owner.kind === 'account_audience' ? { includeUnencryptedAccountIds: true } : {}),
            });
            return { kind: 'ready' as const, contentEncryptionMode: mode.mode, census };
        });
        if (result.kind === 'forbidden') return reply.code(403).send({ error: 'forbidden' });
        if (result.kind === 'encryption_unavailable') return reply.code(409).send({ error: 'encryption_unavailable' });
        return reply.send({
            contentEncryptionMode: result.contentEncryptionMode,
            ...result.census,
        });
    });
}

/** Home authorizes the label audience before projecting its current recipient keys. */
export function registerPrivateLabelRecipientCensusRoute(app: Fastify): void {
    registerRecipientCensusRoute(app, {
        path: PRIVATE_LABEL_RECIPIENT_CENSUS_PATH,
        accountDirectoryOnly: false,
    });
}

/** Directory transport reuses the same handler but can prepare Account labels only. */
export function registerAccountDirectoryPrivateLabelRecipientCensusRoute(app: Fastify): void {
    registerRecipientCensusRoute(app, {
        path: ACCOUNT_DIRECTORY_PRIVATE_LABEL_RECIPIENT_CENSUS_PATH,
        accountDirectoryOnly: true,
    });
}
