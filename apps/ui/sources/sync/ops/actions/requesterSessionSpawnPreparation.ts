import { SessionRequesterBootstrapCredentialsV1Schema, SessionRequesterCreationContextV1Schema, projectRequesterCredentialsForDestinationV1, projectRequesterSessionCredentialDisclosure, type SessionRequesterCreationContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { MachineAccessGrantsListResultV1Schema, type AccessibleMachineAccessV1, type MachineAccessRefusalV1, type MachineAccessClassV1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { parseActionExecuteFailure, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import { projectSessionSpawnNewRefusalFailureV1, type SessionSpawnNewResultV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { deriveRecoveryContentKey, isRotatedContentAuthCredentials, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { encodeBase64 } from '@/encryption/base64';

import type { LazyActionAccountContext } from './actionAccountContext';
type RequesterSessionSpawnDisposition = Readonly<{ kind: 'own' }>
    | Readonly<{ kind: 'requester'; machineAccess: AccessibleMachineAccessV1; disclosure: ReturnType<typeof projectRequesterSessionCredentialDisclosure> & Readonly<{ custodian: Readonly<{ accountId: string; displayName?: string | null }> }>;
        /**
         * Full lets whoever controls the Machine read the requester's Account; present only when the Home projects it.
         * `restrictableSources` are the grants whose "Restricted for me" the requester can still turn on.
         */
        accessClass?: Readonly<{ effective: MachineAccessClassV1; restrictableSources: readonly PrincipalRefV1[] }>;
        /** Home's decision that this start carries no sign-in, whatever the access class. */
        sessionStart?: AccessibleMachineAccessV1['sessionStart'] }>
    | RequesterSessionSpawnRefusal;

type RequesterSessionSpawnRefusal = Readonly<{ kind: 'refused' }> & (
    | Readonly<{ failure: ActionExecuteFailure }>
    | Readonly<{ accessRefusal?: MachineAccessRefusalV1; result: Extract<SessionSpawnNewResultV1, { type: 'error' }> }>
);

export function projectRequesterSessionSpawnRefusal(disposition: RequesterSessionSpawnRefusal): ActionExecuteFailure {
    return 'failure' in disposition ? disposition.failure : projectSessionSpawnNewRefusalFailureV1(disposition.result);
}

/** The inventory owner already classifies a known own Machine; uncertain custody still needs access. */
export async function readRequesterSessionSpawnDisposition(params: Readonly<{
    accountId: string;
    machineId: string;
    publishedAccess: Machine['access'];
    readAccess(): Promise<unknown>;
}>): Promise<RequesterSessionSpawnDisposition> {
    if (params.publishedAccess?.accessState === 'ready'
        && params.publishedAccess.custodian.accountId === params.accountId) return { kind: 'own' };
    let access: unknown;
    try {
        access = await params.readAccess();
    } catch (error) {
        const failure = parseActionExecuteFailure(error);
        if (failure) return { kind: 'refused', failure };
        throw error;
    }
    return resolveRequesterSessionSpawnDisposition({ ...params, access });
}

/** Current Home access selects credential custody only; C41 remains the admission authority. */
export function resolveRequesterSessionSpawnDisposition(params: Readonly<{
    accountId: string;
    machineId: string;
    access: unknown;
}>): RequesterSessionSpawnDisposition {
    const failure = readActionFailureEnvelope(params.access);
    if (failure) return { kind: 'refused', failure };
    const parsed = MachineAccessGrantsListResultV1Schema.safeParse(params.access);
    const unavailable = { kind: 'refused' as const, result: { type: 'error' as const, code: 'target_unavailable' as const, retryable: true } };
    if (!parsed.success) return unavailable;
    const access = parsed.data;
    if ('kind' in access) return { kind: 'refused', accessRefusal: access, result: {
        type: 'error', code: access.code === 'machine_unavailable' ? 'target_unavailable' : 'permission_denied', retryable: false,
    } };
    if (access.machineId !== params.machineId || access.custodian.accountId !== access.access.custodian.accountId) return unavailable;
    if (access.access.accessState !== 'ready') return { kind: 'refused', result: {
        type: 'error', code: access.access.accessState === 'key_pending' ? 'session_data_key_unavailable' : 'permission_denied', retryable: false,
    } };
    const effective = access.access.effectiveAccessClass;
    return access.custodian.accountId === params.accountId ? { kind: 'own' } : { kind: 'requester', machineAccess: access.access, disclosure: {
        ...projectRequesterSessionCredentialDisclosure({ disposition: 'ordinary_requester', accountId: params.accountId, machineId: params.machineId,
            effectiveAccessClass: effective }),
        // The Home can also start Full access without the sign-in.
        ...(access.access.sessionStart === 'scoped' ? { fullSignIn: false } : {}),
        custodian: access.custodian,
    }, ...(effective ? { accessClass: { effective, restrictableSources: access.ownAccessSources
        .filter(source => source.accessClass !== undefined && source.selfRestricted !== true)
        .map(source => source.principal) } } : {}),
    ...(access.access.sessionStart ? { sessionStart: access.access.sessionStart } : {}) };
}

export type RequesterCredentialDestination = Parameters<typeof projectRequesterCredentialsForDestinationV1>[1];

/**
 * The private credential codec follows Account mode, not stale local key presence.
 * The Machine receives the predecessor content key pair and this Account's own X-Wing
 * public key, which it seals the requester's new records (an Ask) to once the Home's signed
 * proof names it. The recovery secret never leaves; the destination-owner rule keeps the
 * content root on Bob's own installations.
 */
export function serializeRequesterAccountCredentials(accountMode: 'plain' | 'e2ee', credentials: AuthCredentials,
    destination: RequesterCredentialDestination, ownAccountXWingPublicKey: Uint8Array | undefined) {
    const material = accountMode === 'e2ee' && 'encryption' in credentials ? credentials.encryption : undefined;
    const contentKey = accountMode === 'e2ee' && 'secret' in credentials ? deriveRecoveryContentKey(credentials.secret)
        : material ? { publicKey: material.publicKey, machineKey: material.machineKey } : undefined;
    return SessionRequesterBootstrapCredentialsV1Schema.parse(projectRequesterCredentialsForDestinationV1({
        token: credentials.token,
        ...(contentKey ? { encryption: { ...contentKey,
            ...(ownAccountXWingPublicKey ? { accountXWingPublicKey: encodeBase64(ownAccountXWingPublicKey, 'base64') } : {}) } } : {}),
        ...(accountMode === 'e2ee' && isRotatedContentAuthCredentials(credentials) ? { rotatedContent: credentials.rotatedContent } : {}),
    }, destination));
}

/** This Account's current X-Wing public key, read only when its credentials carry a predecessor content key. */
export async function readRequesterAccountXWingPublicKey(
    account: Pick<LazyActionAccountContext, 'credentials' | 'resolveAccountEncryption'>,
    signal?: AbortSignal,
): Promise<Uint8Array | undefined> {
    if (!('secret' in account.credentials) && !('encryption' in account.credentials)) return undefined;
    const { accountMode, encryption } = await account.resolveAccountEncryption(signal);
    return accountMode === 'e2ee' ? await encryption?.readOwnAccountXWingPublicKey() : undefined;
}

/** The private spawn wire shape follows the shared requester Account credential codec. */
export function buildRequesterSessionCreationContext(
    accountMode: 'plain' | 'e2ee',
    credentials: AuthCredentials,
    destination: RequesterCredentialDestination,
    ownAccountXWingPublicKey: Uint8Array | undefined,
): SessionRequesterCreationContextV1 {
    return SessionRequesterCreationContextV1Schema.parse({
        v: 1, disposition: 'ordinary_requester',
        credentials: serializeRequesterAccountCredentials(accountMode, credentials, destination, ownAccountXWingPublicKey),
    });
}

/** Original-Home key holder preparation, after Action admission and before private Machine dispatch. */
export async function prepareRequesterSessionForSpawn(params: Readonly<{
    accountContext: LazyActionAccountContext;
    destinationOwnerAccountId: string | undefined;
}>): Promise<SessionRequesterCreationContextV1> {
    const context = params.accountContext;
    context.assertCurrent();
    const { accountMode } = await context.resolveAccountEncryption();
    const ownAccountXWingPublicKey = await readRequesterAccountXWingPublicKey(context);
    context.assertCurrent();
    return buildRequesterSessionCreationContext(accountMode, context.credentials,
        { requesterAccountId: context.accountId, destinationOwnerAccountId: params.destinationOwnerAccountId }, ownAccountXWingPublicKey);
}
