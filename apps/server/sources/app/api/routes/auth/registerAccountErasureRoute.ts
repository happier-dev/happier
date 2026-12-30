import { homeGovernanceErrorHttpStatusV1 } from '@happier-dev/protocol/home/governance';
import { ACCOUNT_ERASURE_HTTP_PATH_V1, ACCOUNT_ERASURE_STORE_CANCELLATION_WARNING_V1, AccountErasureErrorV1Schema, AccountErasureRequestV1Schema, AccountErasureResponseV1Schema } from '@happier-dev/protocol/auth/accountErasure';
import { ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1, ACCOUNT_ERASURE_RENTAL_CLOSE_PREVIEW_QUERY_V1, ACCOUNT_ERASURE_SHARED_ENVIRONMENTS_DETAIL_V1, ACCOUNT_ERASURE_TEAM_COMPUTER_LOSS_DETAIL_V1, ACCOUNT_ERASURE_TEAM_CONTENT_LOSS_DETAIL_V1, ACCOUNT_ERASURE_TEAM_CONTENT_ITEMS_DETAIL_V1,
    AccountErasurePreviewQueryV1Schema, AccountErasurePreviewResponseV1Schema, type AccountErasurePreviewResponseV1 } from '@happier-dev/protocol/auth/accountErasureReview';
import { accountErasureFailureResponse, deleteAccountForErasure, readAccountErasureBlockingPreconditionInTx, readManualAccountManagedResourceDependenciesInTx } from "@/app/plugins/data/accountDataErase";
import { isNonMachinePresentUserSignIn, requireNonMachinePresentUserSignIn, requirePresentUser } from "@/app/api/utils/requirePresentUser";
import { createRequestAbortSignal } from '@/app/api/utils/createRequestAbortSignal';
import { readBrokerRentalClosePreview } from '@/app/deployments/privateBroker/deploymentBrokerGrantClose';
import { inTx } from "@/storage/inTx";
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { readRequestHomeEnv } from '@/app/home/settings/requestHomeEnv';
import { createRevenueCatClient, readRevenueCatErasureStoreCancellations, RevenueCatRequestError } from '@/app/billing/revenueCatClient';
import { readBillingConfig } from '@/app/billing/readBillingConfig';
import { type Fastify } from "../../types";
export function registerAccountErasureRoute(app: Fastify, deps: Readonly<{ fetchImpl?: typeof fetch }> = {}): void {
    const readStoreCancellations = async (request: object, accountId: string) => {
        const config = readBillingConfig(await readRequestHomeEnv(request));
        if (!config.revenueCat) return readRevenueCatErasureStoreCancellations(null);
        try {
            const subscriber = await createRevenueCatClient(config.revenueCat.secret, deps.fetchImpl).readSubscriber(accountId);
            return readRevenueCatErasureStoreCancellations(subscriber);
        } catch (error) {
            if (!(error instanceof RevenueCatRequestError)) throw error;
            return readRevenueCatErasureStoreCancellations(undefined);
        }
    };
    app.get(
        ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1,
        { preHandler: [app.authenticate, requirePresentUser], schema: { querystring: AccountErasurePreviewQueryV1Schema, response: { 200: AccountErasurePreviewResponseV1Schema } } },
        async (request, reply) => {
            const details = request.query.detail === ACCOUNT_ERASURE_SHARED_ENVIRONMENTS_DETAIL_V1;
            const includeTeamComputerLoss = request.query.teamComputerLoss === ACCOUNT_ERASURE_TEAM_COMPUTER_LOSS_DETAIL_V1;
            const includeTeamContentItems = request.query.teamContentItems === ACCOUNT_ERASURE_TEAM_CONTENT_ITEMS_DETAIL_V1;
            const includeTeamContentLoss = includeTeamContentItems
                || request.query.teamContentLoss === ACCOUNT_ERASURE_TEAM_CONTENT_LOSS_DETAIL_V1;
            const [storeCancellations, review] = await Promise.all([
                readStoreCancellations(request, request.userId),
                inTx(async tx => {
                    const precondition = await readAccountErasureBlockingPreconditionInTx(tx, request.userId, 'read', details ? 'details' : 'counts', includeTeamComputerLoss, includeTeamContentLoss);
                    const contentLoss: NonNullable<AccountErasurePreviewResponseV1['teamEnvironmentsLosingContent']> =
                        precondition.status === 'ok' ? [...(precondition.teamEnvironmentsLosingContent ?? [])] : [];
                    const lostItems = includeTeamContentItems && precondition.status === 'ok' ? precondition.teamArtifactsLosingCustody : [];
                    if (lostItems.length) {
                        const teams = new Map<string, string>();
                        for (const ids of portableQueryChunks({ values: [...new Set(lostItems.map(({ teamId }) => teamId))], bindingsPerValue: 1 })) {
                            for (const { id, name } of await tx.team.findMany({ where: { id: { in: [...ids] } }, select: { id: true, name: true } })) {
                                teams.set(id, name);
                            }
                        }
                        for (const { artifactId, teamId } of lostItems) contentLoss.push({ artifactId, teamName: teams.get(teamId) ?? '' });
                    }
                    return {
                        sharedEnvironments: precondition.status === 'ok' ? precondition.sharedEnvironments ?? [] : [],
                        ...(details ? { sharedEnvironmentsUnavailable: precondition.status === 'rejected' } : {}),
                        managedResources: [...await readManualAccountManagedResourceDependenciesInTx(tx, request.userId)],
                        // A Machine-bound sign-in may read this for an approval request; the deletion below refuses it.
                        erasureBlocked: !isNonMachinePresentUserSignIn(request) || precondition.status === 'rejected',
                        ...(precondition.status === 'ok' && precondition.remainingDeployments.length
                            ? { remainingDeployments: [...precondition.remainingDeployments] } : {}),
                        ...(contentLoss.length ? { teamEnvironmentsLosingContent: contentLoss } : {}),
                        ...(includeTeamComputerLoss && precondition.status === 'ok' && precondition.teamEnvironmentsLosingOwnComputer?.length
                            ? { teamEnvironmentsLosingOwnComputer: precondition.teamEnvironmentsLosingOwnComputer } : {}) };
                }),
            ]);
            const query = request.query;
            const wantsRentalProof = !!query && typeof query === 'object' && 'rentalClose' in query
                && query.rentalClose === ACCOUNT_ERASURE_RENTAL_CLOSE_PREVIEW_QUERY_V1.rentalClose;
            const rentalClose = wantsRentalProof && !review.erasureBlocked
                ? await readBrokerRentalClosePreview(request.userId, await readRequestHomeEnv(request), createRequestAbortSignal(reply))
                : null;
            return await reply.send({ ...review, ...(storeCancellations.length ? { storeCancellations } : {}),
                ...(rentalClose ? { rentalClose } : {}) });
        },
    );
    app.post(
        ACCOUNT_ERASURE_HTTP_PATH_V1,
        {
            preHandler: [app.authenticate, requireNonMachinePresentUserSignIn],
            attachValidation: true,
            schema: {
                body: AccountErasureRequestV1Schema,
                response: {
                    200: AccountErasureResponseV1Schema,
                    400: AccountErasureErrorV1Schema,
                    403: AccountErasureErrorV1Schema,
                    404: AccountErasureErrorV1Schema,
                    409: AccountErasureErrorV1Schema,
                    503: AccountErasureErrorV1Schema,
                },
            },
        },
        async (request, reply) => {
            if (request.validationError) {
                return await reply.code(400).send({ error: "invalid_request" });
            }
            if (request.body.storeCancellationAcknowledged !== true) {
                const storeCancellations = await readStoreCancellations(request, request.userId);
                if (storeCancellations.length) return await reply.code(409).send({
                    error: 'account_erasure_store_cancellation_review_required',
                    warning: ACCOUNT_ERASURE_STORE_CANCELLATION_WARNING_V1,
                    storeCancellations,
                });
            }
            const { managedResourceDispositions, rentalPress, reviewedTeamArtifactIds } = request.body;
            const result = await deleteAccountForErasure({ accountId: request.userId, managedResourceDispositions, rentalPress, reviewedTeamArtifactIds });
            if (result.status === "failed") {
                const error = accountErasureFailureResponse(result);
                return await reply.code(homeGovernanceErrorHttpStatusV1(result.code)).send(error);
            }
            if (result.status === "disabled_pending_completion") return await reply.send(result);
            return await reply.send(result.status === "deleted" ? result : { status: "deleted", unconfirmedExternalSteps: [] });
        },
    );
}
