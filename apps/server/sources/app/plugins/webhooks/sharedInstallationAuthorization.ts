import { randomUUID } from "node:crypto";

import { db } from "@/storage/db";
import type { Tx } from "@/storage/inTx";

type SharedInstallationBinding = Readonly<{
    accountId: string;
    routeId: string;
    providerInstallationId: string;
}>;

const proofKey = (ref: string) => `plugin_webhook_installation:${ref}`;

function proofValue(binding: SharedInstallationBinding): string {
    return JSON.stringify({
        accountId: binding.accountId,
        routeId: binding.routeId,
        providerInstallationId: binding.providerInstallationId,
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
}>): Promise<boolean> {
    const consumed = await params.tx.repeatKey.deleteMany({
        where: {
            key: proofKey(params.installationAuthorizationRef),
            value: proofValue({
                accountId: params.accountId,
                routeId: params.routeId,
                providerInstallationId: params.installationId,
            }),
            expiresAt: { gt: new Date() },
        },
    });
    return consumed.count === 1;
}
