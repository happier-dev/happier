import { getPublicUrl } from "@/storage/blob/files";
import { AccountDisplayProfileV1Schema, projectAccountNameToLegacyFieldsV1, type AccountDisplayProfileV1 } from '@happier-dev/protocol/account/accountDisplayProfileV1';
import { ReleasedDirectSessionShareProfileV1Schema, type ReleasedDirectSessionShareProfileV1 } from '@happier-dev/protocol/sessions';

/**
 * The one select every neutral Account display projection uses.
 *
 * `id` is selected so callers can key a batch lookup by Account; it is not part
 * of the neutral display profile and must be attached by the caller's own
 * authorized identity projection when a consumer needs it.
 */
export const ACCOUNT_DISPLAY_PROFILE_SELECT = {
    id: true,
    name: true,
    firstName: true,
    lastName: true,
    username: true,
    avatar: true,
    supporterRing: true,
} as const;

/** Render the same bounded Account field selection for a PostgreSQL JSON projection. */
export function postgresAccountDisplayProfileJsonSql(accountAlias: string): string {
    const fields = Object.keys(ACCOUNT_DISPLAY_PROFILE_SELECT).map((field) => `'${field}', ${accountAlias}."${field}"`);
    return `jsonb_build_object(${fields.join(", ")})`;
}

export type AccountDisplayProfileRow = Readonly<{
    id: string;
    name: string | null;
    firstName: string | null;
    lastName: string | null;
    username: string | null;
    avatar: unknown;
    supporterRing?: boolean;
}>;

/**
 * Stored avatars are a `[ImageRef]` JSON column. A malformed or absent value is
 * a presentation downgrade, never a raw storage path on the wire.
 */
function resolveAccountAvatarUrl(avatar: unknown): string | null {
    if (!avatar || typeof avatar !== "object" || Array.isArray(avatar)) return null;
    const path = (avatar as { path?: unknown }).path;
    return typeof path === "string" && path.length > 0 ? getPublicUrl(path) : null;
}

/** The stored effective ring is opt-in. The Home may suppress its presentation. */
export function resolveSupporterDisplay(row: Readonly<{ supporterRing?: boolean }>, supporterEnabled: boolean): boolean {
    return supporterEnabled && row.supporterRing === true;
}

/**
 * Projects one Home Account row into the neutral display fields that are safe
 * to disclose beside an already-authorized resource. Never returns identity,
 * email, role, relationship, key, or access information.
 */
export function projectAccountDisplayProfileV1(row: AccountDisplayProfileRow, supporterEnabled: boolean): AccountDisplayProfileV1 {
    return AccountDisplayProfileV1Schema.parse({
        name: row.name,
        ...projectAccountNameToLegacyFieldsV1(row.name),
        username: row.username,
        avatarUrl: resolveAccountAvatarUrl(row.avatar),
        ...(resolveSupporterDisplay(row, supporterEnabled) ? { supporter: true } : {}),
    });
}

/**
 * The one short human label for an Account: the person's name when they gave
 * one, otherwise their username, otherwise nothing.
 *
 * Callers that need a label must consume this rather than re-deriving the rule,
 * so a Home never names the same person two different ways.
 */
export { resolveAccountDisplayLabelV1 } from '@happier-dev/protocol/account/accountDisplayProfileV1';

/** Public Session links disclose display fields, never the owner's Account id. */
export function toPublicSessionOwnerProfile(row: AccountDisplayProfileRow): Omit<ReleasedDirectSessionShareProfileV1, 'id'> {
    const profile = projectAccountDisplayProfileV1(row, false);
    return {
        firstName: profile.firstName,
        lastName: profile.lastName,
        username: profile.username,
        avatar: profile.avatarUrl,
    };
}

/** Released signed-in direct-share profiles retain their authorized Account id. */
export function toShareUserProfile(row: AccountDisplayProfileRow): ReleasedDirectSessionShareProfileV1 {
    return ReleasedDirectSessionShareProfileV1Schema.parse({
        id: row.id,
        ...toPublicSessionOwnerProfile(row),
    });
}
