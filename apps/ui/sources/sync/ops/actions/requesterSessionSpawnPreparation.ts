import { SessionRequesterBootstrapCredentialsV1Schema, SessionRequesterCreationContextV1Schema, projectRequesterSessionCredentialDisclosure, type SessionRequesterCreationContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { MACHINE_OWNER_SHARE_REQUIRED, MachineAccessGrantsListResultV1Reader, type AccessibleMachineAccessV1, type MachineAccessRefusalV1, type MachineAccessClassV1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { parseActionExecuteFailure, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import { projectSessionSpawnNewRefusalFailureV1, type SessionSpawnNewResultV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { isLegacyAuthCredentials, isRotatedContentAuthCredentials, isTokenOnlyAuthCredentials, readAccountE2eeCustody, type AuthCredentials } from '@/auth/storage/tokenStorage';
import type { AccountProofKeysV1 } from '@happier-dev/protocol/crypto/accountKeyProofV1';
import { resolveAccountContentSecretKey } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { resolveAccountScopedCryptoMaterialFromCredentials } from '@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials';
import { encodeBase64 } from '@/encryption/base64';
import { requestOtherComputerSignIn } from '@/sync/api/account/accountSignIns';

import type { AccountEncryptionIdentity } from '@happier-dev/sync-client';
import type { LazyActionAccountContext } from './actionAccountContext';
/** `sessionStart` is Home's decision that a start carries no sign-in: whatever the access class, and on the person's own Restricted computer too. */
type RequesterSessionSpawnDisposition = Readonly<{ kind: 'own'; effectiveAccessClass?: MachineAccessClassV1; sessionStart?: AccessibleMachineAccessV1['sessionStart'] }>
    | Readonly<{ kind: 'requester'; machineAccess: AccessibleMachineAccessV1; disclosure: ReturnType<typeof projectRequesterSessionCredentialDisclosure> & Readonly<{ custodian: Readonly<{ accountId: string; displayName?: string | null }> }>;
        /**
         * Full lets whoever controls the Machine read the requester's Account; present only when the Home projects it.
         * `restrictableSources` are the grants whose "Restricted for me" the requester can still turn on.
         */
        accessClass?: Readonly<{ effective: MachineAccessClassV1; restrictableSources: readonly PrincipalRefV1[] }>;
        sessionStart?: AccessibleMachineAccessV1['sessionStart'] }>
    | RequesterSessionSpawnRefusal;

type RequesterSessionSpawnRefusal = Readonly<{ kind: 'refused' }> & (
    | Readonly<{ failure: ActionExecuteFailure }>
    | Readonly<{ accessRefusal?: MachineAccessRefusalV1; result: Extract<SessionSpawnNewResultV1, { type: 'error' }> }>
);

export function projectRequesterSessionSpawnRefusal(disposition: RequesterSessionSpawnRefusal): ActionExecuteFailure {
    if ('failure' in disposition) return disposition.failure;
    if (disposition.accessRefusal?.code === 'access_denied') {
        const { code } = disposition.accessRefusal;
        return { ok: false, errorCode: code, error: code, effectAttempted: false,
            failureCause: { phase: 'machine.access', errorClass: 'RpcError', errorCode: code, httpStatus: null } };
    }
    return projectSessionSpawnNewRefusalFailureV1(disposition.result);
}

/** The inventory owner already classifies a known own Machine; uncertain custody still needs access. */
export async function readRequesterSessionSpawnDisposition(params: Readonly<{
    accountId: string;
    machineId: string;
    publishedAccess: Machine['access'];
    readAccess(): Promise<unknown>;
}>): Promise<RequesterSessionSpawnDisposition> {
    if (params.publishedAccess?.accessState === 'ready'
        && params.publishedAccess.custodian.accountId === params.accountId) return { kind: 'own', effectiveAccessClass: params.publishedAccess.effectiveAccessClass, sessionStart: params.publishedAccess.sessionStart };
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
    const parsed = MachineAccessGrantsListResultV1Reader.safeParse(params.access);
    const unavailable = { kind: 'refused' as const, result: { type: 'error' as const, code: 'target_unavailable' as const, retryable: true } };
    if (!parsed.success) return unavailable;
    const access = parsed.data;
    if (!('kind' in access) && (access.machineId !== params.machineId || access.custodian.accountId !== access.access.custodian.accountId)) return unavailable;
    const refusalCode = 'kind' in access ? access.code : access.access.reason;
    if (refusalCode === MACHINE_OWNER_SHARE_REQUIRED) {
        return { kind: 'refused', failure: { ok: false, errorCode: refusalCode, error: refusalCode, effectAttempted: false } };
    }
    if ('kind' in access) {
        return { kind: 'refused', accessRefusal: access, result: {
            type: 'error', code: access.code === 'machine_unavailable' ? 'target_unavailable' : 'permission_denied', retryable: false,
        } };
    }
    if (access.access.accessState !== 'ready') return { kind: 'refused', result: {
        type: 'error', code: access.access.accessState === 'key_pending' ? 'session_data_key_unavailable' : 'permission_denied', retryable: false,
    } };
    const effective = access.access.effectiveAccessClass;
    return access.custodian.accountId === params.accountId ? { kind: 'own', effectiveAccessClass: effective, sessionStart: access.access.sessionStart } : { kind: 'requester', machineAccess: access.access, disclosure: {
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

/**
 * What a Machine receives of this person's sign-in: the bearer, and this Account's public X-Wing key, which it seals the
 * requester's new records (an Ask) to once the Home's signed proof names it. No Account key leaves this device; the
 * person's own Machine uses the keys its daemon holds.
 */
export function serializeRequesterAccountCredentials(credentials: Pick<AuthCredentials, 'token'>, ownAccountXWingPublicKey: Uint8Array | undefined) {
    return SessionRequesterBootstrapCredentialsV1Schema.parse({ token: credentials.token,
        ...(ownAccountXWingPublicKey ? { accountXWingPublicKey: encodeBase64(ownAccountXWingPublicKey, 'base64') } : {}) });
}

/** This Account's current X-Wing public key, read only when its credentials hold Account keys. */
export async function readRequesterAccountXWingPublicKey(
    account: Pick<LazyActionAccountContext, 'credentials' | 'resolveAccountEncryption'>,
    signal?: AbortSignal,
    admittedIdentity?: AccountEncryptionIdentity,
): Promise<Uint8Array | undefined> {
    if (isTokenOnlyAuthCredentials(account.credentials)) return undefined;
    const { accountMode, encryption } = await account.resolveAccountEncryption(signal, admittedIdentity);
    return accountMode === 'e2ee' ? await encryption?.readOwnAccountXWingPublicKey() : undefined;
}

/**
 * The one Account key this device uses for a proof, for a request to the person's own Machine. After a recovery-key
 * replacement only the current root counts. Keys an Account kept after moving to Plain are used only when named as `historical`.
 */
export function resolveAccountProofKeys(credentials: AuthCredentials, custody: 'active' | 'historical' = 'active'): AccountProofKeysV1 {
    if (readAccountE2eeCustody(credentials) !== custody) return {};
    if (isLegacyAuthCredentials(credentials) && credentials.recoveryLocator || isRotatedContentAuthCredentials(credentials)) {
        const { contentRoot } = resolveAccountScopedCryptoMaterialFromCredentials(credentials, true, true);
        return contentRoot ? { contentRoot } : {};
    }
    return { contentKey: resolveAccountContentSecretKey(resolveAccountScopedCryptoMaterialFromCredentials(credentials)) };
}

/**
 * What the named Machine receives, read right before it is sealed. Another person's Machine gets the sign-in the Home
 * makes for it; this device's own sign-in goes only to the person's own Machine, and never stands in when the Home refuses.
 */
export async function prepareRequesterAccountCredentials(
    account: LazyActionAccountContext,
    target: Readonly<{ machineId: string; ownMachine: boolean }>,
    signal?: AbortSignal,
    admittedIdentity?: AccountEncryptionIdentity,
) {
    const [ownAccountXWingPublicKey, token] = await Promise.all([
        readRequesterAccountXWingPublicKey(account, signal, admittedIdentity),
        target.ownMachine ? account.credentials.token : requestOtherComputerSignIn(target.machineId, { accountContext: account, signal }),
    ]);
    account.assertCurrent();
    return serializeRequesterAccountCredentials({ token }, ownAccountXWingPublicKey);
}

/** The private spawn wire shape follows the shared requester Account credential codec. */
export function buildRequesterSessionCreationContext(
    credentials: ReturnType<typeof serializeRequesterAccountCredentials>): SessionRequesterCreationContextV1 {
    return SessionRequesterCreationContextV1Schema.parse({ v: 1, disposition: 'ordinary_requester', credentials });
}

/** Sign-in preparation for another person's Machine, after Action admission and before private Machine dispatch. */
export async function prepareRequesterSessionForSpawn(context: LazyActionAccountContext, machineId: string,
    signal?: AbortSignal): Promise<SessionRequesterCreationContextV1> {
    context.assertCurrent();
    return buildRequesterSessionCreationContext(await prepareRequesterAccountCredentials(context, { machineId, ownMachine: false }, signal));
}
