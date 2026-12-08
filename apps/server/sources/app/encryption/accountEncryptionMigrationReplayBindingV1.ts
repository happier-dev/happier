import { createHmac, timingSafeEqual } from "node:crypto";
import { AccountEncryptionMigrateRequestBindingDigestV1Schema, type AccountEncryptionMigrateRequestBindingDigestV1 } from '@happier-dev/protocol/account/encryptionMigrate';
import { createServerAuthPurposeKeyReader, readLegacyServerMasterSecret } from "@/modules/serverKeyring";

const SERVER_REPLAY_BINDING_PATTERN =
    /^aemrsb1_[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/u;
const SERVER_REPLAY_BINDING_PREFIX = "aemrsb1_";
const HMAC_DOMAIN =
    "happier.account-encryption-migration.replay-binding.v1";

const readPurposeKeys = createServerAuthPurposeKeyReader(HMAC_DOMAIN);
type ReplayBindingInput = Readonly<{
    accountId: string;
    protocolRequestDigest: AccountEncryptionMigrateRequestBindingDigestV1;
}>;

function requireCanonicalAccountId(accountId: string): string {
    if (
        typeof accountId !== "string"
        || accountId.length === 0
        || accountId.trim() !== accountId
        || accountId.includes("\u0000")
    ) {
        throw new TypeError(
            "Account encryption migration replay binding requires a canonical account id",
        );
    }
    return accountId;
}

function requireProtocolRequestDigest(
    protocolRequestDigest: AccountEncryptionMigrateRequestBindingDigestV1,
): AccountEncryptionMigrateRequestBindingDigestV1 {
    const parsed =
        AccountEncryptionMigrateRequestBindingDigestV1Schema.safeParse(
            protocolRequestDigest,
        );
    if (!parsed.success) {
        throw new TypeError(
            "Account encryption migration replay binding requires a canonical aemrb1 Protocol request digest",
        );
    }
    return parsed.data;
}

function signReplayBinding(input: ReplayBindingInput, secret: Buffer | string): string {
    const accountId = requireCanonicalAccountId(input.accountId);
    const protocolRequestDigest = requireProtocolRequestDigest(
        input.protocolRequestDigest,
    );
    const digest = createHmac("sha256", secret)
        .update(HMAC_DOMAIN, "utf8")
        .update("\u0000account\u0000", "utf8")
        .update(accountId, "utf8")
        .update("\u0000protocol-request-digest\u0000", "utf8")
        .update(protocolRequestDigest, "utf8")
        .digest("base64url");
    return `${SERVER_REPLAY_BINDING_PREFIX}${digest}`;
}

export function createAccountEncryptionMigrationReplayBindingV1(
    input: ReplayBindingInput,
    env: NodeJS.ProcessEnv = process.env,
): string {
    const secret = readPurposeKeys(env)?.active ?? readLegacyServerMasterSecret(env);
    if (!secret) throw new Error("HAPPIER_SERVER_AUTH_KEYRING or HANDY_MASTER_SECRET is required for migration replay binding");
    return signReplayBinding(input, secret);
}

export function matchesAccountEncryptionMigrationReplayBindingV1(
    input: ReplayBindingInput,
    stored: string,
    env: NodeJS.ProcessEnv = process.env,
): boolean {
    if (!SERVER_REPLAY_BINDING_PATTERN.test(stored)) return false;
    const keys = readPurposeKeys(env);
    const legacy = readLegacyServerMasterSecret(env);
    const candidates = [...(keys ? [keys.active, ...keys.previous] : []), ...(legacy ? [legacy] : [])];
    const storedBytes = Buffer.from(stored, "utf8");
    return candidates.some(key => timingSafeEqual(storedBytes, Buffer.from(signReplayBinding(input, key), "utf8")));
}
