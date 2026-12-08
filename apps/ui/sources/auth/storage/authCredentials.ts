export type TokenOnlyAuthCredentials = Readonly<{
    token: string;
    refreshCredential?: string;
}>;

/**
 * This device's own classification of the Account E2EE material it holds.
 * Absent means active: older stored shapes keep the downgrade pin. Only this
 * device writes `historical` (its own conversion, its own Plain generated-key
 * provisioning, or the person's explicit
 * reclassification); a Home's reported mode never does.
 */
export type AccountE2eeMaterialCustody = Readonly<{ custody?: 'historical' }>;

export type LegacyAuthCredentials = Readonly<{
    token: string;
    refreshCredential?: string;
    secret: string;
    recoveryLocator?: string;
    /** Original content key recovered from the signed history of a tagged sign-in. */
    legacyContentKey?: string;
}> & AccountE2eeMaterialCustody;

export type DataKeyAuthCredentials = Readonly<{
    token: string;
    refreshCredential?: string;
    encryption: Readonly<{
        publicKey: string;
        machineKey: string;
        contentRoot?: string;
    }>;
}> & AccountE2eeMaterialCustody;

export type AuthCredentials =
    | TokenOnlyAuthCredentials
    | LegacyAuthCredentials
    | DataKeyAuthCredentials;
