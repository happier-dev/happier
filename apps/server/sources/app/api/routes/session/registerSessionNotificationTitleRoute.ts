import { z } from "zod/mini";

import { resolveAccountDisplayLabelV1 } from "@/app/account/profile/accountDisplayProfile";
import { AccountRouteAuthenticationForbiddenResponseSchema } from "@/app/api/utils/enableAuthentication";
import { requireNonMachinePresentUserSignIn } from "@/app/api/utils/requirePresentUser";
import {
    createSessionDataKeyEnvelopeViewerSelect,
    projectViewerSessionDataKey,
    resolveViewerSessionNotificationContentAvailability,
} from "@/app/session/encryption/sessionDataKeyEnvelopePersistence";
import { projectSessionDisplayForRecipient } from "@/app/session/metadata/sessionMetadataRecipientProjection";
import { admitSessionBackgroundDeliveryInTx } from "@/app/session/personal/backgroundDelivery";
import { inReadSnapshot } from "@/storage/inTx";
import type { Fastify } from "../../types";

export function registerSessionNotificationTitleRoute(app: Fastify) {
    app.get("/v2/sessions/:sessionId/notification-title", {
        preHandler: [app.authenticate, requireNonMachinePresentUserSignIn],
        schema: {
            params: z.object({ sessionId: z.string().check(z.minLength(1)) }),
            querystring: z.strictObject({ assigned: z.optional(z.literal("true")) }),
            response: {
                200: z.union([
                    z.strictObject({ senderName: z.nullable(z.string()), title: z.string() }),
                    z.strictObject({
                        senderName: z.nullable(z.string()),
                        sharedDisplay: z.strictObject({ t: z.literal("encrypted"), c: z.string() }),
                        dataEncryptionKey: z.nullable(z.string()),
                    }),
                ]),
                403: AccountRouteAuthenticationForbiddenResponseSchema,
                404: z.strictObject({ error: z.literal("not_found") }),
            },
        },
    }, async (request, reply) => {
        const { sessionId } = request.params;
        const accountId = request.userId;
        const result = await inReadSnapshot(async tx => {
            const admitted = await admitSessionBackgroundDeliveryInTx(tx, { sessionId, accountIds: [accountId] });
            if (!admitted.has(accountId)) return null;
            const session = await tx.session.findUnique({
                where: { id: sessionId, ...(request.query.assigned && { responsibleAccountId: accountId }) },
                select: {
                    accountId: true, account: { select: { name: true, username: true } },
                    metadataVersion: true, metadataLayoutVersion: true, displayProjectionV1: true,
                    ...createSessionDataKeyEnvelopeViewerSelect({ viewerAccountId: accountId }),
                },
            });
            if (!session) return null;
            const sharedDisplay = projectSessionDisplayForRecipient({
                session, recipient: { type: "shared", accountId },
            })?.shared;
            if (!sharedDisplay) return null;
            const senderName = resolveAccountDisplayLabelV1(session.account);
            if (sharedDisplay.t === "plain") {
                const title = sharedDisplay.v.display.summaryText?.trim();
                return title ? { senderName, title } : null;
            }
            // The extension needs the existing wrapped key for this recipient to open the ciphertext.
            const dataEncryptionKey = resolveViewerSessionNotificationContentAvailability(session)
                ? projectViewerSessionDataKey(session) : null;
            return { senderName, sharedDisplay, dataEncryptionKey };
        });
        if (!result) return reply.code(404).send({ error: "not_found" });
        return reply.header("Cache-Control", "no-store").send(result);
    });
}
