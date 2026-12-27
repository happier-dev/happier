import { createHash } from "node:crypto";

const SESSION_ORGANIZATION_HASH_PREFIX = "sha256:";

export function hashSessionOrganizationKey(key: string): string {
    return `${SESSION_ORGANIZATION_HASH_PREFIX}${createHash("sha256").update(key, "utf8").digest("hex")}`;
}
