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
export type AccountE2eeMaterialCustody = Readonly<{
    custody?: 'historical';
    /** When encryption was turned off, by the newest statement this device made or followed. An equal or older one is refused. */
    encryptionOffAtMs?: number;
}>;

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

/**
 * The Account's current content access, received from a trusted device after the recovery key was
 * replaced. It opens and seals current content; it never carries the recovery key or its authority.
 */
export type RotatedContentAuthCredentials = Readonly<{
    token: string;
    refreshCredential?: string;
    /** Both members are canonical padded base64. */
    rotatedContent: Readonly<{
        contentRoot: string;
        recoveryLocator: string;
    }>;
}> & AccountE2eeMaterialCustody;

/** Every shape that holds Account E2EE material on this device. */
export type AccountE2eeAuthCredentials =
    | LegacyAuthCredentials
    | DataKeyAuthCredentials
    | RotatedContentAuthCredentials;

export type AuthCredentials =
    | TokenOnlyAuthCredentials
    | AccountE2eeAuthCredentials;
