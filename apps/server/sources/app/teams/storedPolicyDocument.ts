import { z } from 'zod/mini';
import { BrowserUserBrowserExtensionPolicyV1Schema, type BrowserUserBrowserExtensionPolicyV1 } from '@happier-dev/protocol/browser/policy/v1';
import { readManagedDefaultsV1, type ManagedDefaultsV1 } from '@happier-dev/protocol/teams';

const StoredTeamPolicyDocumentSchema = z.looseObject({ userBrowserExtension: z.optional(z.unknown()) });

/** Read the Team policies that share the existing managedDefaults document. */
export function readStoredTeamPolicyDocument(raw: unknown) {
    const stored = StoredTeamPolicyDocumentSchema.safeParse(raw);
    if (!stored.success) return { managedDefaults: readManagedDefaultsV1(raw), userBrowserExtension: undefined };
    const { userBrowserExtension, ...defaults } = stored.data;
    const browserPolicy = BrowserUserBrowserExtensionPolicyV1Schema.safeParse(userBrowserExtension);
    return {
        managedDefaults: readManagedDefaultsV1(Object.keys(defaults).length === 0 && userBrowserExtension !== undefined ? null : defaults),
        userBrowserExtension: userBrowserExtension === undefined ? undefined : browserPolicy.success ? browserPolicy.data : 'deny' as const,
    };
}

export function writeStoredTeamPolicyDocument(defaults: ManagedDefaultsV1 | null, userBrowserExtension?: BrowserUserBrowserExtensionPolicyV1) {
    return userBrowserExtension === undefined ? defaults : { ...defaults, userBrowserExtension };
}
