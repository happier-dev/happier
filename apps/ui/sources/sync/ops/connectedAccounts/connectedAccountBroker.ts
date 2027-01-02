import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { DEPLOYMENT_LOGS_READ_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { verifyBrokerRentalSessionSignInPacketV1, type BrokerRentalSessionSignInDeliveryV1,
    type BrokerRentalSessionSignInRequestV1 } from '@happier-dev/protocol/broker/brokerRentalReceiptV1';
import type { MachineInstallationBindingPayloadV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { readHostedBrokerCredentialRefreshModes } from '@happier-dev/protocol/broker/hostedBrokerPluginDeclarations.generated';
import type {
    ConnectedAccountAttemptSettlementRequest, ConnectedAccountAttemptSettlementResult,
} from '@happier-dev/cli-common/connectedAccounts';
import {
    readQualifiedConnectedAccountConfigurationMaterial, readQualifiedConnectedAccountCredentialMaterial,
} from '@happier-dev/cli-common/connectedAccounts/credentialMaterial';
import type { CloudSessionBrokerCredentialTransferV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { readConnectedAccountSettlementMetadata } from '@happier-dev/cli-common/connectedAccounts/credentialSettlement';
import { ConnectedServiceApiError } from '@/sync/api/account/connectedServiceApiError';
import { isHappierCloudHomeOrigin } from '@happier-dev/cli-common/happierCloud';
import {
    BrokerPersonPermissionBatchResultV1Schema, BrokerPermissionKeyChangeDetailsV1Schema, computeBrokerPermissionDigestV1,
    createBrokerPermissionSigningInputV1,
    HOME_BROKER_PERMISSIONS_PATH_V1, type BrokerPermissionRefV1,
} from '@happier-dev/protocol/broker/brokerPermissionV1';
import {
    TeamCredentialBrokerPermissionPreparationV1Schema, TeamCredentialBrokerPermissionReadV1Schema,
    type TeamCredentialBrokerShareValueInputV1, TeamCredentialBrokerShareValueResultV1Schema,
    TeamCredentialDirectMaterialPreparationResponseV1Schema, TeamCredentialDirectMaterialUpsertResponseV1Schema,
    computeTeamCredentialSourceMemberKeyV1, teamCredentialDirectMaterialPathV1,
    type TeamCredentialDirectMaterialUpsertRequestV1,
} from '@happier-dev/protocol/teams/credentials/directMaterialV1';
import {
    admitTeamCredentialShareV1, type TeamCredentialSharesV1,
} from '@happier-dev/protocol/teams/credentials/shareRecordV1';
import type { TeamCredentialSourceBindingV1 } from '@happier-dev/protocol/teams/credentials/sourceBindingV1';
import { TEAM_CREDENTIAL_BROKER_SHARE_VALUE_ACTION_ID_V1 } from '@happier-dev/protocol/teams/credentials/actionIdsV1';
import type { DeploymentHostedEffectActionIdV1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import type { DeploymentHostedCredentialPinV1 } from '@happier-dev/protocol/deployments/deploymentIdentifiersV1';
import { projectPrivateLabelForRecipientV1 } from '@happier-dev/protocol/crypto/privateLabelSchemaV1';
import { createPrivateLabelClientForActionAccountContext } from '@/sync/ops/privateLabels/privateLabelClient';
import { teamCredentialDisplayNameBinding } from '@/sync/ops/teams/teamCredentialLabels';
import { readOwnedDeploymentSavedSecretBrokerShare } from '@/sync/ops/settings/deploymentSavedSecretBroker';
import { openTeamCredentialShareRecord } from '@/sync/ops/teams/teamCredentialShareRecord';
import { TeamCredentialResourceErrorV1Schema, TeamCredentialResourcePageV1Schema } from '@happier-dev/protocol/teams';
import { prepareInstalledBrokerPersonPermissions, prepareInstalledBrokerPersonPress, prepareInstalledSealedResultBrokerPress } from '@/sync/ops/actions/actionBrokerSchedulePermission';
import { homeDomainActionTransportV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { answerReader, createAnswerReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { captureLazyActionAccountContext, type LazyActionAccountContext, withActionAccountRequestSignal } from '@/sync/ops/actions/actionAccountContext';
import { createActionExecuteFailureError, parseActionExecuteFailure, type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
    BrokerEntryReplacementDetailsV1Schema, BrokerEntrySuccessV1Schema, BrokerJobSuccessV1Schema, BrokerWithdrawalReplacementDetailsV1Schema,
    HOME_BROKER_ENTRIES_PATH_V1, HOME_BROKER_JOBS_PATH_V1, HOME_BROKER_WITHDRAW_ENTRY_PATH_V1,
    verifyBrokerOwnerSignatureV1, type BrokerConnectedAccountCredentialV1, type SignedBrokerWithdrawalV1,
} from '@happier-dev/protocol/broker/brokerJobV1';
import { QualifiedConnectedAccountCredentialSecretUnavailableError } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import type { QualifiedConnectedAccountCredentialSnapshotV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { randomUUID } from '@/platform/randomUUID';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { classifyHttpMutationRequestFailure } from '@/sync/http/mutationRequestOutcome';
import type { ServerFetch } from '@/sync/http/client';
import { isInstalledBrokerOAuthPin, loadAppConfig, type AppConfig } from '@/sync/runtime/appConfig';
import {
    plainBrokerSignerOnAnotherDevice, prepareInstalledBrokerEntry, prepareInstalledBrokerOAuthEntry, prepareInstalledBrokerPress, prepareInstalledBrokerWithdrawal,
    publishInstalledPlainBrokerSigner, readInstalledBrokerWithdrawalReceipt, withInstalledAccountRecoverySigningSeed,
} from '@/sync/ops/actions/actionAccountAutomationArming';
import { HOSTED_REPOSITORY_WEBHOOK_REMOVAL_UNCONFIRMED } from '@happier-dev/protocol/automations/event-setup-result';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { describeWebhookMayRemain } from '@/components/workflows/presentation/describeWebhookMayRemain';
import { t } from '@/text';
import { offerTeamComputeStartPermissions } from '@/sync/ops/teams/teamComputeBrokerPermissions';
import { TeamComputeErrorV1Schema } from '@happier-dev/protocol/home/governance';
import { createUiConnectedAccountCredentialPersistence } from './connectedAccountCredentialPersistence';
import { createUiConnectedAccountComputerPermissions } from './connectedAccountComputerPermissions';

type Enrollment = Parameters<typeof prepareInstalledBrokerOAuthEntry>[1];
type Begin = Readonly<{
    ref: QualifiedConnectedAccountRef;
    modeId: string;
    authorizeOrigin: string;
    settings: Enrollment['entry']['settings'];
    secrets: Enrollment['configurationValues'];
    expectedCredentialRevision: QualifiedConnectedAccountCredentialSnapshotV4['credentialRevision'];
    expectedConfigurationRevision: QualifiedConnectedAccountCredentialSnapshotV4['configurationRevision'];
    stagedAccountConfigurationContent?: unknown;
}>;

export const brokerJobAnswer: ReturnType<typeof answerReader<typeof BrokerJobSuccessV1Schema>> = answerReader(BrokerJobSuccessV1Schema);

export function connectedAccountBrokerFailure(code: string, failureCause?: ActionFailureCauseV1): never {
    throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code, ...(failureCause ? { failureCause } : {}) });
}

export async function withBrokerFailure<T>(invoke: () => Promise<T>): Promise<T> {
    try {
        return await invoke();
    } catch (error) {
        const failure = parseActionExecuteFailure(error);
        if (!failure) throw error;
        throw new PluginError({ code: failure.errorCode, message: failure.error,
            details: StrictJsonValueSchema.safeParse(failure.details).data, failureCause: failure.failureCause }, { cause: error });
    }
}

export async function postUiBrokerRequest(request: ServerFetch, token: string, path: string, value: unknown,
    binary?: { contentType: string; body: ArrayBuffer }, signal?: AbortSignal, missingAnswer?: 'outcome_unknown') {
    const response = await request(path, {
        method: 'POST', signal,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': binary?.contentType ?? 'application/json' },
        body: binary?.body ?? JSON.stringify(value),
    }, { includeAuth: false, retry: 'none' });
    const answer: unknown = await response.json().catch(() => null);
    if (!response.ok) {
        const failure = parseActionExecuteFailure(answer);
        if (failure) throw createActionExecuteFailureError(failure);
        const refusal = TeamComputeErrorV1Schema.safeParse(answer);
        return connectedAccountBrokerFailure(refusal.success ? refusal.data.error : (missingAnswer ?? 'broker_operation_unavailable'));
    }
    return answer;
}

export function bindUiBrokerAccountCustody(account: LazyActionAccountContext, signal?: AbortSignal,
    pin: AppConfig['happierCloudBrokerPin'] = loadAppConfig().happierCloudBrokerPin) {
    if (!pin || account.serverIdentityId !== pin.homeId
        || new URL(account.endpointUrl).origin !== new URL(pin.homeOrigin).origin) return null;
    return createUiBrokerAccountCustody(account, signal, pin);
}

/** Verify the Broker's installation-bound ciphertext before publishing it in the Session's Home grant. */
export async function readUiRentedSessionSignIns(
    account: LazyActionAccountContext, refs: readonly QualifiedConnectedAccountRef[], input: BrokerRentalSessionSignInRequestV1,
    requesterSessionId: string | undefined, signal?: AbortSignal,
): Promise<{ brokerSignIns: BrokerRentalSessionSignInDeliveryV1[]; direct: QualifiedConnectedAccountRef[] }> {
    const bound = bindUiBrokerAccountCustody(account, signal);
    const persistence = bound?.persistence ?? createUiConnectedAccountCredentialPersistence(account, signal);
    const brokerSignIns: BrokerRentalSessionSignInDeliveryV1[] = [];
    const direct: QualifiedConnectedAccountRef[] = [];
    for (const ref of refs) {
        const row = await persistence.readBrokerCredentialSnapshot(ref);
        if (!row) {
            direct.push(ref);
            continue;
        }
        const receiptKey = bound?.pin.rentalReceiptPublicKey;
        if (!bound || !isInstalledBrokerOAuthPin(bound.pin) || !receiptKey || !row.authenticationModeId || !row.credentialRevision) {
            return connectedAccountBrokerFailure('broker_operation_unavailable');
        }
        const { brokerId, homeId, proofLifetimeMs } = bound.pin;
        const entry = await persistence.openBrokerCredential(row);
        const job = await prepareInstalledBrokerPress(await bound.authority(), {
            actionId: SESSION_SPAWN_NEW_ACTION_ID_V1, brokerId, proofLifetimeMs, entries: [entry],
            ...(requesterSessionId ? { sessionId: requesterSessionId } : {}), input,
        });
        if (!job) return connectedAccountBrokerFailure('broker_signer_unavailable');
        const result = BrokerJobSuccessV1Schema.safeParse(await bound.post(HOME_BROKER_JOBS_PATH_V1, job));
        const packet = result.success && await verifyBrokerRentalSessionSignInPacketV1(result.data.result, receiptKey, {
            ...input, brokerId, homeId, accountId: account.accountId, operationId: job.press.request.operationId,
            entryDigest: entry.entryDigest, ref: row.ref, authenticationModeId: row.authenticationModeId,
        });
        if (!packet) return connectedAccountBrokerFailure('broker_operation_unavailable');
        brokerSignIns.push({ account: row.ref, credentialRevision: row.credentialRevision, authenticationModeId: row.authenticationModeId, packet });
    }
    return { brokerSignIns, direct };
}

function createUiBrokerAccountCustody<Pin extends NonNullable<AppConfig['happierCloudBrokerPin']>>(
    account: LazyActionAccountContext, signal: AbortSignal | undefined, pin: Pin,
) {
    const { homeId } = pin;
    const persistence = createUiConnectedAccountCredentialPersistence(account, signal);
    const authority = async () => ({
        homeId, accountId: account.accountId, credentials: account.credentials,
        isCurrent: () => account.accountLifetime.isCurrent(), signal,
        encryptionMode: await persistence.content.resolveAccountMode('fresh-authority'),
    });
    const post = (path: string, value: unknown, binary?: { contentType: string; body: ArrayBuffer }, missingAnswer?: 'outcome_unknown') =>
        withActionAccountRequestSignal(account, signal, async ownedSignal => {
            try {
                return await postUiBrokerRequest(account.request, account.credentials.token, path, value, binary, ownedSignal, missingAnswer);
            } catch (error) {
                if (missingAnswer && !parseActionExecuteFailure(error)
                    && classifyHttpMutationRequestFailure({ error, issued: true, signal: ownedSignal }) === 'outcome_unknown') {
                    return connectedAccountBrokerFailure(missingAnswer);
                }
                throw error;
            }
        });
    return { account, signal, pin, authority, post, persistence };
}

/** An installed pin identifies its Home even when the current request cannot bind to it. */
export function inspectUiDeploymentBrokerCustody(home: Readonly<{
    homeId: string | null | undefined;
    endpointUrl?: string | null;
    configuredHomeUrls?: readonly (string | null | undefined)[];
}>, pin: AppConfig['happierCloudBrokerPin'] = loadAppConfig().happierCloudBrokerPin) {
    const cloud = [home.endpointUrl, ...home.configuredHomeUrls ?? []].some(url => !!url && isHappierCloudHomeOrigin(url));
    if (isInstalledBrokerOAuthPin(pin)) {
        const origin = new URL(pin.homeOrigin).origin;
        const sameOrigin = (url: string | null | undefined) => {
            if (!url) return false;
            try { return new URL(url).origin === origin; } catch { return false; }
        };
        const matchesId = home.homeId === pin.homeId;
        const matchesEndpoint = sameOrigin(home.endpointUrl);
        if (matchesId && matchesEndpoint) return { kind: 'bound', pin, cloud } as const;
        if (matchesId || matchesEndpoint || home.configuredHomeUrls?.some(sameOrigin)) return { kind: 'unbound', cloud, matchesInstalledPin: true } as const;
    }
    return cloud ? { kind: 'unbound', cloud, matchesInstalledPin: false } as const : { kind: 'none' } as const;
}

export function inspectUiDeploymentBrokerProfileCustody(serverId: string,
    captured?: Pick<LazyActionAccountContext, 'serverIdentityId' | 'endpointUrl'>,
    pin: AppConfig['happierCloudBrokerPin'] = loadAppConfig().happierCloudBrokerPin) {
    const profile = getServerProfileById(serverId);
    return inspectUiDeploymentBrokerCustody({
        homeId: captured ? captured.serverIdentityId : profile?.serverIdentityId?.trim(),
        endpointUrl: captured ? captured.endpointUrl : profile?.serverUrl,
        configuredHomeUrls: [profile?.canonicalServerUrl, profile?.serverUrl],
    }, pin);
}

export function bindUiBrokerAccount(account: LazyActionAccountContext, signal?: AbortSignal,
    pin: AppConfig['happierCloudBrokerPin'] = loadAppConfig().happierCloudBrokerPin) {
    const custody = inspectUiDeploymentBrokerProfileCustody(account.serverId, account, pin);
    if (custody.kind !== 'bound') return custody;
    const broker = createUiBrokerAccountCustody(account, signal, custody.pin);
    return { kind: 'bound', cloud: custody.cloud, broker } as const;
}

export const resolveUiDeploymentBrokerCustody = bindUiBrokerAccount;

/** Happier Cloud keeps no sign-in it could read. One the Broker doesn't hold needs an encrypted Account, whichever way it is saved. */
export async function requireEncryptionForHomeHeldSignIn(custody: Readonly<{ kind: 'none' } | { kind: 'bound' | 'unbound'; cloud: boolean }>,
    readAccountMode: () => Promise<'plain' | 'e2ee'>): Promise<void> {
    if (custody.kind === 'none' || !custody.cloud || await readAccountMode() !== 'plain') return;
    // The same sign-in works once the Account is encrypted; the other causes of this code don't change with it.
    connectedAccountBrokerFailure('broker_signer_unavailable', { phase: 'connected_account.admission',
        errorClass: 'Error', errorCode: 'account_encryption_required', httpStatus: null });
}

export function createUiConnectedAccountBroker(account: LazyActionAccountContext, signal?: AbortSignal,
    pin: AppConfig['happierCloudBrokerPin'] = loadAppConfig().happierCloudBrokerPin) {
    const binding = bindUiBrokerAccount(account, signal, pin);
    return binding.kind === 'bound' ? createBoundUiConnectedAccountBroker(binding.broker) : null;
}

export function createBoundUiConnectedAccountBroker(bound: Extract<ReturnType<typeof bindUiBrokerAccount>, { kind: 'bound' }>['broker']) {
    const { account, signal, authority, post, persistence } = bound;
    const { callbackUrl, appCallbackUrl, brokerId, proofLifetimeMs, wrappingKey } = bound.pin;
    const computerPermissions = createUiConnectedAccountComputerPermissions({ account, signal, brokerId, wrappingKey,
        authority, post, persistence, fail: connectedAccountBrokerFailure });
    type Prepare = (replaces?: string) => ReturnType<typeof prepareInstalledBrokerEntry>;
    type Prepared = NonNullable<Awaited<ReturnType<Prepare>>>;
    type PendingSettlement = { prepared: Prepared; retry?: Prepare; permitted?: BrokerConnectedAccountCredentialV1 };
    const pending = new WeakMap<ConnectedAccountAttemptSettlementRequest, PendingSettlement>();
    const publishOnFirstEntry = async (signer: Awaited<ReturnType<typeof authority>>) => {
        if (signer.encryptionMode === 'plain') await publishInstalledPlainBrokerSigner(account, signer);
    };
    const conflict = (code = 'connected_account_settlement_conflict') => ({ status: 'conflict', code }) as const;
    const postEnrollment = async (prepared: Prepared) => {
        try {
            const answer = BrokerEntrySuccessV1Schema.safeParse(await post(HOME_BROKER_ENTRIES_PATH_V1, prepared.enrollment));
            if (answer.success && answer.data.entryDigest === prepared.entryDigest) return answer.data;
            return connectedAccountBrokerFailure('broker_operation_unavailable');
        } catch (error) {
            const refusal = parseActionExecuteFailure(error);
            if (refusal) return refusal;
            throw error;
        }
    };
    async function saveTyped(request: ConnectedAccountAttemptSettlementRequest,
        configuration?: Pick<Begin, 'settings' | 'secrets'>,
        previousRow?: NonNullable<Awaited<ReturnType<typeof persistence.readCredential>>>): Promise<ConnectedAccountAttemptSettlementResult> {
        const ref = { service: request.service, accountId: request.accountId };
        const { expectedCredentialRevision, expectedCredentialConfigurationRevision: expectedConfigurationRevision } = request;
        let attempt = pending.get(request);
        if (!attempt) {
            const row = previousRow ?? (expectedCredentialRevision === null ? null : await persistence.readCredential(ref));
            if ((row?.credentialRevision ?? null) !== expectedCredentialRevision
                || (row?.configurationRevision ?? null) !== expectedConfigurationRevision) return conflict();
            const previous = row?.metadata.secretLocation === 'broker' ? await persistence.openBrokerCredential(row) : null;
            const prepare: Prepare = async replaces => {
                const signer = await authority();
                const prepared = await prepareInstalledBrokerEntry(signer, {
                    brokerId, wrappingKey,
                    entry: { entryId: randomUUID(), entryVersion: 1, ref, destination: null,
                        authenticationModeId: request.authenticationModeId, settings: configuration?.settings ?? {},
                        ...(replaces ? { replaces } : {}) },
                    secret: { credentialValues: { ...request.stagedCredentials }, configurationValues: { ...configuration?.secrets } },
                });
                if (prepared && !replaces) await publishOnFirstEntry(signer);
                return prepared;
            };
            const prepared = await prepare(previous?.entryDigest);
            if (!prepared) return { status: 'unavailable', code: 'broker_signer_unavailable' };
            attempt = { prepared, ...(previous ? { retry: prepare } : {}) };
            pending.set(request, attempt);
        } else {
            const row = await persistence.readBrokerCredentialSnapshot(ref);
            if (row?.revisionSemantics === 'revisioned' && (await persistence.openBrokerCredential(row)).entryDigest === attempt.prepared.entryDigest) {
                await persistence.settlement.recoverHealth(request.intent, { account: ref,
                    credentialRevision: row.credentialRevision, configurationRevision: row.configurationRevision });
                return { status: 'connected', account: ref };
            }
        }
        let { prepared } = attempt;
        let answer = await postEnrollment(prepared);
        if (!answer.ok && answer.errorCode === 'broker_credential_withdrawn' && attempt.retry) {
            const successor = BrokerEntryReplacementDetailsV1Schema.safeParse(answer.details);
            const replaces = prepared.signedEntry.entry.replaces;
            if (successor.success && successor.data.entryDigest !== replaces) {
                const current = await persistence.readBrokerCredential(ref);
                if (current?.entryDigest !== replaces) return conflict();
                const retried = await attempt.retry(successor.data.entryDigest);
                if (!retried) return { status: 'unavailable', code: 'broker_signer_unavailable' };
                prepared = retried;
                attempt = { prepared };
                pending.set(request, attempt);
                answer = await postEnrollment(prepared);
            }
        }
        // The Broker holds the former entry under a key that this device doesn't have. The account gets one of its own.
        if (!answer.ok && answer.errorCode === 'broker_signer_unavailable' && attempt.retry) {
            const fresh = await attempt.retry();
            if (fresh) {
                prepared = fresh;
                attempt = { prepared };
                pending.set(request, attempt);
                answer = await postEnrollment(prepared);
            }
        }
        if (!answer.ok) return { status: 'unavailable', code: answer.errorCode };
        const metadata = readConnectedAccountSettlementMetadata(request);
        const kept = { v: 1 as const, entryDigest: prepared.entryDigest, signedEntry: prepared.signedEntry };
        attempt.permitted ??= metadata.kind === 'oauth' ? await computerPermissions.forAllComputers(ref, kept, authority) : kept;
        let committed;
        try {
            committed = await persistence.writeBrokerCredential({ ref, expectedCredentialRevision, expectedConfigurationRevision,
                stagedAccountConfigurationContent: request.stagedAccountConfigurationContent, kept: attempt.permitted, metadata });
        } catch (error) {
            if (error instanceof ConnectedServiceApiError && error.status === 409) return conflict(error.code);
            throw error;
        }
        await persistence.settlement.recoverHealth(request.intent, { ...committed, account: ref });
        return { status: 'connected', account: ref };
    }
    const material = (path: string, value?: TeamCredentialDirectMaterialUpsertRequestV1) =>
        withActionAccountRequestSignal(account, signal, async ownedSignal => {
            const response = await account.request(path, {
                method: value ? 'PUT' : 'GET', signal: ownedSignal,
                headers: { Authorization: `Bearer ${account.credentials.token}`, 'Content-Type': 'application/json' },
                ...(value ? { body: JSON.stringify(value) } : {}),
            }, { includeAuth: false, retry: 'none' });
            const answer: unknown = await response.json().catch(() => null);
            if (!response.ok) {
                const failure = TeamCredentialResourceErrorV1Schema.safeParse(answer);
                return connectedAccountBrokerFailure(failure.success ? failure.data.error : 'broker_unavailable');
            }
            return answer;
        });
    type Share = Readonly<{
        source: Extract<TeamCredentialSourceBindingV1, { kind: 'connected_account' | 'saved_secret' }>;
        teamId: string;
        resourceId: string;
        shareAgainForAccountId?: string;
        selectedAccountIds?: readonly string[];
        giveValue?: Readonly<{ resourceRevision: number }>;
    }>;
    async function readShareConsent(): Promise<TeamCredentialSharesV1 | 'plain' | 'share_requires_account_key' | 'share_record_unavailable'> {
        try {
            const host = await openTeamCredentialShareRecord(account, signal);
            if (host.mode === 'e2ee') return await host.store.read();
            return host.mode === 'plain' ? 'plain'
                : host.mode === 'needs_key' ? 'share_requires_account_key' : 'share_record_unavailable';
        } catch {
            return 'share_record_unavailable';
        }
    }

    type PressEntry = Parameters<typeof prepareInstalledBrokerPress>[1]['entries'][number];
    async function press(entry: PressEntry,
        input: Pick<Parameters<typeof prepareInstalledBrokerPress>[1], 'actionId' | 'input' | 'sessionId'>
            & Readonly<{ sealResult: true; operationId: string } | { sealResult?: undefined; operationId?: string }>) {
        const { sealResult, ...request } = input;
        const installed = await authority();
        const press = { ...request, entries: [entry], brokerId, proofLifetimeMs };
        const sealed = input.sealResult
            ? await prepareInstalledSealedResultBrokerPress(installed, { ...press, operationId: input.operationId, wrappingKey }) : undefined;
        try {
            const job = sealResult ? sealed?.job : await prepareInstalledBrokerPress(installed, press);
            if (!job) return connectedAccountBrokerFailure('broker_signer_unavailable');
            const missingAnswer = sealed ? 'outcome_unknown' : undefined;
            const answer = brokerJobAnswer.safeParse(await post(HOME_BROKER_JOBS_PATH_V1, job, undefined, missingAnswer));
            if (!answer.success) return connectedAccountBrokerFailure(missingAnswer ?? 'broker_operation_unavailable');
            if (!sealed) return answer.data.result;
            const opened = sealed.openResult(answer.data.result);
            return opened ? opened.result : connectedAccountBrokerFailure('outcome_unknown');
        } finally {
            sealed?.close();
        }
    }

    type ValueRecipient = Omit<TeamCredentialBrokerShareValueInputV1['recipients'][number], 'permissionRef' | 'valueOnly'>
        & { permissionRef?: BrokerPermissionRefV1; valueOnly?: true };
    async function shareValue(input: Omit<Share, 'source' | 'giveValue'> & Readonly<{
        source: Extract<Share['source'], { kind: 'connected_account' }>; giveValue: NonNullable<Share['giveValue']>;
    }>, version: string | null,
        permissions: ReadonlyMap<string, BrokerPermissionRefV1>, selectedAccounts: ReadonlySet<string> | null, waiting: Set<string>,
        getSigning: () => Promise<{ signer: Awaited<ReturnType<typeof authority>>; selected: PressEntry }>) {
        const path = teamCredentialDirectMaterialPathV1(input);
        const accountRef = input.source.target.account;
        const sourceMember = { kind: 'connected_account' as const, service: accountRef.service, connectedAccountId: accountRef.accountId };
        const sourceMemberKey = computeTeamCredentialSourceMemberKeyV1(sourceMember);
        let cursor: string | null = null;
        do {
            const query = new URLSearchParams({ view: 'preparation', sourceMemberKey });
            if (cursor) query.set('cursor', cursor);
            const page = createAnswerReadSchema(TeamCredentialDirectMaterialPreparationResponseV1Schema).parse(await material(`${path}?${query}`));
            if (page.resourceRevision !== input.giveValue.resourceRevision) return connectedAccountBrokerFailure('resource_changed');
            const sourceVersion = page.brokerSourceVersion;
            if (!sourceVersion || sourceVersion !== version) {
                return connectedAccountBrokerFailure('source_replaced_or_missing');
            }
            const byAccount = new Map(page.recipients.map(recipient => [recipient.recipientAccountId, recipient]));
            const recipients = page.recipients.flatMap((recipient): ValueRecipient[] => {
                if (selectedAccounts && !selectedAccounts.has(recipient.recipientAccountId)) return [];
                if (recipient.storedTupleCurrent) {
                    waiting.delete(recipient.recipientAccountId);
                    return [];
                }
                const permissionRef = permissions.get(recipient.recipientAccountId);
                if ((!permissionRef && !recipient.brokerValueOnly) || !recipient.signedXWingRecipient || !recipient.recipientEd25519Pk) return [];
                return [{ accountId: recipient.recipientAccountId,
                    ...(permissionRef ? { permissionRef } : { valueOnly: true as const }),
                    signedXWingRecipient: recipient.signedXWingRecipient, recipientEd25519Pk: recipient.recipientEd25519Pk }];
            });
            if (recipients.length) {
                const { selected } = await getSigning();
                const answer = await press(selected, {
                    actionId: TEAM_CREDENTIAL_BROKER_SHARE_VALUE_ACTION_ID_V1,
                    input: {
                        teamId: input.teamId, resourceId: input.resourceId, resourceRevision: page.resourceRevision,
                        sourceMember, sourceVersion, recipients,
                    },
                    operationId: randomUUID(), sealResult: true,
                });
                const reply = TeamCredentialBrokerShareValueResultV1Schema.safeParse(answer);
                if (!reply.success) return connectedAccountBrokerFailure('outcome_unknown');
                const values = new Map(reply.data.recipients.map(recipient => [recipient.accountId, recipient.stored]));
                if (reply.data.recipients.length !== recipients.length || values.size !== recipients.length) {
                    return connectedAccountBrokerFailure('outcome_unknown');
                }
                const items = recipients.map(({ accountId }) => {
                    const stored = values.get(accountId);
                    const recipient = byAccount.get(accountId);
                    if (!stored || !recipient) return connectedAccountBrokerFailure('outcome_unknown');
                    return {
                        recipientAccountId: accountId, sourceMemberKey, sourceVersion,
                        expectedPublishedSourceVersion: page.publishedSourceVersion,
                        recipientMode: recipient.recipientMode, recipientContentPublicKeyFingerprint: recipient.recipientContentPublicKeyFingerprint,
                        stored, expectedResourceRevision: page.resourceRevision, expectedStoredSourceVersion: recipient.expectedStoredSourceVersion,
                    };
                });
                const result = TeamCredentialDirectMaterialUpsertResponseV1Schema.parse(await material(path, { items }));
                const refusal = result.results.find(item => item.status === 'unavailable');
                if (refusal) return connectedAccountBrokerFailure(refusal.reason);
                for (const recipient of recipients) waiting.delete(recipient.accountId);
            }
            cursor = page.nextCursor;
        } while (cursor !== null);
    }

    async function share(input: Share, consent: Awaited<ReturnType<typeof readShareConsent>>, background: boolean,
        credential?: Awaited<ReturnType<typeof persistence.readCredential>>) {
        if (!background && consent !== 'plain' && typeof consent === 'string') return connectedAccountBrokerFailure(consent);
        const admission = typeof consent !== 'string' && admitTeamCredentialShareV1(consent, {
            teamId: input.teamId, resourceId: input.resourceId, source: input.source, route: input.giveValue ? 'direct' : 'brokered',
        });
        const allowed = admission && admission.ok ? admission.share : null;
        const mayEnrollStandingPermissions = consent === 'plain' || allowed?.routes.includes('brokered');
        const chosen = input.shareAgainForAccountId ? [input.shareAgainForAccountId] : input.selectedAccountIds ?? [];
        const maySign = background ? allowed?.alsoLaterMembers
            : allowed || consent === 'plain';
        if (background && !maySign) return;
        const includeAll = !input.shareAgainForAccountId && (input.giveValue
            ? chosen.length === 0 : allowed?.alsoLaterMembers === true || (consent === 'plain' && chosen.length === 0));
        const valuePermissions = new Map<string, BrokerPermissionRefV1>();
        const waiting = new Set(chosen.filter(accountId => accountId !== account.accountId));
        const path = teamCredentialDirectMaterialPathV1(input);
        let matchedExplicitRecipient = false;
        const source = input.source;
        let signing: Promise<Awaited<ReturnType<typeof prepareSigning>>> | undefined;
        const prepareSigning = async () => {
            if (source.kind === 'saved_secret') {
                const saved = await readOwnedDeploymentSavedSecretBrokerShare(account, source, signal);
                if (!saved || saved.entry.entryDigest !== pageSourceVersion) return connectedAccountBrokerFailure('source_replaced_or_missing');
                const name = await createPrivateLabelClientForActionAccountContext(account).seal({
                    owner: { kind: 'team', teamId: input.teamId },
                    binding: teamCredentialDisplayNameBinding(input.resourceId),
                    value: saved.name, ...(signal ? { signal } : {}),
                });
                if (!name) return connectedAccountBrokerFailure('encryption_unavailable');
                return { signer: await authority(), selected: saved.entry, name };
            }
            const row = credential ?? await persistence.readCredential(source.target.account);
            if (row?.metadata.secretLocation !== 'broker' || row.credentialRevision !== pageSourceVersion) {
                return connectedAccountBrokerFailure('source_replaced_or_missing');
            }
            return { signer: await authority(), selected: await persistence.openBrokerCredential(row), name: null };
        };
        let pageSourceVersion: string | null = null;
        let cursor: string | null = null;
        do {
            const query = new URLSearchParams({ view: 'broker-permission-preparation' });
            if (input.giveValue) query.set('giveValue', 'true');
            if (cursor) query.set('cursor', cursor);
            const page = TeamCredentialBrokerPermissionPreparationV1Schema.parse(await material(`${path}?${query}`));
            if (!maySign) return connectedAccountBrokerFailure('share_again_required');
            if (pageSourceVersion !== null && page.sourceVersion !== pageSourceVersion) {
                return connectedAccountBrokerFailure('source_replaced_or_missing');
            }
            pageSourceVersion = page.sourceVersion;
            if (input.giveValue && page.resourceRevision !== input.giveValue.resourceRevision) {
                return connectedAccountBrokerFailure('resource_changed');
            }
            const items: TeamCredentialDirectMaterialUpsertRequestV1['items'] = [];
            const recipients = page.recipients.flatMap(recipient => {
                if (!mayEnrollStandingPermissions) return [];
                const previous = recipient.previous?.permission;
                const explicitShare = !background && input.shareAgainForAccountId === recipient.accountId;
                const sameKey = previous?.subject.kind === 'person'
                    && previous.subject.signingPublicKey === recipient.signingPublicKey;
                if (!includeAll && !chosen.includes(recipient.accountId)) return [];
                if (input.giveValue && previous && sameKey && !recipient.previous?.ending && recipient.storedSourceVersion === page.sourceVersion) {
                    if (recipient.mayReceiveDirect) {
                        valuePermissions.set(recipient.accountId, { permissionId: previous.permissionId,
                            permissionDigest: computeBrokerPermissionDigestV1(previous) });
                    } else waiting.delete(recipient.accountId);
                    matchedExplicitRecipient ||= explicitShare;
                    return [];
                }
                if (!explicitShare && !input.giveValue && previous !== undefined && recipient.storedSourceVersion === page.sourceVersion) return [];
                matchedExplicitRecipient ||= explicitShare;
                return [{
                    recipient, explicitShare,
                    terms: {
                        subject: { kind: 'person' as const, teamId: input.teamId, resourceId: input.resourceId,
                            accountId: recipient.accountId, signingPublicKey: recipient.signingPublicKey },
                        ...((explicitShare || input.giveValue) && previous && !sameKey ? { replaces: {
                            permissionId: previous.permissionId, permissionDigest: computeBrokerPermissionDigestV1(previous),
                        } } : {}),
                    },
                }];
            });
            if (recipients.length) {
                const { signer, selected, name } = await (signing ??= prepareSigning());
                const enroll = async (terms: readonly (typeof recipients)[number]['terms'][]) => {
                    const signed = await prepareInstalledBrokerPersonPermissions(signer, { brokerId, wrappingKey, entries: [selected] },
                        terms.map(term => ({
                            ...term, subject: { ...term.subject, ...(source.kind === 'saved_secret' && name ? {
                                savedSecret: { resourceId: source.resourceId, resourceRevision: source.resourceRevision,
                                    name: projectPrivateLabelForRecipientV1({ stored: name, recipientAccountId: term.subject.accountId }) },
                            } : {}) },
                        })));
                    if (!signed) return connectedAccountBrokerFailure('broker_signer_unavailable');
                    const reply = BrokerPersonPermissionBatchResultV1Schema.parse(await post(HOME_BROKER_PERMISSIONS_PATH_V1, {
                        permissions: signed.map(permission => permission.enrollment),
                    }));
                    if (reply.results.length !== signed.length) return connectedAccountBrokerFailure('broker_unavailable');
                    return signed.map((permission, index) => ({ signed: permission, reply: reply.results[index]! }));
                };
                const enrolled = await enroll(recipients.map(({ terms }) => terms));
                for (const [index, first] of enrolled.entries()) {
                    const { recipient, explicitShare, terms } = recipients[index]!;
                    let { signed, reply } = first;
                    if (reply.status === 403) {
                        const failure = reply.body;
                        const details = BrokerPermissionKeyChangeDetailsV1Schema.safeParse(failure.details);
                        if (failure.errorCode !== 'broker_signer_unavailable' || !details.success) throw createActionExecuteFailureError(failure);
                        if (!explicitShare && !input.giveValue) continue;
                        const latest = details.data.previousPermission;
                        if (latest.permissionId === terms.replaces?.permissionId
                            && latest.permissionDigest === terms.replaces.permissionDigest) throw createActionExecuteFailureError(failure);
                        const [retried] = await enroll([{ ...terms, replaces: latest }]);
                        if (!retried) return connectedAccountBrokerFailure('broker_unavailable');
                        ({ signed, reply } = retried);
                    }
                    if (reply.status === 403) throw createActionExecuteFailureError(reply.body);
                    const granted = reply.body;
                    if (granted.permissionId !== signed.ref.permissionId || granted.permissionDigest !== signed.ref.permissionDigest) {
                        return connectedAccountBrokerFailure('broker_unavailable');
                    }
                    if (input.giveValue) {
                        if (recipient.mayReceiveDirect) valuePermissions.set(recipient.accountId, signed.ref);
                        else waiting.delete(recipient.accountId);
                    }
                    const { permission, signature } = signed.enrollment;
                    items.push({
                        recipientAccountId: recipient.accountId, sourceMemberKey: page.sourceMemberKey, sourceVersion: page.sourceVersion,
                        recipientMode: recipient.recipientMode, recipientContentPublicKeyFingerprint: recipient.fingerprint,
                        stored: { t: 'broker_permission', permission, signature }, expectedResourceRevision: page.resourceRevision,
                        expectedStoredSourceVersion: recipient.storedSourceVersion, expectedPublishedSourceVersion: null,
                    });
                }
            }
            if (items.length) {
                const result = TeamCredentialDirectMaterialUpsertResponseV1Schema.parse(await material(path, { items }));
                const refusal = result.results.find(item => item.status === 'unavailable');
                if (refusal) return connectedAccountBrokerFailure(refusal.reason);
            }
            cursor = matchedExplicitRecipient ? null : page.nextCursor;
        } while (cursor !== null);
        if (!input.giveValue) {
            if (input.shareAgainForAccountId && !matchedExplicitRecipient) {
                return connectedAccountBrokerFailure('broker_signer_unavailable');
            }
            return;
        }
        if (source.kind !== 'connected_account') return connectedAccountBrokerFailure('broker_operation_unavailable');
        if (includeAll || waiting.size) {
            await shareValue({ ...input, source, giveValue: input.giveValue }, pageSourceVersion, valuePermissions,
                includeAll ? null : new Set(chosen), waiting, () => signing ??= prepareSigning());
        }
        if (waiting.size) return connectedAccountBrokerFailure('recipient_binding_changed');
    }
    async function readTeamPermission(target: Parameters<typeof teamCredentialDirectMaterialPathV1>[0], publishOnInitialUse?: true) {
        const path = teamCredentialDirectMaterialPathV1(target);
        const read = await material(`${path}?view=broker-permission`).catch(async error => {
            const code = parseActionExecuteFailure(error)?.errorCode;
            if (code === 'resource_not_found') return null;
            if (code !== 'broker_signer_unavailable' || !publishOnInitialUse) throw error;
            const signer = await authority();
            if (signer.encryptionMode !== 'plain') throw error;
            const nomination = await publishInstalledPlainBrokerSigner(account, signer, null, signal);
            if (nomination === 'plain_broker_signer_changed') return plainBrokerSignerOnAnotherDevice(signer);
            if (nomination !== 'published') return connectedAccountBrokerFailure(nomination);
            throw error;
        });
        if (read === null) return null;
        const answer = TeamCredentialBrokerPermissionReadV1Schema.safeParse(read);
        if (!answer.success) return connectedAccountBrokerFailure('broker_operation_unavailable');
        const { stored, ownerSigningPublicKey } = answer.data;
        const { permission } = stored;
        const { subject } = permission;
        if (stored.ending || subject.kind !== 'person' || subject.accountId !== account.accountId
            || subject.teamId !== target.teamId || subject.resourceId !== target.resourceId
            || permission.homeId !== bound.pin.homeId || permission.brokerId !== brokerId) return null;
        return { material: answer.data, permission, subject, ownerSigningPublicKey };
    }

    return {
        apiKeyPermissions: computerPermissions.apiKeyPermissions,
        computerPermissions,
        async prepareCloudSessionCredentialTransfer(ref: QualifiedConnectedAccountRef, expectedCredentialRevision?: string | null):
            Promise<CloudSessionBrokerCredentialTransferV1 | undefined> {
            const row = await persistence.readCredential(ref);
            if (!row || row.metadata.kind !== 'oauth' || row.metadata.secretLocation === 'broker') return;
            if (row.authenticationModeId === null
                || !readHostedBrokerCredentialRefreshModes(ref.service.pluginId, ref.service.localId)
                    .includes(row.authenticationModeId)) {
                return connectedAccountBrokerFailure('broker_operation_unavailable');
            }
            if (row.revisionSemantics !== 'revisioned' || row.authenticationModeId === null
                || (expectedCredentialRevision != null && row.credentialRevision !== expectedCredentialRevision)) {
                return connectedAccountBrokerFailure('connect_credential_mutation_superseded');
            }
            const material = await readQualifiedConnectedAccountCredentialMaterial({
                account: ref, getAccountEncryptionMode: () => persistence.content.resolveAccountMode(),
                readCredential: async () => row,
                openCredentialContent: (mode, content) => persistence.content.open('credential', mode, content),
                signal,
            });
            if (!material) return connectedAccountBrokerFailure('cloud_credential_missing');
            const configuration = await readQualifiedConnectedAccountConfigurationMaterial({
                material, readConfiguration: persistence.readConfiguration,
                openConfigurationContent: (mode, content) => persistence.content.open('configuration', mode, content),
            });
            // An account's native settings carry inline configuration. An external
            // reference needs its own selected-key admission before it may leave.
            if (configuration && Object.keys(configuration.secretRefs).length) {
                return connectedAccountBrokerFailure('broker_operation_unavailable');
            }
            const signer = await authority();
            const prepared = await prepareInstalledBrokerEntry(signer, {
                brokerId, wrappingKey, entry: { entryId: randomUUID(), entryVersion: 1, ref, destination: null,
                    authenticationModeId: row.authenticationModeId, settings: { ...configuration?.values } },
                secret: { credentialValues: { ...material.credential.values }, configurationValues: { ...configuration?.secretValues } },
            });
            if (!prepared) return connectedAccountBrokerFailure('broker_signer_unavailable');
            await publishOnFirstEntry(signer);
            const enrolled = await postEnrollment(prepared);
            if (!enrolled.ok) throw createActionExecuteFailureError(enrolled);
            const kept = await computerPermissions.forAllComputers(ref,
                { v: 1, signedEntry: prepared.signedEntry, entryDigest: prepared.entryDigest }, () => signer);
            return {
                ...await persistence.prepareBrokerCredential({ ref, metadata: row.metadata, kept }),
                expectedCredentialRevision: row.credentialRevision, expectedConfigurationRevision: row.configurationRevision,
            };
        },
        saveTyped,
        async settleReconnect(request: ConnectedAccountAttemptSettlementRequest,
            readConfiguration: () => Promise<Pick<Begin, 'settings' | 'secrets'> | undefined>) {
            if (request.intent !== 'reconnect') return null;
            const row = await persistence.readBrokerCredentialSnapshot({ service: request.service, accountId: request.accountId });
            return row ? saveTyped(request, await readConfiguration(), row) : null;
        },
        reconcileReconnect(request: ConnectedAccountAttemptSettlementRequest) {
            return pending.has(request) ? saveTyped(request) : null;
        },
        reconcileTyped(request: ConnectedAccountAttemptSettlementRequest): Promise<ConnectedAccountAttemptSettlementResult> {
            return pending.has(request) ? saveTyped(request)
                : Promise.resolve({ status: 'unavailable', code: 'connected_account_authentication_reconciliation_unavailable' });
        },
        async readPermission(target: Parameters<typeof teamCredentialDirectMaterialPathV1>[0],
            options: Readonly<{ publishOnInitialUse?: true }> = {}) {
            const read = await readTeamPermission(target, options.publishOnInitialUse).catch(error => {
                if (!options.publishOnInitialUse && parseActionExecuteFailure(error)?.errorCode === 'broker_signer_unavailable') return null;
                throw error;
            });
            if (!read || 'kind' in read.material) return null;
            const { permission, ownerSigningPublicKey, material: { account: ref, stored } } = read;
            return {
                account: ref,
                async press(input: Pick<Parameters<typeof prepareInstalledBrokerPersonPress>[1],
                    'actionId' | 'input' | 'operationId' | 'sessionId'>) {
                    const job = await prepareInstalledBrokerPersonPress(await authority(), {
                        ...input, enrollment: { permission, signature: stored.signature }, ownerSigningPublicKey, wrappingKey,
                        expiresAt: Date.now() + proofLifetimeMs,
                    });
                    if (!job) return connectedAccountBrokerFailure('broker_signer_unavailable');
                    try {
                        const answer = brokerJobAnswer.safeParse(await post(HOME_BROKER_JOBS_PATH_V1, job.job));
                        if (!answer.success) return connectedAccountBrokerFailure('broker_operation_unavailable');
                        const opened = job.openResult(answer.data.result);
                        if (!opened) return connectedAccountBrokerFailure('outcome_unknown');
                        return opened.result;
                    } finally {
                        job.close();
                    }
                },
            };
        },
        async readSavedDeploymentPermission(teamId: string, pin: DeploymentHostedCredentialPinV1) {
            if (!pin.teamCredentialResourceId) return null;
            const read = await readTeamPermission({ teamId, resourceId: pin.teamCredentialResourceId }, true);
            if (!read || !('kind' in read.material)) return null;
            const { permission, subject, ownerSigningPublicKey, material: { stored } } = read;
            const saved = subject.savedSecret;
            if (!saved || saved.resourceId !== pin.resourceId || saved.resourceRevision !== pin.resourceRevision
                || permission.entries.length !== 1 || !await verifyBrokerOwnerSignatureV1(ownerSigningPublicKey,
                    stored.signature, createBrokerPermissionSigningInputV1(permission))) {
                return connectedAccountBrokerFailure('broker_operation_unavailable');
            }
            return {
                ownerAccountId: permission.ownerAccountId, entryDigest: permission.entries[0]!.entryDigest,
                permission: { permissionId: permission.permissionId, permissionDigest: computeBrokerPermissionDigestV1(permission) },
                async preparePress(input: Pick<Parameters<typeof prepareInstalledBrokerPersonPress>[1], 'input' | 'operationId' | 'sessionId'>
                    & { actionId: DeploymentHostedEffectActionIdV1 | typeof DEPLOYMENT_LOGS_READ_ACTION_ID_V1 }) {
                    const press = await prepareInstalledBrokerPersonPress(await authority(), {
                        ...input,
                        enrollment: { permission, signature: stored.signature }, ownerSigningPublicKey, wrappingKey,
                        expiresAt: Date.now() + proofLifetimeMs,
                    });
                    return press ?? connectedAccountBrokerFailure('broker_signer_unavailable');
                },
            };
        },
        readCredential: persistence.readCredential,
        async reconcilePermissions(membershipTeamId?: string) {
            const route = homeDomainActionTransportV1('teams.credentials.list');
            const consent = await readShareConsent();
            if (membershipTeamId) {
                if (typeof consent === 'string' || !consent.shares.some(share =>
                    share.alsoLaterMembers && share.routes.includes('brokered')
                    && share.statement.teamIds.includes(membershipTeamId))) return;
                if (!await withInstalledAccountRecoverySigningSeed(await authority(), async () => true)) return;
            }
            let firstFailure: { error: unknown } | undefined;
            let signing: ReturnType<typeof authority> | undefined;
            let cursor: string | null = null;
            do {
                const page = TeamCredentialResourcePageV1Schema.parse(await post(route.path, {
                    scope: 'custodian', projection: 'broker-permissions',
                    ...(membershipTeamId ? { membershipTeamId } : {}),
                    ...(cursor ? { cursor } : {}),
                }));
                for (const { id, teamId, source } of page.brokerPermissionSources ?? []) {
                    try {
                        await share({ source, teamId, resourceId: id }, consent, true);
                    } catch (error) {
                        const code = parseActionExecuteFailure(error)?.errorCode;
                        if (code !== 'source_replaced_or_missing' && code !== 'resource_not_found'
                            && code !== 'source_owner_required' && code !== 'broker_signer_unavailable') firstFailure ??= { error };
                        // This share stays pending until its owner can act.
                    }
                }
                for (const target of page.teamComputePermissionSources ?? []) {
                    try {
                        const signer = await (signing ??= authority());
                        if (signer.encryptionMode === 'e2ee') await offerTeamComputeStartPermissions(bound, signer, target);
                    } catch (error) {
                        const code = parseActionExecuteFailure(error)?.errorCode;
                        if (code !== 'source_owner_required' && code !== 'broker_signer_unavailable'
                            && code !== 'resource_not_found') firstFailure ??= { error };
                    }
                }
                cursor = page.nextCursor;
            } while (cursor !== null);
            if (firstFailure) throw firstFailure.error;
        },
        async share(input: Share, onlyIfHosted?: true) {
            const connected = input.source.kind === 'connected_account';
            const credential = onlyIfHosted && connected ? await persistence.readCredential(input.source.target.account) : undefined;
            if (onlyIfHosted && connected && credential?.metadata.secretLocation !== 'broker') return;
            await share(input, await readShareConsent(), false, credential);
        },
        async begin(input: Begin) {
            const row = input.expectedCredentialRevision === null ? null : await persistence.readCredential(input.ref);
            const previous = row?.metadata.secretLocation === 'broker' && row.credentialRevision === input.expectedCredentialRevision
                ? await persistence.openBrokerCredential(row).catch(error => {
                    if (error instanceof QualifiedConnectedAccountCredentialSecretUnavailableError) return null;
                    throw error;
                }) : null;
            const signer = await authority();
            const attempt = await prepareInstalledBrokerOAuthEntry(signer, {
                brokerId, callbackUrl, appCallbackUrl, wrappingKey, authorizeOrigin: input.authorizeOrigin,
                entry: { entryId: randomUUID(), entryVersion: 1, ref: input.ref, authenticationModeId: input.modeId,
                    destination: null, settings: input.settings, ...(previous ? { replaces: previous.entryDigest } : {}) },
                configurationValues: input.secrets,
            });
            if (!attempt) return connectedAccountBrokerFailure('broker_signer_unavailable');
            try {
                if (!previous) await publishOnFirstEntry(signer);
                const authorizationUrl = attempt.openUrl(await post(HOME_BROKER_ENTRIES_PATH_V1, attempt.enrollment));
                if (!authorizationUrl) return connectedAccountBrokerFailure('broker_operation_unavailable');
                const { entryDigest, signedEntry } = attempt;
                let kept: BrokerConnectedAccountCredentialV1 | undefined;
                let allowed: BrokerConnectedAccountCredentialV1 | undefined;
                // Keep the opened identity only while settling the existing credential CAS.
                return {
                    authorizationUrl, callbackUrl: appCallbackUrl, entryDigest,
                    async complete(returnUrl: string) {
                        if (!kept) {
                            const activation = attempt.prepareActivation(returnUrl);
                            if (!activation) return connectedAccountBrokerFailure('connected_account_oauth_completion_invalid');
                            const completion = attempt.readCompletion(await post(HOME_BROKER_ENTRIES_PATH_V1, activation));
                            if (!completion) return connectedAccountBrokerFailure('broker_operation_unavailable');
                            kept = { v: 1, entryDigest, signedEntry, completion };
                        }
                        allowed ??= await computerPermissions.forAllComputers(input.ref, kept, () => signer);
                        await persistence.writeBrokerCredential({ ...input, kept: allowed });
                        kept = undefined;
                        allowed = undefined;
                        return input.ref;
                    },
                    close() { kept = undefined; allowed = undefined; attempt.close(); },
                };
            } catch (error) {
                attempt.close();
                throw error;
            }
        },
        press,
        async withdraw(row: QualifiedConnectedAccountCredentialSnapshotV4) {
            const entry = await persistence.openBrokerCredential(row);
            const signer = await authority();
            const input = { entry, brokerId, proofLifetimeMs, wrappingKey };
            const withdrawal = await prepareInstalledBrokerWithdrawal(signer, input);
            if (!withdrawal) return false;
            const submit = async (request: SignedBrokerWithdrawalV1) => {
                const answer = await post(HOME_BROKER_WITHDRAW_ENTRY_PATH_V1, request);
                const receipt = await readInstalledBrokerWithdrawalReceipt(signer, request, answer);
                if (!receipt) return connectedAccountBrokerFailure('broker_operation_unavailable');
                if (receipt.removalUnconfirmed?.length && account.accountLifetime.isCurrent()) {
                    publishPresentationNotice({
                        key: `provider-registration-withdrawal:${receipt.entryDigest}`,
                        severity: 'warning',
                        code: HOSTED_REPOSITORY_WEBHOOK_REMOVAL_UNCONFIRMED,
                        message: [t('workflows.triggers.section.savedKeyErased'), describeWebhookMayRemain(receipt.removalUnconfirmed)].join(' '),
                    });
                }
                return true;
            };
            try {
                return await submit(withdrawal);
            } catch (error) {
                const refusal = parseActionExecuteFailure(error);
                // The Broker holds the entry under a key that this device doesn't have.
                if (refusal?.errorCode === 'broker_signer_unavailable') return false;
                if (refusal?.errorCode !== 'broker_credential_withdrawn') throw error;
                const replacement = BrokerWithdrawalReplacementDetailsV1Schema.safeParse(refusal.details);
                if (!replacement.success) throw error;
                const current = await persistence.readBrokerCredential(row.ref);
                if (current?.entryDigest !== entry.entryDigest) return connectedAccountBrokerFailure('connect_credential_mutation_superseded');
                const retry = await prepareInstalledBrokerWithdrawal(signer, {
                    ...input, retry: { previous: withdrawal, sealedAnswer: replacement.data.sealedAnswer },
                });
                if (!retry) throw error;
                return submit(retry);
            }
        },
    };
}

/** Confirms this device as the Account's nominee for future shares. */
export async function useThisDeviceForPlainBrokerSigning(scope: ServerAccountScope, signal?: AbortSignal): Promise<void> {
    const account = await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
    try {
        const bound = bindUiBrokerAccountCustody(account, signal);
        if (!bound || account.credentialAuthorityKind !== 'account') return connectedAccountBrokerFailure('broker_signer_unavailable');
        const nomination = await publishInstalledPlainBrokerSigner(account, await bound.authority(), { kind: 'read_current_on_confirmation' }, signal);
        if (nomination !== 'published') return connectedAccountBrokerFailure(nomination);
    } finally {
        account.dispose();
    }
}

/** Enroll only the installation proved by this App's completed Full pairing. */
export async function enrollUiPairedComputerBrokerPermissions(payload: MachineInstallationBindingPayloadV1, signal?: AbortSignal): Promise<void> {
    const pin = loadAppConfig().happierCloudBrokerPin;
    if (!isInstalledBrokerOAuthPin(pin) || pin.homeId !== payload.homeId) return;
    const account = await captureLazyActionAccountContext(payload.homeId, signal, undefined,
        { serverId: payload.homeId, accountId: payload.accountId });
    try {
        if (account.credentialAuthorityKind !== 'account') return;
        await createUiConnectedAccountBroker(account, signal, pin)?.computerPermissions.paired(payload);
    } finally {
        account.dispose();
    }
}


/** Runs in the installed Account App after its initial sync becomes ready. */
export async function reconcileUiTeamBrokerPermissions(
    scope: ServerAccountScope, signal: AbortSignal, membershipTeamId?: string,
): Promise<void> {
    const pin = loadAppConfig().happierCloudBrokerPin;
    if (!pin || signal.aborted) return;
    const account = await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
    try {
        if (account.credentialAuthorityKind !== 'account') return;
        await createUiConnectedAccountBroker(account, signal, pin)?.reconcilePermissions(membershipTeamId);
    } finally {
        account.dispose();
    }
}
