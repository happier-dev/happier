import { randomUUID } from "node:crypto";

import { z } from "zod/mini";

import { db } from "@/storage/db";
import type { Tx } from "@/storage/inTx";

const sharedInstallationBindingSchema = z.strictObject({
    accountId: z.string(),
    routeId: z.string(),
    providerInstallationId: z.string(),
    installerUserId: z.optional(z.string()),
});
type SharedInstallationBinding = z.infer<typeof sharedInstallationBindingSchema>;

const proofKey = (ref: string) => `plugin_webhook_installation:${ref}`;

function proofValue(binding: SharedInstallationBinding): string {
    return JSON.stringify({
        accountId: binding.accountId,
        routeId: binding.routeId,
        providerInstallationId: binding.providerInstallationId,
        installerUserId: binding.installerUserId,
    });
}

/** Issue only with the Account and provider installation proved by a consumed OAuth state. */
export async function issueSharedInstallationAuthorizationV1(
    binding: SharedInstallationBinding,
    expiresAt: Date,
): Promise<string> {
    return issueSharedInstallationAuthorizationInTxV1(db, binding, expiresAt);
}

export async function issueSharedInstallationAuthorizationInTxV1(
    tx: Pick<Tx, "repeatKey">,
    binding: SharedInstallationBinding,
    expiresAt: Date,
): Promise<string> {
    const ref = randomUUID();
    await tx.repeatKey.create({ data: { key: proofKey(ref), value: proofValue(binding), expiresAt } });
    return ref;
}

/** Verification is single-use, in the same transaction that creates the binding. */
export async function authorizeSharedInstallationV1(params: Readonly<{
    tx: Tx;
    accountId: string;
    routeId: string;
    installationId: string;
    installationAuthorizationRef: string;
}>): Promise<Readonly<{ installerUserId?: string }> | null> {
    const where = { key: proofKey(params.installationAuthorizationRef), expiresAt: { gt: new Date() } };
    const record = await params.tx.repeatKey.findUnique({ where, select: { value: true } });
    if (!record) return null;
    let binding: SharedInstallationBinding;
    try {
        binding = sharedInstallationBindingSchema.parse(JSON.parse(record.value));
    } catch {
        return null;
    }
    if (binding.accountId !== params.accountId || binding.routeId !== params.routeId
        || binding.providerInstallationId !== params.installationId) return null;
    const consumed = await params.tx.repeatKey.deleteMany({ where: { ...where, value: record.value } });
    return consumed.count === 1 ? { installerUserId: binding.installerUserId } : null;
}
