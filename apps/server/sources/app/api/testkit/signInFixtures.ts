import type { SignIn } from "@/app/auth/signIn/signIn";

/** A current sign-in made without pairing: what the app on a phone or in a browser has. */
export function createTestSignIn(accountId: string): SignIn {
    return { accountId, epoch: 0, terminalSignInId: null };
}

/** The rows a fake database needs so that `createTestSignIn` counts as current and no Machine has a sign-in. */
export function createCurrentSignInTables() {
    return {
        account: { findUnique: async () => ({ signInEpoch: 0 }) },
        terminalSignInMachine: {
            findUnique: async () => ({ endedAt: null }),
            findFirst: async () => null,
            findMany: async () => [],
            upsert: async () => ({}),
        },
    };
}
