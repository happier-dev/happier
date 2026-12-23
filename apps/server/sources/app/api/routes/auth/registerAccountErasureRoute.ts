import { homeGovernanceErrorHttpStatusV1 } from '@happier-dev/protocol/home/governance';
import { ACCOUNT_ERASURE_HTTP_PATH_V1, ACCOUNT_ERASURE_STORE_CANCELLATION_WARNING_V1, AccountErasureErrorV1Schema, AccountErasureRequestV1Schema, AccountErasureResponseV1Schema } from '@happier-dev/protocol/auth/accountErasure';
import { ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1, ACCOUNT_ERASURE_PREVIEW_REPAIR_CLEANUP_QUERY_V1,
    AccountErasurePreviewResponseV1Schema } from '@happier-dev/protocol/auth/accountErasureReview';
import { accountErasureFailureResponse, deleteAccountForErasure, readAccountErasureBlockingPreconditionInTx, readManualAccountManagedResourceDependenciesInTx } from "@/app/plugins/data/accountDataErase";
import { isNonMachinePresentUserSignIn, requireNonMachinePresentUserSignIn, requirePresentUser } from "@/app/api/utils/requirePresentUser";
import { readAccountErasurePreviewInTx } from "@/app/deployments/deploymentAccountPurge";
import { inTx } from "@/storage/inTx";
import { readRequestHomeEnv } from '@/app/home/settings/requestHomeEnv';
import { readAccountRepairCleanup } from '@/app/machines/privateRepairBrokerHome';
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
        { preHandler: [app.authenticate, requirePresentUser], schema: { response: { 200: AccountErasurePreviewResponseV1Schema } } },
        async (request, reply) => {
            const includeRepairCleanup = (request.query as Record<string, unknown> | undefined)
                ?.[ACCOUNT_ERASURE_PREVIEW_REPAIR_CLEANUP_QUERY_V1] === 'true';
            const [storeCancellations, preview] = await Promise.all([
                readStoreCancellations(request, request.userId),
                inTx(async tx => {
                    const precondition = await readAccountErasureBlockingPreconditionInTx(tx, request.userId);
                    return { ...await readAccountErasurePreviewInTx(tx, request.userId),
                        managedResources: [...await readManualAccountManagedResourceDependenciesInTx(tx, request.userId)],
                        // A Machine-bound sign-in may read this for an approval request; the deletion below refuses it.
                        erasureBlocked: !isNonMachinePresentUserSignIn(request) || precondition.status === 'rejected'
                            || precondition.transitionActive || precondition.uploadPending,
                        repairMachineIds: includeRepairCleanup ? (await tx.machine.findMany({
                            where: { accountId: request.userId, kind: 'persistent' }, select: { id: true }, orderBy: { id: 'asc' },
                        })).map(machine => machine.id) : [] };
                }),
            ]);
            const { repairMachineIds, ...review } = preview;
            const repairCleanup = includeRepairCleanup ? await readAccountRepairCleanup({ accountId: request.userId,
                machineIds: repairMachineIds, env: await readRequestHomeEnv(request), signal: new AbortController().signal }) : undefined;
            return await reply.send({ ...review, ...(storeCancellations.length ? { storeCancellations } : {}),
                ...(repairCleanup ? { repairCleanup } : {}) });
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
            const result = await deleteAccountForErasure({ accountId: request.userId, managedResourceDispositions: request.body.managedResourceDispositions });
            if (result.status === "failed") {
                const error = accountErasureFailureResponse(result);
                return await reply.code(homeGovernanceErrorHttpStatusV1(result.code)).send(error);
            }
            if (result.status === "disabled_pending_completion") return await reply.send(result);
            app.disconnectAccountSockets(request.userId);
            return await reply.send(result.status === "deleted" ? result : { status: "deleted", unconfirmedExternalSteps: [] });
        },
    );
}
