import { randomUUID } from 'node:crypto';

import { BrokerConnectedAccountCredentialDeliveryError, type BrokerConnectedAccountCredentialOpener } from '@happier-dev/cli-common/connectedAccounts';
import { ActionExecuteFailureAnswerSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { BrokerConnectedAccountCredentialV1Schema } from '@happier-dev/protocol/broker/brokerEntryV1';
import { HOME_BROKER_JOBS_PATH_V1, verifyBrokerOwnerSignatureV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import {
    BROKER_MACHINE_CREDENTIAL_PERMISSION_DENIED,
    BrokerMachineCredentialSuccessV1Schema,
    createBrokerMachineCredentialAnswerSigningInputV1,
    createBrokerMachineCredentialSealContextV1,
    type BrokerMachineCredentialJobV1,
} from '@happier-dev/protocol/broker/brokerMachineCredentialV1';
import { QualifiedConnectedAccountCredentialPayloadV1Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { sameQualifiedConnectedAccountRef, type QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { computeCanonicalDomainSeparatedDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import { openXWingBoxV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';

import axios from '@/api/client/credentialAxios';
import { classifyActionTransportFailure, classifyServerEndpointError } from '@/api/client/classifyServerEndpointError';
import { isAuthenticationStatus, readHomeGatewayPageError, readHomeRefusalCode, readServerRefusalCode } from '@/api/client/httpStatusError';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { configuration } from '@/configuration';
import { withInstallationXWingSeed } from '@/daemon/externalActions/openInstalledControllerCodec';
import { readCurrentMachineInstallation } from '@/daemon/identity/currentMachineInstallation';
import { readOrCreateInstallationXWingSeed } from '@/daemon/identity/store';
import type { StoredCredentials } from '@/persistence';
import { signPluginInstallationPublisherHeader } from '@/plugins/installations/publisherProof';

import { openConnectedAccountContent } from './accountScopedCryptoMaterial';
import type { AdmittedRequesterSessionBootstrap } from '../sessionEncryption/requesterSessionCredentials';
import { normalizeConnectedServiceAccessTokenFingerprint } from './refresh/credentialFreshness/tokenFingerprint';

type Delivery = BrokerMachineCredentialJobV1['delivery'];

type Coordinates = Omit<Delivery, 'operationId'> & { run?: Extract<Delivery, { run: unknown }>['run'] };

function operationId(delivery: Coordinates, refreshAttemptId?: string): string {
    if (!refreshAttemptId) return randomUUID();
    // Agent retries reuse their attempt ID. Scope its UUID to this exact selected entry and permission.
    const digest = computeCanonicalDomainSeparatedDigest('happier:broker:machine-credential-operation:v1', [
        refreshAttemptId, delivery.brokerId, delivery.homeId, delivery.accountId, delivery.entryDigest,
        delivery.permission.permissionId, delivery.permission.permissionDigest, delivery.refusedAccessTokenFingerprint ?? '',
        ...(delivery.run ? [delivery.run.managedId, delivery.run.runId] : []),
    ]);
    const bytes = Buffer.from(digest, 'base64url');
    bytes.writeUInt8((bytes.readUInt8(6) & 0x0f) | 0x80, 6);
    bytes.writeUInt8((bytes.readUInt8(8) & 0x3f) | 0x80, 8);
    const hex = bytes.subarray(0, 16).toString('hex');
    return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

/** Opens only the installed Account's current credential row, and keeps the Broker answer in memory. */
export function createOwnMachineBrokerCredentialOpener(input: Readonly<{
    credentials: StoredCredentials;
    readServerHttpBaseUrl: () => string;
    readInstallation?: typeof readCurrentMachineInstallation;
    readInstallationSeed?: typeof readOrCreateInstallationXWingSeed;
}>): BrokerConnectedAccountCredentialOpener {
    const { credentials } = input;
    return async ({ snapshot, delivery: credentialDelivery, accountMode, signal }) => {
        signal?.throwIfAborted();
        const fail = (code: string) => new BrokerConnectedAccountCredentialDeliveryError(code, snapshot.ref);
        const installedAccountId = readAccountIdFromToken(credentials.token);
        const requesterAccountId = credentialDelivery ? credentialDelivery.requesterAccountId : installedAccountId;
        if (!installedAccountId || requesterAccountId !== installedAccountId) {
            throw fail('broker_machine_credential_permission_denied');
        }
        const serverBaseUrl = input.readServerHttpBaseUrl();
        const opened = await openConnectedAccountContent({
            credentials, accountMode, kind: 'credential', envelope: snapshot.content, signal, serverBaseUrl,
        });
        if (opened.status !== 'opened') throw fail('connected_account_credential_secret_unavailable');
        const pointer = BrokerConnectedAccountCredentialV1Schema.safeParse(opened.value);
        if (!pointer.success) throw fail('connected_account_credential_secret_unavailable');
        const { signedEntry: { entry }, entryDigest, machinePermissions } = pointer.data;
        if (entry.accountId !== requesterAccountId) throw fail('broker_machine_credential_permission_denied');
        if ('savedSecret' in entry.ref || !sameQualifiedConnectedAccountRef(entry.ref, snapshot.ref)
            || entry.authenticationModeId !== snapshot.authenticationModeId) {
            throw fail('connected_account_credential_secret_unavailable');
        }
        const installation = await (input.readInstallation ?? readCurrentMachineInstallation)();
        const permissionPin = installation && machinePermissions?.find(
            candidate => candidate.installationId === installation.identity.installationId,
        );
        if (!installation || !permissionPin) throw fail('broker_machine_credential_permission_denied');
        const { permission, receiptPublicKey } = permissionPin;

        const { brokerId, homeId, accountId } = entry;
        const coordinates = { v: 1 as const, brokerId, homeId, accountId, entryDigest, permission,
            ...(credentialDelivery?.refresh?.refusedAccessTokenFingerprint ? { refusedAccessTokenFingerprint: credentialDelivery.refresh.refusedAccessTokenFingerprint } : {}) };
        return openBrokerMachineCredential({ credentials, ref: snapshot.ref, serverBaseUrl, installation, receiptPublicKey, coordinates,
            refreshAttemptId: credentialDelivery?.refresh?.attemptId, readInstallationSeed: input.readInstallationSeed, signal });
    };
}

type CredentialOpen = Readonly<{
    credentials: StoredCredentials;
    ref: QualifiedConnectedAccountRef;
    serverBaseUrl: string;
    installation: NonNullable<Awaited<ReturnType<typeof readCurrentMachineInstallation>>>;
    receiptPublicKey: string;
    coordinates: Coordinates;
    refreshAttemptId?: string;
    readInstallationSeed?: typeof readOrCreateInstallationXWingSeed;
    signal?: AbortSignal;
}>;

async function openBrokerMachineCredential({ credentials, ref, serverBaseUrl, installation, receiptPublicKey,
    coordinates, refreshAttemptId, readInstallationSeed, signal }: CredentialOpen) {
    const fail = (code: string) => new BrokerConnectedAccountCredentialDeliveryError(code, ref);
    const path = HOME_BROKER_JOBS_PATH_V1;
    const delivery = { ...coordinates, operationId: operationId(coordinates, refreshAttemptId) };
    const { machineId, identity } = installation;
    const send = async () => {
        signal?.throwIfAborted();
        const publisher = signPluginInstallationPublisherHeader({ identity, machineId, path, body: delivery });
        const response = await axios.post<unknown>(`${serverBaseUrl}${path}`, { delivery, publisher }, {
            headers: { Authorization: `Bearer ${credentials.token}` },
            maxRedirects: 0, timeout: configuration.sessionControlHttpTimeoutMs, signal, validateStatus: () => true,
        }).catch((error: unknown) => {
            signal?.throwIfAborted();
            const refusal = readHomeRefusalCode(error);
            if (refusal) throw fail(refusal);
            const transport = classifyActionTransportFailure(error, { mutation: true, requestIssued: true, cancelled: false });
            if (transport === 'outcome_unknown') return null;
            if (transport || classifyServerEndpointError(error).retryable) throw fail('server_unreachable');
            throw fail('connected_account_credential_secret_unavailable');
        });
        if (!response) return { status: 'ambiguous', code: 'server_unreachable' } as const;

        const { status, data } = response;
        const refusal = ActionExecuteFailureAnswerSchema.safeParse(data);
        if (refusal.success) {
            const code = refusal.data.errorCode;
            if (code === 'broker_operation_outcome_uncertain') return { status: 'ambiguous', code } as const;
            if (status === 503 && code === 'broker_operation_unavailable') throw fail('server_unreachable');
            throw fail(code);
        }
        if (readHomeGatewayPageError(status, data)) throw fail('server_unreachable');
        if (status >= 400) {
            throw fail(readServerRefusalCode(data) ?? (isAuthenticationStatus(status) ? 'not_authenticated' : 'connected_account_credential_secret_unavailable'));
        }
        return { status: 'answered', data } as const;
    };
    let response = await send();
    if (response.status === 'ambiguous') response = await send();
    signal?.throwIfAborted();
    if (response.status === 'ambiguous') throw fail(response.code);
    const success = BrokerMachineCredentialSuccessV1Schema.safeParse(response.data);
    if (!success.success) throw fail('connected_account_credential_secret_unavailable');
    const { sealedCredential, deliverySignature } = success.data.result;
    const context = createBrokerMachineCredentialSealContextV1(delivery, identity.installationId);
    try {
        if (!await verifyBrokerOwnerSignatureV1(receiptPublicKey, deliverySignature,
            createBrokerMachineCredentialAnswerSigningInputV1(context, sealedCredential))) {
            throw fail('connected_account_credential_secret_unavailable');
        }
        signal?.throwIfAborted();
        const readSeed = readInstallationSeed ?? readOrCreateInstallationXWingSeed;
        const clear = await withInstallationXWingSeed(() => readSeed(identity), opener => openXWingBoxV1({
            ...opener, envelope: decodeBase64(sealedCredential, 'base64url'), purpose: 'team-credential', context,
        }));
        if (clear) {
            try {
                signal?.throwIfAborted();
                return QualifiedConnectedAccountCredentialPayloadV1Schema.parse(JSON.parse(new TextDecoder().decode(clear)));
            } finally {
                clear.fill(0);
            }
        }
    } catch {
        signal?.throwIfAborted();
    }
    throw fail('connected_account_credential_secret_unavailable');
}

/** The native turn can renew only the sign-in named in the Run's opened first start. */
export async function refreshHeldRunBrokerCredential(input: Readonly<{
    requester: Pick<AdmittedRequesterSessionBootstrap, 'credentials' | 'attribution' | 'homeServerIdentityId' | 'serverHttpBaseUrl'>;
    account: QualifiedConnectedAccountRef;
    attemptId: string;
    refusedAccessTokenFingerprint?: string | null;
    isCurrent(): boolean;
}>) {
    const { requester, account, isCurrent } = input;
    const { credentials, attribution, homeServerIdentityId: homeId } = requester;
    const held = credentials.heldWorkflowRun;
    const grant = held?.birth.brokerRefresh;
    const pin = grant?.entries.find(entry => sameQualifiedConnectedAccountRef(entry.account, account));
    const deny = () => new BrokerConnectedAccountCredentialDeliveryError(BROKER_MACHINE_CREDENTIAL_PERMISSION_DENIED, account);
    if (!grant || !pin || !held || !homeId || !attribution.accountId || !isCurrent()) throw deny();
    const installation = await readCurrentMachineInstallation();
    if (!installation || installation.machineId !== attribution.machineId
        || installation.identity.installationId !== attribution.installationId || !isCurrent()) throw deny();
    const fingerprint = normalizeConnectedServiceAccessTokenFingerprint(input.refusedAccessTokenFingerprint);
    return openBrokerMachineCredential({ credentials, ref: account, serverBaseUrl: requester.serverHttpBaseUrl, installation,
        receiptPublicKey: grant.receiptPublicKey, refreshAttemptId: input.attemptId, coordinates: {
            v: 1, brokerId: grant.brokerId, homeId, accountId: attribution.accountId, entryDigest: pin.entryDigest, permission: grant.permission,
            run: { managedId: grant.managedId, runId: held.runId },
            ...(fingerprint ? { refusedAccessTokenFingerprint: fingerprint } : {}),
        } });
}
