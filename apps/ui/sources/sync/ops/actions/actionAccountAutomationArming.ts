import { createHostedChannelsArmingSigningInputV1, type AutomationArmingGrantV1 } from '@happier-dev/protocol/automations/automationApiV3';
import {
    ArmedWorkflowRunMaterialV1Schema,
    prepareAutomationArmingGrantV1,
    type ArmedWorkflowRunMaterialScopeV1,
    type PrepareAutomationArmingGrantV1Input,
} from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ACCOUNT_DELETE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/accountLifecycleActionIdsV1';
import type { BrokerRentalCloseSigningProjectionV1 } from '@happier-dev/protocol/broker/brokerRentalCloseV1';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/actionInputApprovalDigestV1';
import type { BrokerConnectedAccountCredentialV1, BrokerEntryHeaderV1, BrokerEntryV1, BrokerJobV1, BrokerPressV1, BrokerSealedSecretV1, BrokerScopedEntryHeaderV1, BrokerScopedEntryV1, SignedBrokerEntryV1,
    SignedBrokerWithdrawalV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65, signInitialAccountMlDsa65Proof, verifyAccountMlDsa65,
    signPinnedInitialAccountMlDsa65Proof } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { XWING_DRAFT11_PUBLIC_KEY_BYTES } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { sealPrivateBrokerCredentialV1, sealXWingBoxV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';
import { sealBrokerOperandV1 } from '@happier-dev/protocol/broker/brokerOperandV1';
import { createBrokerOperationSigningInputV1, DeploymentBrokerEnrollmentPackageV1Schema, PrivateBrokerOperationRequestV1Schema,
    type PrivateBrokerTargetPinV1, type SignedPrivateBrokerOperationV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { createBrokerEffectSigningInputV1, PrivateBrokerEffectRequestV1Schema, type PrivateBrokerDeploymentEffectIntentV1,
    type SignedPrivateBrokerEffectV1 } from '@happier-dev/protocol/deployments/deploymentBrokerEffectV1';
import { createDeploymentTargetClaimSigningInputV1, type DeploymentTargetClaimSubjectV1 } from '@happier-dev/protocol/deployments/deploymentDeployIntentV1';
import type { DeploymentTargetClaimV1 } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
import { normalizeScmHostingRepositoryIdentity } from '@happier-dev/protocol/scm/hostingRepositoryIdentity';
import { StrictJsonValueSchema, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { verifyAccountPqCurrentBinding, type AccountPqCurrentBindingProof } from '@happier-dev/protocol/crypto/accountPqCurrentBinding';
import { deriveAccountSigningSeedV2, deriveKey } from '@happier-dev/protocol/crypto/keyDerivation';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import type { RequesterAccountKeyProofV1 } from '@happier-dev/protocol/crypto/accountKeyProofV1';
import { PAIRING_CONTENT_RELINK_REQUIRED } from '@happier-dev/protocol/crypto/pairingProvisioning';
import { createOwnMachineAccountKeysFailure } from '@happier-dev/protocol/sessions/creation/sessionMachineEncryptionAdmission';
import { deriveEd25519KeyPair } from '@happier-dev/protocol/crypto/ed25519';
import {
    AutomationArmingResourceV1Schema,
    RestrictedArmingDelegationScopeV1Schema,
    signRestrictedArmingDelegationV1,
    TEAM_CONTROLLER_ARMING_INSTALLATION_READ_METHOD_V1,
    TEAM_CONTROLLER_ARMING_KEY_METHOD_V1,
    verifyControllerArmingKeyProofV1,
    type RestrictedArmingDelegationScopeV1,
    type RestrictedArmingDelegationV1,
    type TeamControllerArmingInstallationReadRequestV1,
} from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { decodeCanonicalBase64UrlFixedLength } from '@happier-dev/protocol/machines/peer/mediation/strictBase64Url';
import { readMachineInstallationBindingPayloadV1, verifyMachineInstallationBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { RPC_ERROR_CODES, readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';
import { ResourceCurrentAccountRecipientV1Schema } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import { AccountRecipientKeyUnavailableError } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';

import type { LazyActionAccountContext } from './actionAccountContext';
import type { withAccountInstallationCapability as WithAccountInstallationCapability } from '@/sync/api/machines/managedInstallationTransport';
import type { readAccountResourceSealRecipient } from '@/sync/api/account/readAccountResourceSealRecipient';
import { readCredentialAuthorityKind } from '@/auth/context/credentialAuthority';
import { isLegacyAuthCredentials, readAccountE2eeCustody, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { randomUUID } from '@/platform/randomUUID';

type AccountCustodyFacts = 'randomBytes' | 'signDelegation' | 'requesterBinding' | 'requesterXWingPublicKey';

type DeviceArm = Extract<PrepareAutomationArmingGrantV1Input, { kind: 'personal-device' }>;
type DeviceController = Pick<DeviceArm['installation'], 'machineId' | 'installationId'>;
type HostedWorkflowArm = Extract<PrepareAutomationArmingGrantV1Input, { kind: 'hosted-workflow' }>;
type HostedChannelsArm = Extract<PrepareAutomationArmingGrantV1Input, { kind: 'hosted-channels' }>;

export type ScopedAutomationArmingGrantInput =
    | (Omit<DeviceArm, AccountCustodyFacts | 'kind' | 'installation' | 'controllerAccountMlDsa65Pk' | 'requestAttestation'>
        & Readonly<{ kind: 'device'; controller: DeviceController }>)
    | Omit<HostedWorkflowArm, AccountCustodyFacts | 'signBrokerArm' | 'now'>
    | HostedChannelsArm;

type PreparedScopedAutomationArmingGrant = Readonly<{
    kind: DeviceArm['kind'] | 'hosted-workflow' | 'hosted-channels';
    grant: AutomationArmingGrantV1;
}>;

export type InstalledAccountSigningAuthority = Readonly<{
    homeId: string | undefined;
    accountId: string;
    credentials: AuthCredentials;
    isCurrent: () => boolean;
}>;

function hasCurrentInstalledAccount<T extends InstalledAccountSigningAuthority>(authority: T): authority is T & { homeId: string } {
    return Boolean(authority.homeId && authority.isCurrent() && readCredentialAuthorityKind(authority.credentials.token) === 'account');
}

function readInstalledAccountSigningAuthority(authority: InstalledAccountSigningAuthority) {
    if (!hasCurrentInstalledAccount(authority)) return null;
    const { credentials, homeId, accountId } = authority;
    if (!isLegacyAuthCredentials(credentials) || readAccountE2eeCustody(credentials) !== 'active') return null;
    return { credentials, homeId, accountId };
}

export async function withInstalledAccountRecoverySigningSeed<T>(authority: InstalledAccountSigningAuthority,
    use: (seed: Uint8Array) => Promise<T>): Promise<T | null> {
    const admitted = readInstalledAccountSigningAuthority(authority);
    const recoverySecret = admitted && decodeCanonicalBase64UrlFixedLength(admitted.credentials.secret, 32);
    if (!recoverySecret) return null;
    try {
        const seed = deriveAccountSigningSeedV2(recoverySecret);
        try {
            const result = await use(seed);
            return authority.isCurrent() ? result : null;
        } finally {
            seed.fill(0);
        }
    } finally {
        recoverySecret.fill(0);
    }
}

export async function signInstalledPrivateBrokerProof(authority: InstalledAccountSigningAuthority,
    accountSigningPublicKey: string | null, message: Uint8Array): Promise<string | null> {
    const admitted = readInstalledAccountSigningAuthority(authority);
    if (!admitted) return null;
    const recoverySecret = decodeCanonicalBase64UrlFixedLength(admitted.credentials.secret, 32);
    if (!recoverySecret) return null;
    try {
        // Recovered cancellation has no local enrollment. The Broker checks its independently stored pin.
        const signature = accountSigningPublicKey === null
            ? encodeBase64(await signInitialAccountMlDsa65Proof(message, recoverySecret, getRandomBytes), 'base64url')
            : await signPinnedInitialAccountMlDsa65Proof({ message, recoverySecret, randomBytes: getRandomBytes,
                accountMlDsa65Pk: accountSigningPublicKey });
        return authority.isCurrent() ? signature : null;
    } finally {
        recoverySecret.fill(0);
    }
}

export type InstalledBrokerJobAuthority = InstalledAccountSigningAuthority & Readonly<{
    encryptionMode?: 'e2ee' | 'plain';
    signal?: AbortSignal;
}>;

export type SelectedBrokerEntry = Readonly<{
    signedEntry: SignedBrokerEntryV1;
    // This is the selected digest from the App's own record. The supplied entry is a candidate.
    entryDigest: string;
}>;

type PreparedBrokerEntry = SelectedBrokerEntry & Readonly<{ enrollment: SignedBrokerEntryV1 & { sealedSecret: BrokerSealedSecretV1 } }>;

export async function withInstalledBrokerJobSigningSeed<T>(authority: InstalledBrokerJobAuthority, enrollment: boolean,
    use: (homeId: string, seed: Uint8Array) => Promise<T>): Promise<T | null> {
    authority.signal?.throwIfAborted();
    if (!hasCurrentInstalledAccount(authority)) return null;
    const { homeId, accountId, signal } = authority;
    if (authority.encryptionMode !== 'plain') {
        return withInstalledAccountRecoverySigningSeed(authority, async seed => {
            const result = await use(homeId, seed);
            signal?.throwIfAborted();
            return result;
        });
    }
    const { enrollPlainInstalledBrokerSigningSeed, plainInstalledBrokerSignerKey, readPlainInstalledBrokerSigningSeed }
        = await import('./plainInstalledBrokerSigner');
    const key = await plainInstalledBrokerSignerKey(homeId, accountId);
    if (!authority.isCurrent()) return null;
    const seed = enrollment ? await enrollPlainInstalledBrokerSigningSeed(key, signal) : await readPlainInstalledBrokerSigningSeed(key);
    if (!seed) return null;
    try {
        signal?.throwIfAborted();
        if (!authority.isCurrent()) return null;
        const result = await use(homeId, seed);
        signal?.throwIfAborted();
        return authority.isCurrent() ? result : null;
    } finally {
        seed.fill(0);
    }
}

export function plainBrokerSignerOnAnotherDevice({ homeId, accountId }: Pick<InstalledBrokerJobAuthority, 'homeId' | 'accountId'>): never {
    const code = 'plain_broker_signer_on_another_device';
    throw createActionExecuteFailureError({
        ok: false, errorCode: code, error: code, details: { recoveryAction: 'use_this_device', homeId, accountId }, effectAttempted: false,
    });
}

/** Publishes discovery for this device. Existing Broker entries and permissions retain their original pins. */
export async function publishInstalledPlainBrokerSigner(
    account: Pick<LazyActionAccountContext, 'accountId' | 'serverIdentityId' | 'credentials' | 'request' | 'accountLifetime' | 'invocationSignal'>,
    authority: InstalledBrokerJobAuthority,
    predecessor: string | null | Readonly<{ kind: 'read_current_on_confirmation' }> = null,
    signal: AbortSignal | undefined = authority.signal,
): Promise<'published' | 'plain_broker_signer_changed' | 'broker_signer_unavailable'> {
    if (authority.encryptionMode !== 'plain' || authority.accountId !== account.accountId
        || authority.homeId !== account.serverIdentityId) return 'broker_signer_unavailable';
    const {
        ACCOUNT_PLAIN_BROKER_SIGNING_KEY_PATH_V1, createPlainBrokerSigningNominationInputV1,
        PlainBrokerSigningCurrentV1Schema, PlainBrokerSigningNominationConflictV1Schema, SignedPlainBrokerSigningNominationV1Schema,
    } = await import('@happier-dev/protocol/broker/plainBrokerSigningDirectoryV1');
    const { withActionAccountRequestSignal } = await import('./actionAccountContext');
    return await withActionAccountRequestSignal(account, signal, async ownedSignal => {
        let expectedPriorSigningPublicKey: string | null;
        const confirmed = predecessor !== null && typeof predecessor === 'object';
        if (confirmed) {
            const response = await account.request(ACCOUNT_PLAIN_BROKER_SIGNING_KEY_PATH_V1, {
                method: 'GET', signal: ownedSignal, headers: { Authorization: `Bearer ${account.credentials.token}` },
            }, { includeAuth: false, retry: 'none' });
            ownedSignal?.throwIfAborted();
            const current = PlainBrokerSigningCurrentV1Schema.safeParse(await response.json().catch(() => null));
            if (!response.ok || !current.success) return 'broker_signer_unavailable';
            expectedPriorSigningPublicKey = current.data.signingPublicKey;
        } else {
            expectedPriorSigningPublicKey = predecessor;
        }
        const nomination = await withInstalledBrokerJobSigningSeed({ ...authority, signal: ownedSignal }, true, async (homeId, seed) => {
            const signingPublicKey = encodeBase64(await deriveAccountMlDsa65PublicKey(seed), 'base64url');
            if (confirmed && signingPublicKey === expectedPriorSigningPublicKey) return 'published' as const;
            const statement = {
                v: 1 as const, homeId, accountId: authority.accountId, expectedPriorSigningPublicKey, signingPublicKey,
            };
            const signature = await signAccountMlDsa65(createPlainBrokerSigningNominationInputV1(statement), seed, getRandomBytes);
            return SignedPlainBrokerSigningNominationV1Schema.safeParse({ statement, signature: encodeBase64(signature, 'base64url') });
        });
        if (nomination === 'published') return nomination;
        if (!nomination?.success) return 'broker_signer_unavailable';
        const response = await account.request(ACCOUNT_PLAIN_BROKER_SIGNING_KEY_PATH_V1, {
            method: 'PUT', signal: ownedSignal,
            headers: { Authorization: `Bearer ${account.credentials.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(nomination.data),
        }, { includeAuth: false, retry: 'none' });
        if (response.status === 204) return 'published';
        if (response.status === 409) {
            const refusal = PlainBrokerSigningNominationConflictV1Schema.safeParse(await response.json().catch(() => null));
            if (refusal.success && refusal.data.error === 'plain_broker_signer_changed') return refusal.data.error;
        }
        return 'broker_signer_unavailable';
    });
}

/** Signs the target its owner confirms; null when this installation holds no signing key. */
export function signInstalledDeploymentTargetClaim(authority: InstalledBrokerJobAuthority,
    subject: DeploymentTargetClaimSubjectV1): Promise<DeploymentTargetClaimV1 | null> {
    return withInstalledBrokerJobSigningSeed(authority, false, async (homeId, seed) => ({
        v: 1, signature: encodeBase64(await signAccountMlDsa65(createDeploymentTargetClaimSigningInputV1({
            ...subject, homeId, accountId: authority.accountId,
        }), seed, getRandomBytes), 'base64url'),
    }));
}

/** Whether this installation's own key signed exactly this target; null when it holds no signing key. */
export function verifyInstalledDeploymentTargetClaim(authority: InstalledBrokerJobAuthority,
    subject: DeploymentTargetClaimSubjectV1, claim: DeploymentTargetClaimV1 | undefined): Promise<boolean | null> {
    return withInstalledBrokerJobSigningSeed(authority, false, async (homeId, seed) => {
        if (!claim) return false;
        const { verifyBrokerOwnerSignatureV1 } = await import('@happier-dev/protocol/broker/brokerJobV1');
        return verifyBrokerOwnerSignatureV1(encodeBase64(await deriveAccountMlDsa65PublicKey(seed), 'base64url'), claim.signature,
            createDeploymentTargetClaimSigningInputV1({ ...subject, homeId, accountId: authority.accountId }));
    });
}

type InstalledBrokerEntryInput = Readonly<{
    brokerId: string;
    wrappingKey: Readonly<{ keyId: string; publicKey: string }>;
    entry: Omit<BrokerEntryHeaderV1, 'v' | 'brokerId' | 'homeId' | 'accountId' | 'ownerSigningPublicKey'>;
    previousOwnerSigningPublicKey?: string;
}>;

export async function prepareInstalledBrokerEntry(authority: InstalledBrokerJobAuthority,
    input: InstalledBrokerEntryInput & Readonly<{ secret: JsonValue }>): Promise<PreparedBrokerEntry | null> {
    return prepareSignedInstalledBrokerEntry(authority, input, input.secret);
}

async function prepareSignedInstalledBrokerEntry(authority: InstalledBrokerJobAuthority, input: InstalledBrokerEntryInput,
    secret: JsonValue, completion?: BrokerEntryV1['completion']): Promise<PreparedBrokerEntry | null> {
    if (!decodeCanonicalBase64UrlFixedLength(input.wrappingKey.publicKey, XWING_DRAFT11_PUBLIC_KEY_BYTES)) return null;
    const { BrokerEntryHeaderV1Schema } = await import('@happier-dev/protocol/broker/brokerJobV1');
    return withInstalledBrokerJobSigningSeed(authority, input.previousOwnerSigningPublicKey === undefined, async (homeId, seed) => {
        const ownerSigningPublicKey = encodeBase64(await deriveAccountMlDsa65PublicKey(seed), 'base64url');
        if (input.previousOwnerSigningPublicKey !== undefined && ownerSigningPublicKey !== input.previousOwnerSigningPublicKey) return null;
        const parsed = BrokerEntryHeaderV1Schema.safeParse({
            ...input.entry, v: 1, brokerId: input.brokerId, homeId, accountId: authority.accountId, ownerSigningPublicKey,
        });
        if (!parsed.success) return null;
        return sealAndSignInstalledBrokerEntry(parsed.data, input.wrappingKey, secret, seed, completion);
    });
}

type InstalledScopedBrokerEntryInput = Readonly<{
    brokerId: string;
    wrappingKey: InstalledBrokerEntryInput['wrappingKey'];
    entry: Omit<BrokerScopedEntryHeaderV1, 'v' | 'brokerId' | 'homeId' | 'ownerSigningPublicKey'>;
}>;

export async function prepareInstalledScopedBrokerEntry(authority: InstalledBrokerJobAuthority,
    input: InstalledScopedBrokerEntryInput & Readonly<{ secret: JsonValue }>, completion?: BrokerScopedEntryV1['completion']) {
    const { BrokerScopedEntryHeaderV1Schema } = await import('@happier-dev/protocol/broker/brokerJobV1');
    return withInstalledBrokerJobSigningSeed(authority, true, async (homeId, seed) => {
        const parsed = BrokerScopedEntryHeaderV1Schema.safeParse({
            ...input.entry, v: 1, brokerId: input.brokerId, homeId,
            ownerSigningPublicKey: encodeBase64(await deriveAccountMlDsa65PublicKey(seed), 'base64url'),
        });
        if (!parsed.success) return null;
        return sealAndSignInstalledBrokerEntry(parsed.data, input.wrappingKey, input.secret, seed, completion);
    });
}

export function sealInstalledBrokerOperand(wrappingKey: InstalledBrokerEntryInput['wrappingKey'], context: Uint8Array,
    value: JsonValue): Promise<BrokerSealedSecretV1 | null> {
    return sealBrokerOperandV1({ wrappingKey, context: () => context, value, randomBytes: getRandomBytes });
}

type InstalledBrokerEntryFor<T> = T extends BrokerScopedEntryHeaderV1 ? BrokerScopedEntryV1 : BrokerEntryV1;

async function sealAndSignInstalledBrokerEntry<T extends BrokerEntryHeaderV1 | BrokerScopedEntryHeaderV1>(
    header: T, wrappingKey: InstalledBrokerEntryInput['wrappingKey'], secret: JsonValue, seed: Uint8Array,
    completion?: InstalledBrokerEntryFor<T>['completion'],
) {
    const { computeBrokerEntryDigestV1, computeBrokerSealedSecretDigestV1, createBrokerEntrySealContextV1,
        createBrokerEntrySigningInputV1 } = await import('@happier-dev/protocol/broker/brokerJobV1');
    const sealedSecret = await sealInstalledBrokerOperand(wrappingKey, createBrokerEntrySealContextV1(header, wrappingKey.keyId), secret);
    if (!sealedSecret) return null;
    const entry = { ...header, sealedSecretDigest: computeBrokerSealedSecretDigestV1(sealedSecret),
        ...(completion ? { completion } : {}) } as BrokerEntryV1 | BrokerScopedEntryV1;
    const signature = encodeBase64(await signAccountMlDsa65(createBrokerEntrySigningInputV1(entry), seed, getRandomBytes), 'base64url');
    const signedEntry = { entry: entry as InstalledBrokerEntryFor<T>, signature };
    return { signedEntry, entryDigest: computeBrokerEntryDigestV1(entry), enrollment: { ...signedEntry, sealedSecret } };
}

type InstalledBrokerOAuthAttempt = PreparedBrokerEntry & Readonly<{
    openUrl(answer: unknown): string | null;
    prepareActivation(returnUrl: string): (SignedBrokerEntryV1 & { returnValue: string }) | null;
    readCompletion(answer: unknown): BrokerConnectedAccountCredentialV1['completion'] | null;
    close(): void;
}>;

type InstalledBrokerOAuthInput = Readonly<{ callbackUrl: string; appCallbackUrl: string; configurationValues: Readonly<Record<string, string | null>> }>;

/** One provider form or consent page this installation opened. Its state and answer key never leave this device. */
async function openInstalledBrokerOAuth<T extends Readonly<{ entryDigest: string }>>(authority: InstalledBrokerJobAuthority,
    input: InstalledBrokerOAuthInput & Readonly<{ destination: string | null; authorizeOrigin: string }>,
    prepare: (secret: JsonValue, completion: NonNullable<BrokerEntryV1['completion']>) => Promise<T | null>) {
    const { BROKER_OAUTH_STATE_PLACEHOLDER_V1, BrokerOAuthSealedStartAnswerV1Schema, BrokerOAuthSealedCompletionAnswerV1Schema,
        computeBrokerOAuthStateDigestV1, resolveBrokerOAuthCallbackV1, openBrokerOAuthAnswerV1, readBrokerOAuthAppCallbackV1, readBrokerOAuthAppReturnV1 }
        = await import('@happier-dev/protocol/broker/brokerOAuthV1');
    const callback = resolveBrokerOAuthCallbackV1(input.callbackUrl, input.destination);
    let authorize: URL;
    try {
        authorize = new URL(input.authorizeOrigin);
    } catch {
        return null;
    }
    if (!callback || !readBrokerOAuthAppCallbackV1(input.appCallbackUrl) || authorize.protocol !== 'https:' || authorize.href !== authorize.origin + '/') return null;

    const stateBytes = getRandomBytes(32);
    let state: string | null = encodeBase64(stateBytes, 'base64url');
    stateBytes.fill(0);
    const answerKey = getRandomBytes(32);
    const { signal } = authority;
    const close = () => {
        signal?.removeEventListener('abort', close);
        answerKey.fill(0);
        state = null;
    };
    const isActive = () => {
        if (state !== null && !signal?.aborted && authority.isCurrent()) return true;
        close();
        return false;
    };
    let keepAttempt = false;
    try {
        const prepared = await prepare({
            answerKey: encodeBase64(answerKey, 'base64url'), configurationValues: input.configurationValues,
        }, { stateDigest: computeBrokerOAuthStateDigestV1(state), callbackUrl: callback.href });
        if (!prepared || !isActive()) return null;

        const { entryDigest } = prepared;
        signal?.addEventListener('abort', close, { once: true });
        keepAttempt = true;
        return {
            prepared, callbackUrl: callback.href, close,
            openStart(answer: unknown) {
                if (!isActive() || state === null) return null;
                const parsed = BrokerOAuthSealedStartAnswerV1Schema.safeParse(answer);
                if (!parsed.success || parsed.data.entryDigest !== entryDigest) return null;
                const opened = openBrokerOAuthAnswerV1(answerKey, parsed.data);
                if (opened?.status !== 'awaitingOAuth') return null;
                const url = new URL(opened.authorizationUrl);
                if (url.protocol !== 'https:' || url.origin !== authorize.origin
                    || url.searchParams.getAll('state').length !== 1 || url.searchParams.get('state') !== BROKER_OAUTH_STATE_PLACEHOLDER_V1) return null;
                url.searchParams.set('state', state);
                return { url, form: opened.form };
            },
            readReturn(returnUrl: string) {
                if (!isActive()) return null;
                const returned = readBrokerOAuthAppReturnV1(returnUrl, input.appCallbackUrl);
                return returned?.entryDigest === entryDigest ? returned : null;
            },
            openConnected(answer: unknown) {
                if (!isActive()) return null;
                const parsed = BrokerOAuthSealedCompletionAnswerV1Schema.safeParse(answer);
                if (!parsed.success || parsed.data.entryDigest !== entryDigest) return null;
                const opened = openBrokerOAuthAnswerV1(answerKey, parsed.data);
                if (opened?.status !== 'connected') return null;
                close();
                return opened;
            },
        };
    } finally {
        if (!keepAttempt) close();
    }
}

export async function prepareInstalledBrokerOAuthEntry(authority: InstalledBrokerJobAuthority,
    input: InstalledBrokerEntryInput & InstalledBrokerOAuthInput & Readonly<{ authorizeOrigin: string }>,
): Promise<InstalledBrokerOAuthAttempt | null> {
    const attempt = await openInstalledBrokerOAuth(authority, { ...input, destination: input.entry.destination },
        (secret, completion) => prepareSignedInstalledBrokerEntry(authority, input, secret, completion));
    if (!attempt) return null;
    const { prepared, callbackUrl, close } = attempt;
    return {
        ...prepared,
        openUrl(answer) {
            const url = attempt.openStart(answer)?.url;
            return url && url.searchParams.getAll('redirect_uri').length === 1 && url.searchParams.get('redirect_uri') === callbackUrl
                ? url.href : null;
        },
        prepareActivation(returnUrl) {
            const returned = attempt.readReturn(returnUrl);
            return returned && { ...prepared.signedEntry, returnValue: returned.returnValue };
        },
        readCompletion(answer) {
            const opened = attempt.openConnected(answer);
            return opened && { accountId: opened.providerAccountId, displayName: opened.displayName };
        },
        close,
    };
}

/** A Home or Team entry the provider completes. Only the installation that started it can activate it. */
export async function prepareInstalledScopedBrokerOAuthEntry(authority: InstalledBrokerJobAuthority,
    input: InstalledScopedBrokerEntryInput & InstalledBrokerOAuthInput & Readonly<{ authorizeOrigin: string }>) {
    const activationSeed = getRandomBytes(32);
    const attempt = await openInstalledBrokerOAuth(authority, { ...input, destination: input.entry.destination },
        async (secret, completion) => prepareInstalledScopedBrokerEntry(authority, { ...input, secret }, {
            ...completion, activationSigningPublicKey: encodeBase64(await deriveAccountMlDsa65PublicKey(activationSeed), 'base64url'),
        })).catch(error => { activationSeed.fill(0); throw error; });
    if (!attempt) { activationSeed.fill(0); return null; }
    const { prepared, callbackUrl, openStart, openConnected } = attempt;
    return {
        ...prepared, callbackUrl, openStart, openConnected,
        async prepareActivation(returnUrl: string) {
            const returned = attempt.readReturn(returnUrl);
            if (!returned) return null;
            const { createBrokerOAuthActivationSigningInputV1 } = await import('@happier-dev/protocol/broker/brokerOAuthV1');
            const activationSignature = encodeBase64(await signAccountMlDsa65(
                createBrokerOAuthActivationSigningInputV1(returned), activationSeed, getRandomBytes,
            ), 'base64url');
            return { ...prepared.signedEntry, returnValue: returned.returnValue, activationSignature };
        },
        close() { activationSeed.fill(0); attempt.close(); },
    };
}

export async function verifySelectedBrokerEntry(selected: SelectedBrokerEntry,
    scope: Readonly<Pick<BrokerEntryHeaderV1, 'brokerId' | 'homeId' | 'accountId'>>, ownerSigningPublicKey: string) {
    const { SignedBrokerEntryV1Schema, computeBrokerEntryDigestV1, createBrokerEntrySigningInputV1, verifyBrokerOwnerSignatureV1 }
        = await import('@happier-dev/protocol/broker/brokerJobV1');
    const parsed = SignedBrokerEntryV1Schema.safeParse(selected.signedEntry);
    if (!parsed.success) return null;
    const { entry, signature } = parsed.data;
    if (entry.brokerId !== scope.brokerId || entry.homeId !== scope.homeId || entry.accountId !== scope.accountId
        || entry.ownerSigningPublicKey !== ownerSigningPublicKey) return null;
    const entryDigest = computeBrokerEntryDigestV1(entry);
    if (entryDigest !== selected.entryDigest
        || !await verifyBrokerOwnerSignatureV1(ownerSigningPublicKey, signature, createBrokerEntrySigningInputV1(entry))) return null;
    return { entry, entryDigest };
}

type InstalledBrokerPressOperand = Readonly<{
    wrappingKey: InstalledBrokerEntryInput['wrappingKey'];
    value: JsonValue;
}>;

type InstalledBrokerPressInput = Readonly<{
    brokerId: string;
    entries: readonly SelectedBrokerEntry[];
    proofLifetimeMs: number;
    actionId: BrokerPressV1['actionId'];
    operationId?: string;
    schedulePermission?: BrokerPressV1['schedulePermission'];
    sessionId?: BrokerPressV1['requester']['sessionId'];
    seal?: InstalledBrokerPressOperand;
}>;

export async function prepareInstalledBrokerPress(authority: InstalledBrokerJobAuthority,
    input: InstalledBrokerPressInput & Readonly<{ input: JsonValue }>): Promise<BrokerJobV1 | null> {
    const body = StrictJsonValueSchema.safeParse(input.input);
    if (!body.success) return null;
    return prepareInstalledBrokerPressForVerifiedEntries(authority, input, verified =>
        input.entries.every(entry => verified.has(entry)) ? body.data : undefined);
}

/** Build a batch input from the entries verified for the installed signer. */
export async function prepareInstalledBrokerPressForVerifiedEntries(authority: InstalledBrokerJobAuthority,
    input: InstalledBrokerPressInput, projectInput: (verified: ReadonlySet<SelectedBrokerEntry>) => JsonValue | undefined,
): Promise<BrokerJobV1 | null> {
    return withInstalledBrokerJobSigningSeed(authority, false, async (homeId, seed) => {
        const { brokerId } = input;
        const accountId = authority.accountId;
        const scope = { brokerId, homeId, accountId };
        const publicKey = encodeBase64(await deriveAccountMlDsa65PublicKey(seed), 'base64url');
        const verified = new Set<SelectedBrokerEntry>();
        for (const selected of input.entries) {
            if (await verifySelectedBrokerEntry(selected, scope, publicKey)) verified.add(selected);
        }
        const body = projectInput(verified);
        if (body === undefined) return null;
        return signInstalledBrokerPress(seed, installedBrokerPressFields(authority, homeId, input), body, Array.from(verified, entry => entry.entryDigest), input.seal);
    });
}

/** A scoped entry digest is published by the Home's domain owner. */
export function prepareInstalledScopedBrokerPress(authority: InstalledBrokerJobAuthority,
    input: Omit<InstalledBrokerPressInput, 'entries'> & Readonly<{ entryDigest: string; input: JsonValue }>,
) {
    return withInstalledBrokerJobSigningSeed(authority, false, (homeId, seed) =>
        signInstalledBrokerPress(seed, installedBrokerPressFields(authority, homeId, input), input.input, [input.entryDigest], input.seal));
}

function installedBrokerPressFields(authority: InstalledBrokerJobAuthority, homeId: string,
    options: Omit<InstalledBrokerPressInput, 'entries'>): Omit<BrokerPressV1, 'entries' | 'inputDigest'> {
    const issuedAt = Date.now();
    return {
        v: 1, homeId, brokerId: options.brokerId, requester: { accountId: authority.accountId, sessionId: options.sessionId ?? null },
        operationId: options.operationId ?? randomUUID(), actionId: options.actionId, issuedAt, expiresAt: issuedAt + options.proofLifetimeMs,
        ...(options.schedulePermission ? { schedulePermission: options.schedulePermission } : {}),
    };
}

export async function prepareInstalledBrokerRentalClosePress(authority: InstalledBrokerJobAuthority,
    projection: BrokerRentalCloseSigningProjectionV1): Promise<BrokerJobV1 | null> {
    const { BrokerRentalCloseInputV1Schema } = await import('@happier-dev/protocol/broker/brokerRentalCloseV1');
    const { brokerId, expiresAt, rentals } = projection;
    const input = BrokerRentalCloseInputV1Schema.parse({
        kind: 'rental-control', command: 'close', managedIds: rentals.map(rental => rental.managedId),
    });
    return withInstalledBrokerJobSigningSeed(authority, false, (homeId, seed) =>
        signInstalledBrokerPress(seed, {
            v: 1, homeId, brokerId, requester: { accountId: authority.accountId, sessionId: null },
            operationId: randomUUID(), actionId: ACCOUNT_DELETE_ACTION_ID_V1, issuedAt: Date.now(), expiresAt,
        }, input, rentals.map(rental => rental.entryDigest)));
}

export async function signInstalledBrokerPress(seed: Uint8Array, fields: Omit<BrokerPressV1, 'entries' | 'inputDigest'>,
    input: JsonValue, digests: readonly string[], seal?: InstalledBrokerPressOperand): Promise<BrokerJobV1 | null> {
    const { BrokerPressV1Schema, createBrokerPressSealContextV1, createBrokerPressSigningInputV1 } = await import('@happier-dev/protocol/broker/brokerJobV1');
    const parsed = BrokerPressV1Schema.safeParse({
        ...fields, entries: [...new Set(digests)].sort().map(entryDigest => ({ entryDigest })),
        inputDigest: computeActionInputApprovalDigestV1(fields.actionId, input),
    });
    if (!parsed.success || Date.now() >= fields.expiresAt) return null;
    const request = parsed.data;
    const sealedInput = seal ? await sealBrokerOperandV1({
        ...seal, context: keyId => createBrokerPressSealContextV1(request, keyId), randomBytes: getRandomBytes,
    }) : undefined;
    if (sealedInput === null) return null;
    const signature = encodeBase64(await signAccountMlDsa65(createBrokerPressSigningInputV1(request, sealedInput), seed, getRandomBytes), 'base64url');
    return Date.now() < request.expiresAt ? { press: { request, signature }, input, ...(sealedInput ? { sealedInput } : {}) } : null;
}

export async function prepareInstalledBrokerWithdrawal(authority: InstalledBrokerJobAuthority, input: Readonly<{
    brokerId: string;
    entry: SelectedBrokerEntry;
    proofLifetimeMs: number;
    wrappingKey: InstalledBrokerEntryInput['wrappingKey'];
    replacementEntryDigest?: string;
    retry?: Readonly<{ previous: SignedBrokerWithdrawalV1; sealedAnswer: string }>;
}>): Promise<SignedBrokerWithdrawalV1 | null> {
    const { keyId, publicKey: wrappingPublicKey } = input.wrappingKey;
    const recipientPublicKey = decodeCanonicalBase64UrlFixedLength(wrappingPublicKey, XWING_DRAFT11_PUBLIC_KEY_BYTES);
    if (!recipientPublicKey) return null;
    const { BROKER_WITHDRAWAL_REPLACEMENT_KIND_V1, BrokerWithdrawalReplacementV1Schema, BrokerWithdrawalV1Schema,
        createBrokerWithdrawalSealContextV1, createBrokerWithdrawalSigningInputV1 } = await import('@happier-dev/protocol/broker/brokerJobV1');
    const { loadXWingDraft11 } = await import('@happier-dev/protocol/crypto/xWingDraft11');
    return withInstalledBrokerJobSigningSeed(authority, false, async (homeId, seed) => {
        const { brokerId } = input;
        const accountId = authority.accountId;
        const publicKey = encodeBase64(await deriveAccountMlDsa65PublicKey(seed), 'base64url');
        const verified = await verifySelectedBrokerEntry(input.entry, { brokerId, homeId, accountId }, publicKey);
        if (!verified) return null;
        const { entry, entryDigest } = verified;
        let target = { entryId: entry.entryId, entryDigest, entryVersion: entry.entryVersion };
        if (input.retry) {
            const { previous, sealedAnswer } = input.retry;
            if (previous.request.entryDigest !== entryDigest || 'savedSecret' in entry.ref) return null;
            const replacement = await openInstalledBrokerWithdrawalAnswer(seed, previous, BROKER_WITHDRAWAL_REPLACEMENT_KIND_V1,
                sealedAnswer, BrokerWithdrawalReplacementV1Schema);
            if (!replacement || replacement.entryDigest === entryDigest) return null;
            target = replacement;
        }
        const issuedAt = Date.now();
        const scope = BrokerWithdrawalV1Schema.parse({
            v: 1, brokerId, homeId, accountId, ...target,
            issuedAt, expiresAt: issuedAt + input.proofLifetimeMs,
            ...('savedSecret' in entry.ref ? { savedSecret: entry.ref } : {}),
            ...(input.replacementEntryDigest ? { replacementEntryDigest: input.replacementEntryDigest } : {}),
        });
        const context = createBrokerWithdrawalSealContextV1(scope, keyId);
        const kem = await loadXWingDraft11();
        const key = deriveWithdrawalAnswerKey(seed, context);
        const plaintext = new TextEncoder().encode(JSON.stringify(encodeBase64(key, 'base64url')));
        let ciphertext: string;
        try {
            ciphertext = encodeBase64(sealXWingBoxV1({ plaintext, recipientPublicKey, purpose: 'private-deployment-broker',
                context, kem, randomBytes: getRandomBytes }), 'base64url');
        } finally {
            key.fill(0);
            plaintext.fill(0);
        }
        const request = { ...scope, answerKey: { keyId, ciphertext } };
        const signature = encodeBase64(await signAccountMlDsa65(createBrokerWithdrawalSigningInputV1(request), seed, getRandomBytes), 'base64url');
        if (Date.now() >= request.expiresAt) {
            throw createActionExecuteFailureError({ ok: false, errorCode: 'broker_signer_unavailable', error: 'broker_signer_unavailable' });
        }
        return { request, signature };
    });
}

function deriveWithdrawalAnswerKey(seed: Uint8Array, context: Uint8Array): Uint8Array {
    return deriveKey(seed, 'Happier Broker Withdrawal Answer v1', [encodeBase64(context, 'base64url')]);
}

async function openInstalledBrokerWithdrawalAnswer<T>(seed: Uint8Array, withdrawal: SignedBrokerWithdrawalV1,
    kind: string, sealedAnswer: string, schema: { safeParse: (input: unknown) => { success: true; data: T } | { success: false } },
): Promise<T | null> {
    const { request } = withdrawal;
    if (!request.answerKey) return null;
    const { computeSignedBrokerWithdrawalDigestV1, createBrokerWithdrawalSealContextV1 } = await import('@happier-dev/protocol/broker/brokerJobV1');
    const { openBrokerAnswerV1 } = await import('@happier-dev/protocol/broker/brokerOAuthV1');
    const key = deriveWithdrawalAnswerKey(seed, createBrokerWithdrawalSealContextV1(request, request.answerKey.keyId));
    try {
        return openBrokerAnswerV1(key, computeSignedBrokerWithdrawalDigestV1(withdrawal), kind, sealedAnswer, schema);
    } finally {
        key.fill(0);
    }
}

export async function verifyInstalledBrokerWithdrawalReceipt(authority: InstalledBrokerJobAuthority,
    withdrawal: SignedBrokerWithdrawalV1, receipt: unknown): Promise<boolean> {
    return Boolean(await readInstalledBrokerWithdrawalReceipt(authority, withdrawal, receipt));
}

export async function readInstalledBrokerWithdrawalReceipt(authority: InstalledBrokerJobAuthority,
    withdrawal: SignedBrokerWithdrawalV1, receipt: unknown) {
    const { BrokerWithdrawalReceiptV1Schema, BrokerWithdrawalAnswerV1Schema, BROKER_WITHDRAWAL_ANSWER_KIND_V1 }
        = await import('@happier-dev/protocol/broker/brokerJobV1');
    const { request } = withdrawal;
    const parsed = BrokerWithdrawalReceiptV1Schema.safeParse(receipt);
    if (!parsed.success || parsed.data.entryDigest !== request.entryDigest || !request.answerKey
        || request.homeId !== authority.homeId || request.accountId !== authority.accountId) return null;
    return await withInstalledBrokerJobSigningSeed(authority, false, async (_homeId, seed) => {
        const answer = await openInstalledBrokerWithdrawalAnswer(seed, withdrawal, BROKER_WITHDRAWAL_ANSWER_KIND_V1,
            parsed.data.sealedAnswer, BrokerWithdrawalAnswerV1Schema);
        return answer?.entryDigest === request.entryDigest ? answer : null;
    });
}

export type ReviewedPrivateBrokerSource = Pick<PrivateBrokerTargetPinV1, 'projectSourceId'>
    & Partial<Pick<PrivateBrokerTargetPinV1, 'sourceRevision' | 'repository'>>;
export type PrivateBrokerOperationIntent = Readonly<
    | { operation: 'vercel.inspect' | 'withdraw' }
    | { operation: 'enroll' | 'rotate'; token: string }
>;

function readReviewedBrokerEnrollment(authority: InstalledAccountSigningAuthority, trustedEnrollment: unknown,
    source: ReviewedPrivateBrokerSource, requireCurrentSource: boolean) {
    const admitted = readInstalledAccountSigningAuthority(authority);
    const parsed = DeploymentBrokerEnrollmentPackageV1Schema.safeParse(trustedEnrollment);
    if (!admitted || !parsed.success) return null;
    const { binding, target } = parsed.data;
    if (binding.homeId !== admitted.homeId || binding.accountId !== admitted.accountId
        || target.projectSourceId !== source.projectSourceId) return null;
    if (requireCurrentSource) {
        const repository = normalizeScmHostingRepositoryIdentity(source.repository);
        if (!repository || target.sourceRevision !== source.sourceRevision
            || createCanonicalJsonSigningInput(target.repository) !== createCanonicalJsonSigningInput(repository)) return null;
    }
    return parsed.data;
}

export async function preparePrivateBrokerDeploymentEffect(authority: InstalledAccountSigningAuthority,
    trustedEnrollment: unknown, reviewed: ReviewedPrivateBrokerSource
        & Pick<PrivateBrokerTargetPinV1, 'providerAccountId' | 'providerProjectId' | 'providerEnvironment'>,
    intent: PrivateBrokerDeploymentEffectIntentV1, operationId: string): Promise<SignedPrivateBrokerEffectV1 | null> {
    const enrollment = readReviewedBrokerEnrollment(authority, trustedEnrollment, reviewed, true);
    if (!enrollment) return null;
    const { providerAccountId, providerProjectId, providerEnvironment } = reviewed;
    const issuedAt = Date.now();
    const expiresAt = issuedAt + enrollment.proofLifetimeMs;
    const parsed = PrivateBrokerEffectRequestV1Schema.safeParse({ ...enrollment.binding, ...enrollment.target,
        providerAccountId, providerProjectId, providerEnvironment, ...intent, operationId, issuedAt, expiresAt });
    if (!parsed.success) return null;
    const signature = await signInstalledPrivateBrokerProof(authority, enrollment.accountSigningPublicKey, createBrokerEffectSigningInputV1(parsed.data));
    return signature && Date.now() < expiresAt ? { request: parsed.data, signature } : null;
}

/** Withdrawal signs the existing binding. Other operations also require the currently reviewed Source. */
export async function preparePrivateBrokerOperation(
    authority: InstalledAccountSigningAuthority,
    trustedEnrollment: unknown,
    source: ReviewedPrivateBrokerSource,
    intent: PrivateBrokerOperationIntent,
): Promise<SignedPrivateBrokerOperationV1 | null> {
    const enrollment = readReviewedBrokerEnrollment(authority, trustedEnrollment, source, intent.operation !== 'withdraw');
    if (!enrollment) return null;
    const { binding, target, wrappingKey, proofLifetimeMs, accountSigningPublicKey } = enrollment;

    const { operation } = intent;
    const resourceRevision = operation === 'rotate' || operation === 'withdraw' ? binding.resourceRevision + 1 : binding.resourceRevision;
    const scope = { ...binding, ...target, resourceRevision };
    let envelope;
    if ('token' in intent) {
        const publicKey = decodeCanonicalBase64UrlFixedLength(wrappingKey.publicKey, XWING_DRAFT11_PUBLIC_KEY_BYTES);
        if (!publicKey || !intent.token.trim()) return null;
        envelope = await sealPrivateBrokerCredentialV1({ keyId: wrappingKey.keyId, publicKey }, scope, intent.token.trim(), getRandomBytes);
    }
    const issuedAt = Date.now();
    const expiresAt = issuedAt + proofLifetimeMs;
    const request = PrivateBrokerOperationRequestV1Schema.safeParse({ ...scope, operation, issuedAt, expiresAt,
        ...(envelope ? { envelope } : {}), ...(operation === 'vercel.inspect' ? { operationId: randomUUID() } : {}) });
    if (!request.success) return null;
    const signature = await signInstalledPrivateBrokerProof(authority, accountSigningPublicKey, createBrokerOperationSigningInputV1(request.data));
    return signature && Date.now() < expiresAt ? { request: request.data, signature } : null;
}

type ExpectedArmingScope = Readonly<{
    scope: ArmedWorkflowRunMaterialScopeV1;
    resources: RestrictedArmingDelegationScopeV1['resources'];
    requesterBinding: AccountPqCurrentBindingProof;
    installation?: Pick<DeviceArm['installation'], 'homeId' | 'accountId' | 'machineId' | 'installationId'>;
}>;

/** The captured Account client is the sole custodian of the recovery signing key. */
export async function signScopedAutomationArmingDelegation(
    authority: InstalledAccountSigningAuthority,
    expected: ExpectedArmingScope,
    requested: RestrictedArmingDelegationScopeV1,
    proof?: RequesterAccountKeyProofV1,
): Promise<RestrictedArmingDelegationV1 | null> {
    const admitted = readInstalledAccountSigningAuthority(authority);
    if (!admitted) return null;
    const { credentials, homeId, accountId } = admitted;

    const parsed = RestrictedArmingDelegationScopeV1Schema.safeParse(requested);
    if (!parsed.success) return null;
    // This device just made the last two from the same start.
    const { delegate, sealedContentDigest, actionCommitments: _actionCommitments, ...scope } = parsed.data;
    const exactScope = { v: 1, ...expected.scope, resources: expected.resources,
        capability: 'restrictedEnrollmentAndFirstRun' };
    if (scope.homeId !== homeId || scope.accountId !== accountId
        || createCanonicalJsonSigningInput(scope) !== createCanonicalJsonSigningInput(exactScope)) return null;

    if (expected.installation) {
        if (!sealedContentDigest || !proof
            || delegate.kind !== 'teamController' || expected.installation.homeId !== homeId
            || delegate.accountId !== expected.installation.accountId || delegate.machineId !== expected.installation.machineId
            || delegate.installationId !== expected.installation.installationId) return null;
    } else if (proof || sealedContentDigest || delegate.kind !== 'home' || delegate.keyId !== scope.armingGrantId) {
        return null;
    }

    const recoverySecret = decodeCanonicalBase64UrlFixedLength(credentials.secret, 32);
    if (!recoverySecret) return null;
    try {
        let ed25519Pk = credentials.recoveryLocator;
        if (!ed25519Pk) {
            const keys = deriveEd25519KeyPair(recoverySecret);
            try { ed25519Pk = encodeBase64(keys.publicKey, 'base64url'); }
            finally { keys.secretKey.fill(0); }
        }
        const binding = await verifyAccountPqCurrentBinding(expected.requesterBinding, { homeId, accountId, ed25519Pk });
        if (!binding || !authority.isCurrent()) return null;

        const delegation = await signRestrictedArmingDelegationV1({ scope: parsed.data, recoverySecret, randomBytes: getRandomBytes,
            accountMlDsa65Pk: binding.binding.mlDsa65Pk, teamControllerProof: proof });
        if (!delegation && proof && !verifyControllerArmingKeyProofV1(parsed.data, proof, recoverySecret)) {
            throw createActionExecuteFailureError(createOwnMachineAccountKeysFailure());
        }
        return authority.isCurrent() ? delegation : null;
    } finally {
        recoverySecret.fill(0);
    }
}

export async function prepareScopedAutomationArmingGrant(
    authority: InstalledAccountSigningAuthority,
    input: ScopedAutomationArmingGrantInput,
    custody: Readonly<{
        readOwnRecipient: () => ReturnType<typeof readAccountResourceSealRecipient>;
        transport: Omit<Parameters<typeof WithAccountInstallationCapability>[0], 'credentials' | 'homeId' | 'machineId'>;
    }>,
): Promise<PreparedScopedAutomationArmingGrant | null> {
    const admitted = readInstalledAccountSigningAuthority(authority);
    if (!admitted) return null;
    const readOwnRecipient = () => custody.readOwnRecipient().catch(error => {
        if (error instanceof AccountRecipientKeyUnavailableError) return null;
        throw error;
    });
    if (input.kind === 'hosted-channels') {
        if (input.scope.homeId !== admitted.homeId) return null;
        const grant = await prepareAutomationArmingGrantV1(input);
        if (!grant || grant.issuerMode !== 'hosted_escrow' || !grant.hostedDelivery) return null;
        const own = await readOwnRecipient();
        if (!own || !authority.isCurrent()) return null;
        const signature = await signInstalledPrivateBrokerProof(authority, own.signedXWingRecipient.binding.mlDsa65Pk,
            createHostedChannelsArmingSigningInputV1(admitted.accountId, grant));
        return signature ? { kind: input.kind, grant: { ...grant, accountSignature: signature } } : null;
    }
    const material = ArmedWorkflowRunMaterialV1Schema.safeParse(input.material);
    if (!material.success || material.data.scope.homeId !== admitted.homeId
        || material.data.scope.accountId !== admitted.accountId) return null;
    const inputResources: RestrictedArmingDelegationScopeV1['resources'] = [];
    for (const resource of input.resources) {
        const parsed = AutomationArmingResourceV1Schema.safeParse(resource);
        if (!parsed.success) return null;
        if (parsed.data.kind === 'connectedService' && parsed.data.brokerPin) return null;
        inputResources.push(parsed.data);
    }
    const resources = input.kind === 'hosted-workflow' && input.brokerRental
        ? await input.brokerRental.pinResources(inputResources) : inputResources;
    const own = await readOwnRecipient();
    if (!own || !authority.isCurrent()) return null;

    const requesterBinding = own.signedXWingRecipient;
    const common = { material: material.data, resources, requesterBinding,
        requesterXWingPublicKey: own.recipient.publicKey, randomBytes: getRandomBytes };
    const prepare = async (placement: Pick<DeviceArm, 'kind' | 'installation' | 'controllerAccountMlDsa65Pk' | 'requestAttestation'>
        | Pick<HostedWorkflowArm, 'kind' | 'privateBroker' | 'brokerRental' | 'signBrokerArm' | 'now'>) => {
        const expected = { scope: material.data.scope, resources, requesterBinding,
            installation: placement.kind === 'hosted-workflow' ? undefined : placement.installation };
        const prepared = await prepareAutomationArmingGrantV1({ ...common, ...placement,
            signDelegation: (scope, proof) => signScopedAutomationArmingDelegation(authority, expected, scope, proof) });
        return prepared && authority.isCurrent() ? { kind: placement.kind, grant: prepared } : null;
    };
    if (input.kind === 'hosted-workflow') {
        return await prepare({ kind: input.kind, privateBroker: input.privateBroker, brokerRental: input.brokerRental, now: Date.now,
            signBrokerArm: (message, accountSigningPublicKey) => signInstalledPrivateBrokerProof(authority, accountSigningPublicKey, message),
        });
    }

    const { controller } = input;
    const { credentials, homeId, accountId } = admitted;
    const { withAccountInstallationCapability } = await import('@/sync/api/machines/managedInstallationTransport');
    return await withAccountInstallationCapability({ ...custody.transport, credentials, homeId, machineId: controller.machineId }, async invoke => {
        const request = { id: 'tool.systemTasks', method: TEAM_CONTROLLER_ARMING_INSTALLATION_READ_METHOD_V1,
            params: { ...controller, homeId, accountId, resources } } satisfies TeamControllerArmingInstallationReadRequestV1;
        const response = await invoke(request);
        const facts = response?.ok ? ResourceCurrentAccountRecipientV1Schema.safeParse(response.result) : null;
        if (!facts?.success || !facts.data.installation) return null;
        const installation = readMachineInstallationBindingPayloadV1(facts.data.installation);
        if (installation.homeId !== homeId || installation.machineId !== controller.machineId
            || installation.installationId !== controller.installationId) return null;
        // Another member's computer makes this Preset's computers, but only for a start its member presses.
        if (installation.accountId !== accountId) {
            throw Object.assign(new Error('placement_preset_managed_by_other_member'), { code: 'placement_preset_managed_by_other_member' });
        }
        if (!authority.isCurrent()) return null;
        const controllerAccountMlDsa65Pk = requesterBinding.binding.mlDsa65Pk;
        if (!await verifyMachineInstallationBindingV1({ binding: facts.data.installation,
            expected: installation, accountMlDsa65Pk: controllerAccountMlDsa65Pk })) return null;

        return await prepare({ kind: 'personal-device', installation, controllerAccountMlDsa65Pk, requestAttestation: async scope => {
            const attestation = await invoke({ id: 'tool.systemTasks', method: TEAM_CONTROLLER_ARMING_KEY_METHOD_V1, params: scope });
            if (attestation?.ok === false && attestation.error.code === PAIRING_CONTENT_RELINK_REQUIRED) {
                throw createActionExecuteFailureError(createOwnMachineAccountKeysFailure());
            }
            return attestation?.ok ? attestation.result : null;
        } });
    }).catch(error => {
        const code = readRpcErrorCode(error);
        // The Home answers for a controller that is not connected; the person can bring it online and retry.
        if (code === RPC_ERROR_CODES.METHOD_NOT_AVAILABLE || code === 'target_unavailable') {
            throw Object.assign(new Error('automation_controller_online_required', { cause: error }),
                { code: 'automation_controller_online_required' });
        }
        if (code === RPC_ERROR_CODES.FORBIDDEN || code === RPC_ERROR_CODES.METHOD_NOT_FOUND) return null;
        throw error;
    });
}

/** Signs an operator-pinned credential intent for the installed Account. */
export async function signInstalledBrokerConsent(account: LazyActionAccountContext,
    binding: Readonly<{ homeId: string; accountId: string }>, publicKey: string | null, message: Uint8Array, signal?: AbortSignal) {
    const homeId = account.serverIdentityId;
    if (!homeId || homeId !== binding.homeId || account.accountId !== binding.accountId
        || account.credentialAuthorityKind !== 'account') return null;
    const mode = await account.resolveAccountMode(signal);
    account.assertCurrent();
    signal?.throwIfAborted();
    const authority = { homeId, accountId: account.accountId, credentials: account.credentials,
        isCurrent: () => account.accountLifetime.isCurrent() && !signal?.aborted };
    const signature = mode === 'plain'
        ? await withInstalledBrokerJobSigningSeed({ ...authority, encryptionMode: mode, signal }, false, async (_homeId, seed) => {
            const signed = await signAccountMlDsa65(message, seed, getRandomBytes);
            return publicKey === null || await verifyAccountMlDsa65(message, signed, decodeBase64(publicKey, 'base64url'))
                ? encodeBase64(signed, 'base64url') : null;
        })
        : await signInstalledPrivateBrokerProof(authority, publicKey, message);
    account.assertCurrent();
    signal?.throwIfAborted();
    return signature;
}
