import type { Prisma } from "@prisma/client";

import { PLUGIN_WEBHOOK_UNPROVEN_SENDER_VERIFIER_KIND_V1 } from "./verifiers/catalog";

/** Use the frozen verifier and the sender decision admitted for this delivery. */
export const webhookDeliveryWakeAdmissionWhere = {
    OR: [
        { verifierKind: { not: PLUGIN_WEBHOOK_UNPROVEN_SENDER_VERIFIER_KIND_V1 } },
        { emailSenderVerifiedForWake: true },
    ],
} satisfies Prisma.PluginWebhookDeliveryWhereInput;

export function hasWebhookDeliveryWakeAdmission(input: Readonly<{
    verifierKind: string;
    emailSenderVerifiedForWake?: boolean;
}>): boolean {
    return input.verifierKind !== PLUGIN_WEBHOOK_UNPROVEN_SENDER_VERIFIER_KIND_V1 || input.emailSenderVerifiedForWake === true;
}
