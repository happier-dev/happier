/** @moduleRealm daemon */
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import type { AccessProviderRefV1 } from './accessProviders.js';

/**
 * Invocation-bound connector sink; the host captures the controller, receiver
 * and operation. Token bytes never become public Action operands or results.
 * @realm cli
 */
export interface MachineConnectorSecretsService {
    write(input: Readonly<{
        token: Uint8Array;
        subject: Readonly<{ provider: AccessProviderRefV1; connectorId: string }>;
    }>): Promise<Readonly<{
        grants: readonly Readonly<{ machineId: string; installationId: string; grantRef: string }>[];
    }>>;
}

/** @realm any */
export { SecretStringV1Schema } from '@happier-dev/protocol/crypto/settingsSecretStringSchemasV1';

/** @realm any */
export { SAVED_SECRET_DISPLAY_NAME_MAX_LENGTH_V1 } from '@happier-dev/protocol/account/settings/savedSecretResourceUpdateInputV1';

export type SecretStatus = Readonly<{
    state: 'configured' | 'missing' | 'denied' | 'unavailable';
    revision: string;
}>;

export type SecretMutationResult = Readonly<{ revision: string }>;

/** Existing Saved Secret grant fields; the parent Action admits the exact audience. */
export type SharedSecretAudience = Readonly<{
    accountGrants?: string[] | undefined;
    teamGrants?: string[] | undefined;
    groupGrants?: string[] | undefined;
}>;

export type SharedSecretSaveInput = Readonly<{
    label: string;
    bytes: Uint8Array;
    audience: SharedSecretAudience;
}>;
export type SharedSecretSaveResult = Readonly<{ ref: string; resourceRevision: number }>;

/** A person's reviewed database login creation, bound to one Account, computer and Team audience. */
interface DatabaseReadOnlyShareService {
    prepare(input: Readonly<{ connectionString: string; loginUsernameSuffix?: string }>,
        options?: { signal?: AbortSignal }): Promise<Readonly<{ ref: string; username: string; created: boolean }>>;
    provision(input: Readonly<{ ref: string; retire?: true }>, options?: { signal?: AbortSignal }): Promise<Readonly<{
        omittedSchemas?: readonly string[];
    }>>;
    withdraw(input: Readonly<{ ref: string; ifManagedLogin?: true }>, options?: { signal?: AbortSignal }): Promise<boolean>;
    finishWithdrawal(input: Readonly<{ ref: string }>, options?: { signal?: AbortSignal }): Promise<boolean>;
    discard(input: Readonly<{ ref: string }>, options?: { signal?: AbortSignal }): Promise<void>;
    share(input: Readonly<{ ref: string; teamGrants: readonly string[]; groups?: readonly Extract<PrincipalRefV1, { kind: 'group' }>[] }>, options?: { signal?: AbortSignal }): Promise<SharedSecretSaveResult>;
}

/** Private credential custody for a connection and exact Team audience reviewed in the App. */
interface DatabaseLoginShareService {
    prepare(input: Readonly<{ label: string; sourceRef: string }>, options?: { signal?: AbortSignal }): Promise<Readonly<{ ref: string }>>;
    share(input: Readonly<{ ref: string; teamGrants: readonly string[] }>, options?: { signal?: AbortSignal }): Promise<void>;
}

export interface SecretsService {
    readonly databaseLoginShare?: DatabaseLoginShareService;
    /** Available only in the App after the person reviews this exact database operation. */
    readonly databaseReadOnlyShare?: DatabaseReadOnlyShareService;
    /** Save under the exact id, purpose and audience reviewed by the parent Action. */
    saveShared(id: string, input: SharedSecretSaveInput, options?: { signal?: AbortSignal }): Promise<SharedSecretSaveResult>;
    /** Read a Saved Secret reference through this invocation's captured Account custody. */
    readSavedSecret(ref: string, options?: { resourceRevision?: number; signal?: AbortSignal }): Promise<string>;
    /**
     * Host-captured data-role credential for the admitted managed operation.
     * The default reads its dedicated read password; write requires an admitted
     * write operation. Callers cannot select a link or Saved Secret reference.
     */
    readDataRole?(options?: { role?: 'readOnlyPassword' | 'write'; signal?: AbortSignal }): Promise<string>;
    status(id: string): Promise<SecretStatus>;
    get(id: string, options?: { reason?: string; signal?: AbortSignal; sourceKind?: 'inline' }): Promise<string>;
    set(
        id: string,
        value: string,
        options?: { expectedRevision?: string; signal?: AbortSignal },
    ): Promise<SecretMutationResult>;
    delete(
        id: string,
        options?: { expectedRevision?: string; signal?: AbortSignal },
    ): Promise<SecretMutationResult>;
}
