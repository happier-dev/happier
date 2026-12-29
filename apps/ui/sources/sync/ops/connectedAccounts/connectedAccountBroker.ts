import { isHappierCloudHomeOrigin } from '@happier-dev/cli-common/happierCloud';
import { createActionExecuteFailureError, parseActionExecuteFailure, type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
    BrokerEntrySuccessV1Schema, BrokerJobSuccessV1Schema, HOME_BROKER_ENTRIES_PATH_V1,
    HOME_BROKER_JOBS_PATH_V1, HOME_BROKER_WITHDRAW_ENTRY_PATH_V1, type BrokerConnectedAccountCredentialV1,
} from '@happier-dev/protocol/broker/brokerJobV1';
import { QualifiedConnectedAccountCredentialSecretUnavailableError } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import type { QualifiedConnectedAccountCredentialSnapshotV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { randomUUID } from '@/platform/randomUUID';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { loadAppConfig, type AppConfig } from '@/sync/runtime/appConfig';
import { type LazyActionAccountContext, withActionAccountRequestSignal } from '@/sync/ops/actions/actionAccountContext';
import {
    prepareInstalledBrokerOAuthEntry, prepareInstalledBrokerPress, prepareInstalledBrokerWithdrawal,
} from '@/sync/ops/actions/actionAccountAutomationArming';
import { createUiConnectedAccountCredentialPersistence } from './connectedAccountCredentialPersistence';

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

export function connectedAccountBrokerFailure(code: string, failureCause?: ActionFailureCauseV1): never {
    throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code, ...(failureCause ? { failureCause } : {}) });
}

export function bindUiBrokerAccountCustody(account: LazyActionAccountContext, signal?: AbortSignal,
    pin: AppConfig['happierCloudBrokerPin'] = loadAppConfig().happierCloudBrokerPin) {
    if (!pin || account.serverIdentityId !== pin.homeId
        || new URL(account.endpointUrl).origin !== new URL(pin.homeOrigin).origin) return null;
    return createUiBrokerAccountCustody(account, signal, pin);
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
    const post = (path: string, value: unknown) =>
        withActionAccountRequestSignal(account, signal, async ownedSignal => {
            const response = await account.request(path, {
                method: 'POST', signal: ownedSignal,
                headers: { Authorization: `Bearer ${account.credentials.token}`, 'Content-Type': 'application/json' },
                body: JSON.stringify(value),
            }, { includeAuth: false, retry: 'none' });
            const answer: unknown = await response.json().catch(() => null);
            if (!response.ok) {
                const failure = parseActionExecuteFailure(answer);
                if (failure) throw createActionExecuteFailureError(failure);
                return connectedAccountBrokerFailure('broker_operation_unavailable');
            }
            return answer;
        });
    return { pin, authority, post, persistence };
}

/** An installed pin identifies its Home even when the current request cannot bind to it. */
export function inspectUiDeploymentBrokerCustody(home: Readonly<{
    homeId: string | null | undefined;
    endpointUrl?: string | null;
    configuredHomeUrls?: readonly (string | null | undefined)[];
}>, pin: AppConfig['happierCloudBrokerPin'] = loadAppConfig().happierCloudBrokerPin) {
    const cloud = [home.endpointUrl, ...home.configuredHomeUrls ?? []].some(url => !!url && isHappierCloudHomeOrigin(url));
    if (pin && 'proofLifetimeMs' in pin) {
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

export function bindUiBrokerAccount(account: LazyActionAccountContext, signal?: AbortSignal,
    pin: AppConfig['happierCloudBrokerPin'] = loadAppConfig().happierCloudBrokerPin) {
    const profile = getServerProfileById(account.serverId);
    const custody = inspectUiDeploymentBrokerCustody({ homeId: account.serverIdentityId, endpointUrl: account.endpointUrl,
        configuredHomeUrls: [profile?.canonicalServerUrl, profile?.serverUrl] }, pin);
    if (custody.kind !== 'bound') return custody;
    const broker = createUiBrokerAccountCustody(account, signal, custody.pin);
    return { kind: 'bound', cloud: custody.cloud, broker } as const;
}

export const resolveUiDeploymentBrokerCustody = bindUiBrokerAccount;

export function createUiConnectedAccountBroker(account: LazyActionAccountContext, signal?: AbortSignal,
    pin: AppConfig['happierCloudBrokerPin'] = loadAppConfig().happierCloudBrokerPin) {
    const binding = bindUiBrokerAccount(account, signal, pin);
    return binding.kind === 'bound' ? createBoundUiConnectedAccountBroker(binding.broker) : null;
}

export function createBoundUiConnectedAccountBroker(bound: Extract<ReturnType<typeof bindUiBrokerAccount>, { kind: 'bound' }>['broker']) {
    const { authority, post, persistence } = bound;
    const { callbackUrl, appCallbackUrl, brokerId, proofLifetimeMs, wrappingKey } = bound.pin;
    return {
        readCredential: persistence.readCredential,
        async begin(input: Begin) {
            const row = input.expectedCredentialRevision === null ? null : await persistence.readCredential(input.ref);
            const previous = row?.metadata.secretLocation === 'broker' && row.credentialRevision === input.expectedCredentialRevision
                ? await persistence.openBrokerCredential(row).catch(error => {
                    if (error instanceof QualifiedConnectedAccountCredentialSecretUnavailableError) return null;
                    throw error;
                }) : null;
            const attempt = await prepareInstalledBrokerOAuthEntry(await authority(), {
                brokerId, callbackUrl, appCallbackUrl, wrappingKey, authorizeOrigin: input.authorizeOrigin,
                entry: { entryId: randomUUID(), entryVersion: 1, ref: input.ref, authenticationModeId: input.modeId,
                    destination: null, settings: input.settings, ...(previous ? { replaces: previous.entryDigest } : {}) },
                configurationValues: input.secrets,
            });
            if (!attempt) return connectedAccountBrokerFailure('broker_signer_unavailable');
            try {
                const authorizationUrl = attempt.openUrl(await post(HOME_BROKER_ENTRIES_PATH_V1, attempt.enrollment));
                if (!authorizationUrl) return connectedAccountBrokerFailure('broker_operation_unavailable');
                const { entryDigest, signedEntry } = attempt;
                let kept: BrokerConnectedAccountCredentialV1 | undefined;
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
                        await persistence.writeBrokerCredential({ ...input, kept });
                        kept = undefined;
                        return input.ref;
                    },
                    close() { kept = undefined; attempt.close(); },
                };
            } catch (error) {
                attempt.close();
                throw error;
            }
        },
        async press(entry: BrokerConnectedAccountCredentialV1,
            input: Pick<Parameters<typeof prepareInstalledBrokerPress>[1], 'actionId' | 'input' | 'operationId' | 'sessionId'>) {
            const job = await prepareInstalledBrokerPress(await authority(), { ...input, entries: [entry], brokerId, proofLifetimeMs });
            if (!job) return connectedAccountBrokerFailure('broker_signer_unavailable');
            const answer = BrokerJobSuccessV1Schema.safeParse(await post(HOME_BROKER_JOBS_PATH_V1, job));
            if (!answer.success) return connectedAccountBrokerFailure('broker_operation_unavailable');
            return answer.data.result;
        },
        async withdraw(row: QualifiedConnectedAccountCredentialSnapshotV4) {
            const entry = await persistence.openBrokerCredential(row);
            const withdrawal = await prepareInstalledBrokerWithdrawal(await authority(), { entry, brokerId, proofLifetimeMs });
            if (!withdrawal) return false;
            const answer = BrokerEntrySuccessV1Schema.safeParse(await post(HOME_BROKER_WITHDRAW_ENTRY_PATH_V1, withdrawal));
            if (!answer.success || answer.data.entryDigest !== entry.entryDigest) {
                return connectedAccountBrokerFailure('broker_operation_unavailable');
            }
            return true;
        },
    };
}
