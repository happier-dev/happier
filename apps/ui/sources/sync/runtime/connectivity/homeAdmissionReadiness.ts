import { CredentialRequestRedirectError } from '@happier-dev/cli-common/homeTarget';
import { HomeCarrierPolicyError } from "@happier-dev/cli-common/homeEnrollment";
import { IrohError } from '@happier-dev/iroh-native';
import {
    AnyClientUpgradeRequiredV1Schema,
    CLIENT_UPGRADE_REQUIRED_HTTP_STATUS,
    type AnyClientUpgradeRequiredV1,
} from '@happier-dev/protocol/clientCompatibility/upgradeRequiredV1';
import { OperationUpdateRequiredV1AnswerSchema, type OperationUpdateRequiredV1 } from '@happier-dev/protocol/compat/operationUpdateRequiredV1';

import type { AccountEncryptionCurrentnessErrorResponse } from '@happier-dev/protocol/account/encryptionMode';

import { isAccountModeDowngradeUnverifiedError } from '@happier-dev/sync-client';

import { HappyError } from '@/utils/errors/errors';
import { AccountEncryptionCurrentnessReadinessError } from '@/sync/api/account/accountEncryptionCurrentnessReadinessError';
import { AccountEncryptionMaterialUnavailableError, AccountRecoverySignInRequiredError } from '@/sync/encryption/accountEncryptionMaterialUnavailable';
import { HomeCarrierAuthenticationRefusal, ServerScopedTransportUnavailableError } from '@/sync/runtime/homeCarrier';
import { HOME_IDENTITY_MISMATCH_AUTH_CODE, readHomeSignInRejection } from '@/auth/flows/authenticationFailure';
import { retireLocalAccountPresentation } from '@/sync/domains/scope/activeServerAccountScope';
import { forgetAccountWarmCache } from '@/sync/domains/state/warmCachePersistence';
import { readRegisteredStorageState } from '@/sync/domains/state/storageStateReaderBridge';
import type { AppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import type { HomeAdmissionSnapshot } from '@/sync/store/domains/realtime';
import type { AcquiredHomeCarrier } from '@/sync/runtime/homeCarrierPolicy';
import { readHomeClientCertificateFailure, readHomeClientCertificateRefusal, type HomeClientCertificateFailureCode } from '@/sync/runtime/homeClientCertificates/types';

import { isAuthenticationResponseStatus } from './authErrors';
import { readServerUnreachableFetchCode, SERVER_UNREACHABLE_ERROR_CODE } from './transientConnectivityErrors';

type CarrierSelection = Extract<AcquiredHomeCarrier, { kind: 'https' | 'native_iroh' | 'browser_iroh' }>['kind'];

export type HomeAdmissionVerdict =
    | Readonly<{ kind: 'connecting' | 'ready' }>
    | Readonly<{ kind: 'selected'; carrier: CarrierSelection }>
    | Readonly<{ kind: 'unavailable'; code: string; carrier?: 'iroh'; retryable: true }>
    | Readonly<{ kind: 'fail_closed'; code: string; fallbackAllowed: boolean; retryable: false }>
    | Readonly<{ kind: 'offline'; code: typeof SERVER_UNREACHABLE_ERROR_CODE; retryable: true }>
    | Readonly<{ kind: 'auth_failed'; code: HomeCarrierAuthenticationRefusal['code'] | 'unauthorized' | 'forbidden' | 'credential_scope_retired' | 'account_mode_downgrade_unverified' | AccountRecoverySignInRequiredError['code']; status?: 401 | 403; retryable: false }>
    | Readonly<{ kind: 'refused'; code: HomeClientCertificateFailureCode | 'credential_request_redirect_refused' | 'account-encryption-currentness-unavailable'
        | AccountEncryptionMaterialUnavailableError['code'] | AccountEncryptionCurrentnessErrorResponse['recipientEnvelopeReadiness']['reason']; status?: number; retryable: false }>
    | Readonly<{ kind: 'update_required'; status: number; requirement: AnyClientUpgradeRequiredV1 | OperationUpdateRequiredV1; retryable: false }>
    /** The attempt ended without an answer any other verdict names. */
    | Readonly<{ kind: 'failed'; code: 'restore_failed'; retryable: true }>
    | Readonly<{ kind: 'transient'; status?: number; code: 'account-encryption-currentness-unavailable'; retryable: true }>;

export type HomeAdmissionFailure = Extract<HomeAdmissionVerdict, { retryable: boolean }>;

export type HomeAdmissionReadObservation = Readonly<{
    publish: (verdict: HomeAdmissionVerdict) => void;
    isCurrent: () => boolean;
    /** Ends this attempt's reads when the attempt is retired or replaced. */
    signal?: AbortSignal;
}>;

function readHomeCarrierAuthenticationRefusal(error: unknown): HomeAdmissionFailure | null {
    if (error instanceof HomeCarrierAuthenticationRefusal) {
        return { kind: 'auth_failed', code: error.code, retryable: false };
    }
    return null;
}

export function homeAdmissionCarrierVerdict(selection: AcquiredHomeCarrier): HomeAdmissionVerdict {
    if (selection.kind !== 'fail_closed' && selection.kind !== 'unavailable') {
        return { kind: 'selected', carrier: selection.kind };
    }
    const error = selection.error;
    if (selection.kind === 'fail_closed') {
        const refusal = readHomeCarrierAuthenticationRefusal(error);
        if (refusal) return refusal;
        const certificateFailure = readHomeClientCertificateFailure(error);
        if (certificateFailure) return { kind: 'refused', code: certificateFailure.code, retryable: false };
    }
    const carrierCode = error instanceof HomeCarrierPolicyError || error instanceof IrohError
        ? error.code
        : error instanceof CredentialRequestRedirectError ? error.code : selection.kind;
    // Another Home answering where this one was expected is the sign-in's own refusal.
    const code = carrierCode === 'identity_mismatch' ? HOME_IDENTITY_MISMATCH_AUTH_CODE : carrierCode;
    return selection.kind === 'fail_closed'
        ? { kind: selection.kind, code, fallbackAllowed: selection.fallbackAllowed, retryable: false }
        : { kind: selection.kind, code, retryable: true,
            ...(error instanceof IrohError ? { carrier: 'iroh' as const } : {}) };
}

const homeAdmissionExplicitRefusals = new WeakMap<object, HomeAdmissionFailure>();

export function attachHomeAdmissionExplicitRefusal<T extends object>(
    error: T,
    refusal: HomeAdmissionFailure | null,
): T {
    if (refusal) homeAdmissionExplicitRefusals.set(error, refusal);
    return error;
}

export async function readHomeAdmissionExplicitRefusal(response: Response): Promise<HomeAdmissionFailure | null> {
    const { status } = response;
    if (status === 400) {
        const { code } = await readHomeClientCertificateRefusal(response.clone());
        if (code !== 'http_bad_request') return { kind: 'refused', code, retryable: false };
    }
    const body = await response.clone().json().catch((): unknown => null);
    if (isAuthenticationResponseStatus(status)) {
        const code = body && typeof body === 'object' && 'error' in body && body.error === 'credential_scope_retired'
            ? body.error : status === 401 ? 'unauthorized' : 'forbidden';
        if (status === 401 && code !== 'credential_scope_retired' && !readHomeSignInRejection(body)) {
            return { kind: 'offline', code: SERVER_UNREACHABLE_ERROR_CODE, retryable: true };
        }
        return { kind: 'auth_failed', status, code, retryable: false };
    }
    if (status === CLIENT_UPGRADE_REQUIRED_HTTP_STATUS) {
        const upgrade = AnyClientUpgradeRequiredV1Schema.safeParse(body);
        if (upgrade.success) return { kind: 'update_required', status, requirement: upgrade.data, retryable: false };
    }
    const operationUpdate = OperationUpdateRequiredV1AnswerSchema.safeParse(body);
    if (operationUpdate.success) {
        return { kind: 'update_required', status, requirement: operationUpdate.data, retryable: false };
    }
    return null;
}

export function readHomeAdmissionRequestRejection(error: unknown): HomeAdmissionFailure | null {
    const attached = error && typeof error === 'object' ? homeAdmissionExplicitRefusals.get(error) : undefined;
    if (attached) return attached;
    const certificateFailure = readHomeClientCertificateFailure(error);
    if (certificateFailure) return { kind: 'refused', code: certificateFailure.code, retryable: false };
    // This device holds the Account's active keys and the Home reports it Plain: it stays closed and signs in again.
    if (isAccountModeDowngradeUnverifiedError(error)) {
        return { kind: 'auth_failed', code: 'account_mode_downgrade_unverified', retryable: false };
    }
    if (error instanceof AccountRecoverySignInRequiredError) {
        return { kind: 'auth_failed', code: error.code, retryable: false };
    }
    if (error instanceof AccountEncryptionMaterialUnavailableError) {
        return { kind: 'refused', code: error.code, retryable: false };
    }
    if (error instanceof AccountEncryptionCurrentnessReadinessError) {
        return { kind: 'refused', status: error.status, code: error.recipientEnvelopeReadiness.reason, retryable: false };
    }
    if (error instanceof CredentialRequestRedirectError) {
        return { kind: 'refused', code: error.code, status: error.status, retryable: error.retryable };
    }
    if (error instanceof HappyError && error.code === 'account-encryption-currentness-unavailable') {
        const { code, status } = error;
        // A Home without this route predates the Account read every sign-in needs: the Home itself must be updated.
        if (status === 404) return { kind: 'update_required', status, retryable: false,
            requirement: { kind: 'update_required', operation: 'account.encryption.currentness', component: 'server', reason: code } };
        return error.canTryAgain ? { kind: 'transient', status, code, retryable: true }
            : { kind: 'refused', status, code, retryable: false };
    }
    if (error instanceof HappyError && isAuthenticationResponseStatus(error.status)) {
        return error.status === 401
            ? { kind: 'offline', code: SERVER_UNREACHABLE_ERROR_CODE, retryable: true }
            : { kind: 'auth_failed', status: error.status, code: 'forbidden', retryable: false };
    }
    // A request that ended at its time limit got no answer either; the HTTP client names it.
    const unanswered = readServerUnreachableFetchCode(error) !== null
        || (error instanceof Error && error.name === 'ServerFetchWriteTimeoutError');
    return unanswered ? { kind: 'offline', code: SERVER_UNREACHABLE_ERROR_CODE, retryable: true } : null;
}

/** Why a person's switch to a Home failed. An error no owner types still ends as a failed attempt they can repeat. */
export function readHomeOpenFailure(error: unknown): HomeAdmissionFailure {
    return readHomeAdmissionRequestRejection(error)
        ?? readHomeCarrierAuthenticationRefusal(error)
        ?? (error instanceof ServerScopedTransportUnavailableError
            ? { kind: 'unavailable', code: error.code, retryable: true }
            : { kind: 'failed', code: 'restore_failed', retryable: true });
}

export function selectHomeAdmission(
    admission: HomeAdmissionSnapshot | null,
    target: HomeAdmissionSnapshot['target'],
): HomeAdmissionSnapshot | null {
    return admission?.target.serverId === target.serverId
        && admission.target.serverUrl === target.serverUrl
        && admission.target.generation === target.generation ? admission : null;
}

export function readHomeAdmission(target: AppliedActiveServerSnapshot): HomeAdmissionSnapshot | null {
    return selectHomeAdmission(readRegisteredStorageState()?.homeAdmission ?? null, target);
}

/** While no runtime is applied, the Home is still being reached until an attempt ends in its reason. */
export function readUnappliedHomeEndpoint(target: AppliedActiveServerSnapshot): Readonly<{
    status: 'connecting' | 'offline'; reason: string | null;
}> {
    const verdict = readHomeAdmission(target)?.verdict;
    return verdict && 'retryable' in verdict && verdict.kind !== 'auth_failed'
        ? { status: 'offline', reason: 'code' in verdict ? verdict.code : null }
        : { status: 'connecting', reason: null };
}

export function hasPendingHomeAdmission(): boolean {
    return readRegisteredStorageState()?.homeAdmission != null;
}

export function clearHomeAdmission(): void {
    readRegisteredStorageState()?.setHomeAdmission(null);
}

/** Publish the restore owner's observed result while there is no applied runtime. */
export function publishHomeAdmission(
    { serverId, serverUrl, generation }: AppliedActiveServerSnapshot,
    verdict: HomeAdmissionVerdict,
    accountId?: string,
): void {
    const target = { serverId, serverUrl, generation };
    if (verdict.kind === 'auth_failed') {
        retireLocalAccountPresentation(target);
        if (accountId) void forgetAccountWarmCache(serverId, accountId);
    }
    readRegisteredStorageState()?.setHomeAdmission({ target, verdict });
}
