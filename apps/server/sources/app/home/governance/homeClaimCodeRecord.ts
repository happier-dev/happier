import { createHash, randomBytes } from "node:crypto";

import { encodeHomeClaimCodeV1 } from '@happier-dev/protocol/home/governance/claim';

// The stored form of a claim code, apart from homeClaimCode.ts: a test that only needs an owner writes one, and doesn't load the server for it.
export const HOME_CLAIM_CODE_CACHE_KEY = "home.owner-claim-code.v1";

/**
 * Protected resource: a live bearer printed into a terminal whose scrollback or shared screen can
 * outlive the operator's attention. Fifteen minutes is the time to open the app and paste it; the
 * expiry is printed with the code and a refusal says to print a new one.
 */
export const HOME_CLAIM_CODE_LIFETIME_MS = 15 * 60 * 1000;

const CLAIM_CODE_BYTES = 32;

export type StoredClaimCode = Readonly<{ v: 1; hash: string; expiresAt: number }>;

export function hashCode(canonical: string): string {
    return createHash("sha256").update(canonical, "utf8").digest("hex");
}

/** A new code, and the value that is stored for it. */
export function createHomeClaimCode(now: number): Readonly<{ code: string; expiresAt: number; value: string }> {
    const code = encodeHomeClaimCodeV1(randomBytes(CLAIM_CODE_BYTES));
    const expiresAt = now + HOME_CLAIM_CODE_LIFETIME_MS;
    return { code, expiresAt, value: JSON.stringify({ v: 1, hash: hashCode(code), expiresAt } satisfies StoredClaimCode) };
}
