import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { randomBytes } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readInitiatingActionCallerV1, resolveHostStampedAuthority } from '@happier-dev/protocol/actions/invocationAuthority';
import { openAccountScopedBlobCiphertextWithHistory, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import type { DeploymentSecretRecipientV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DEPLOYMENT_SECRET_RECIPIENTS_ACCOUNT_SCOPED_BLOB_KIND_V1 as RECIPIENTS_KIND, DeploymentConfirmedSecretRecipientsV1Schema,
    type DeploymentConfirmedSecretRecipientsV1, type DeploymentEnvironmentContentV1 } from '@happier-dev/protocol/deployments/deploymentEnvironmentContentV1';
import { projectDeploymentFailureRecoveryV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import { verifyMachineInstallationKeySelfBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { readMachineName } from '@happier-dev/protocol/machines/machineDisplayNames';
import { MACHINE_ACTION_BOOTSTRAP_PROJECTION_V1, MACHINE_PREPARED_BIRTH_PROJECTION_V1, MachineReadBatchRequestV1Schema, MachineReadBatchResponseV1Schema,
    type MachineReadBatchResultV1 } from '@happier-dev/protocol/machines/machineReadBatchV1';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import { fetchAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentness';
import { resolveCliAccountContentStorageForIdentity } from '@/api/client/accountKvJsonTransport';
import axios from '@/api/client/credentialAxios';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { resolveCliAccountScopedCryptoMaterial } from '@/auth/accountScopedCryptoMaterial';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { readAuthenticatedHomeServerIdentityId } from '@/features/authenticatedHomeServerIdentity';
import { readAccountE2eeCustody, type StoredCredentials } from '@/persistence';
import { resolveServerProfileHomeIdentityId } from '@/server/serverProfiles';

const machineBatchAnswer = answerReader(MachineReadBatchResponseV1Schema);

/** The exact installation and `machine-secret-grant` key a value is about to be sealed to. */
export type SecretRecipientInstallation = Readonly<{ machineId: string; installationId: string; xWingPublicKey: Uint8Array }>;
export type SecretRecipientProof = Readonly<{
    /** Refuses before the seal unless the key is the person's own computer's, or the computer is someone else's. */
    prove(recipient: SecretRecipientInstallation): Promise<void>;
    /** Every computer this preparation sealed to. Empty for a Plain Account. */
    recipients(): DeploymentSecretRecipientV1[];
    /** What the Environment remembers after this preparation: a person's save adds the Team computers it sealed to. */
    confirmed(): Promise<ConfirmedSecretRecipients | undefined>;
}>;
type ConfirmedSecretRecipients = NonNullable<DeploymentEnvironmentContentV1['confirmedSecretRecipients']>;
type ConfirmedSecretRecipient = DeploymentConfirmedSecretRecipientsV1['recipients'][number];

export type SecretDeliveryContext = Pick<ActionExecutorContext,
    'authority' | 'actionCaller' | 'externalActionExecutionAuthorization' | 'approvedActionReplay' | 'presentUserApproval'>;

/**
 * Another person's computer rests on the Home's word, so somebody has to have chosen it. A Workflow step has nobody
 * there: it may use only the exact computer and key a person already sent to. An unapproved Agent call may still use a
 * computer the Home names, but not one the person can't see.
 */
async function mayDeliverToAnotherPerson(context: SecretDeliveryContext, owner: object | null, isConfirmed: () => Promise<boolean>): Promise<boolean> {
    if (readInitiatingActionCallerV1(context.actionCaller)?.kind === 'workflowRun'
        || context.externalActionExecutionAuthorization?.binding.workflowActionOrigin) return owner !== null && await isConfirmed();
    return owner !== null || resolveHostStampedAuthority(context) === 'present_user'
        || context.approvedActionReplay !== undefined || context.presentUserApproval !== undefined;
}

/**
 * The Home names the computers that receive an Environment's secrets, with their keys. For the person's own computers
 * that key is proven with the binding only a holder of the Account content root can write. No such binding exists
 * for another person's computer: its key stays Home-vouched (owner ruling 2026-11-23), and the result names its owner.
 */
export function createSecretRecipientProof(input: Readonly<{
    /** The person whose value is sealed. An API token's Account can differ from the sign-in that reads for it. */
    accountId: string | null;
    credentials: StoredCredentials;
    /** This computer's own sign-in. It holds the content root when it belongs to the same person. */
    installedCredentials: StoredCredentials;
    serverId: string;
    homeId?: string;
    serverHttpBaseUrl: string;
    /** The Home admits only the person's own computer here, so any other answer is refused. */
    ownOnly?: true;
    /** The Environment whose content remembers the computers a person already sent to. */
    environment?: Readonly<{ id: string; content: Pick<DeploymentEnvironmentContentV1, 'confirmedSecretRecipients' | 'previewProvenance'> }>;
    context: SecretDeliveryContext;
    signal?: AbortSignal;
}> & (Readonly<{ machineIds: readonly string[]; selectedInstallations?: never }>
    | Readonly<{ machineIds?: never; selectedInstallations: readonly Readonly<{ machineId: string; installationId?: string }>[] }>)
): SecretRecipientProof {
    const { accountId, serverId, serverHttpBaseUrl, signal } = input;
    const machineIds = input.machineIds ?? input.selectedInstallations.map(item => item.machineId);
    const sealed = new Map<string, DeploymentSecretRecipientV1>();
    const sentToOthers = new Map<string, ConfirmedSecretRecipient>();
    const load = async () => {
        const credentials = accountId !== null && readAccountIdFromToken(input.installedCredentials.token) === accountId
            ? input.installedCredentials : input.credentials;
        const currentness = await fetchAccountEncryptionCurrentness({ token: credentials.token, credentials,
            serverBaseUrl: serverHttpBaseUrl, signal });
        // Nothing is proven or remembered for a Plain Account: its Home reads the secrets anyway.
        if (currentness.mode === 'plain') return null;
        const headers = { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), Authorization: `Bearer ${credentials.token}` };
        const [response, homeId] = await Promise.all([
            axios.post<unknown>(`${serverHttpBaseUrl}/v1/machines/read-batch`,
                MachineReadBatchRequestV1Schema.parse({ machineIds: [...new Set(machineIds)] }),
                { headers: { ...headers, Accept: input.selectedInstallations ? MACHINE_PREPARED_BIRTH_PROJECTION_V1 : MACHINE_ACTION_BOOTSTRAP_PROJECTION_V1 }, ...(signal ? { signal } : {}) }),
            input.homeId ?? resolveServerProfileHomeIdentityId(serverId).then(known => known
                ?? readAuthenticatedHomeServerIdentityId({ serverUrl: serverHttpBaseUrl, token: credentials.token, signal })),
        ]);
        const { results } = machineBatchAnswer.parse(response.data);
        return { credentials, currentness, homeId, machines: new Map(results.map(result => [result.machineId, result])),
            contentRoot: readAccountIdFromToken(credentials.token) === accountId && readAccountE2eeCustody(credentials) === 'active'
                ? resolveCliAccountScopedCryptoMaterial(credentials, 'exclude')?.contentRoot : undefined };
    };
    let loaded: ReturnType<typeof load> | undefined;
    /** The person's own list. Without their Account's secret, or when it is about another Environment, nothing is confirmed. */
    const readRemembered = async () => {
        const facts = await (loaded ??= load());
        const { environment } = input;
        if (!facts?.homeId || !environment || !accountId || readAccountIdFromToken(facts.credentials.token) !== accountId) return null;
        const { homeId, credentials, currentness } = facts;
        const storage = await resolveCliAccountContentStorageForIdentity({ currentness, credentials, signal, predecessor: 'read',
            predecessorHistoryHome: { serverBaseUrl: serverHttpBaseUrl } }).catch(() => null);
        signal?.throwIfAborted();
        if (!storage?.material) return null;
        const { material, admittedWritePolicy: writePolicy, readPredecessorHistory } = storage;
        const saved = environment.content.confirmedSecretRecipients?.find(item => item.accountId === accountId);
        const opened = saved && await openAccountScopedBlobCiphertextWithHistory({ kind: RECIPIENTS_KIND, material, ciphertext: saved.c,
            readPredecessorHistory }).catch(() => null);
        signal?.throwIfAborted();
        const { data } = DeploymentConfirmedSecretRecipientsV1Schema.safeParse(opened?.value);
        const ours = data?.homeId === homeId
            // A preview carries its template's list over unchanged.
            && (data.environmentId === environment.id || data.environmentId === environment.content.previewProvenance?.templateEnvironmentId);
        return { recipients: ours ? data.recipients : [],
            seal: (recipients: ConfirmedSecretRecipient[]) => sealAccountScopedBlobCiphertext({ kind: RECIPIENTS_KIND, material, writePolicy,
                payload: { homeId, environmentId: environment.id, recipients } satisfies DeploymentConfirmedSecretRecipientsV1,
                randomBytes: size => new Uint8Array(randomBytes(size)) }) };
    };
    let remembered: ReturnType<typeof readRemembered> | undefined;
    // Both refusals name who would have received the secrets; the recovery owner says what to do.
    const refuseUnbound = async (machineId: string, credentials: StoredCredentials): Promise<never> => {
        // Only the refusal needs the name; a computer whose content does not open is named by its id.
        const machineName = await import('@/api/api').then(({ ApiClient }) => ApiClient.create(credentials)).then(client => client.getMachine(machineId, { signal }))
            .then(machine => readMachineName(machine?.metadata), () => null) ?? machineId;
        signal?.throwIfAborted();
        throw createActionExecuteFailureError({ ok: false, errorCode: 'installation_key_unbound', error: 'installation_key_unbound',
            effectAttempted: false, details: projectDeploymentFailureRecoveryV1({ secretRecipient: machineName }, 'installation_key_unbound') });
    };
    const proof: SecretRecipientProof = {
        async prove(recipient) {
            const facts = await (loaded ??= load());
            if (!facts) return;
            const { machineId, installationId, xWingPublicKey: installationXWingPublicKey } = recipient;
            const read: MachineReadBatchResultV1 | undefined = facts.machines.get(machineId);
            const machine = read?.status === 'found' ? read.machine : undefined;
            // A row without an access projection is the reader's own.
            const custodian = machine?.access?.custodian;
            if (machine && (!custodian || custodian.accountId === accountId)) {
                const { contentRoot, homeId } = facts;
                // Not knowing the Home says nothing about the computer, so it must not read as "update that computer".
                if (!homeId) throw createActionExecuteFailureError({ ok: false, errorCode: 'home_identity_unavailable',
                    error: 'home_identity_unavailable', effectAttempted: false });
                if (!accountId || !contentRoot || !machine.installationMlDsa65PublicKey || machine.installationId !== installationId
                    || !verifyMachineInstallationKeySelfBindingV1({ binding: machine.installationKeySelfBindingV1, contentRoot, acceptRestricted: true,
                        expected: { homeId, accountId, machineId, installationId, installationXWingPublicKey,
                            installationMlDsa65PublicKey: decodeBase64(machine.installationMlDsa65PublicKey, 'base64url') } }))
                    return refuseUnbound(machineId, facts.credentials);
                sealed.set(machineId, { machineId, owner: 'you' });
                return;
            }
            if (input.ownOnly) return refuseUnbound(machineId, facts.credentials);
            const owner = custodian ? { accountId: custodian.accountId, displayName: custodian.displayName } : null;
            const sent = { machineId, installationId, installationXWingPublicKey: encodeBase64(installationXWingPublicKey, 'base64url') };
            if (!await mayDeliverToAnotherPerson(input.context, owner, async () =>
                (await (remembered ??= readRemembered()))?.recipients.some(item => isDeepStrictEqual(item, sent)) ?? false)) throw createActionExecuteFailureError({ ok: false, errorCode: 'secret_recipient_review_required',
                error: 'secret_recipient_review_required', effectAttempted: false,
                details: projectDeploymentFailureRecoveryV1({ ...(owner ? { secretRecipient: owner.displayName } : {}) }, 'secret_recipient_review_required') });
            sealed.set(machineId, { machineId, owner });
            if (owner) sentToOthers.set(machineId, sent);
        },
        recipients: () => [...sealed.values()],
        async confirmed() {
            const { context } = input;
            const saved = input.environment?.content.confirmedSecretRecipients;
            const caller = readInitiatingActionCallerV1(context.actionCaller);
            // An approval doesn't list the computers, and an Agent can hold the person's sign-in: neither chose this one.
            if (resolveHostStampedAuthority(context) !== 'present_user' || caller && caller.kind !== 'host'
                || context.approvedActionReplay || context.presentUserApproval) return saved;
            if (input.selectedInstallations && !input.environment?.content.previewProvenance) {
                const facts = await (loaded ??= load());
                if (facts) for (const selected of input.selectedInstallations) {
                    const { machineId } = selected;
                    const read = facts.machines.get(machineId);
                    const machine = read?.status === 'found' ? read.machine : undefined;
                    if (machine && (!machine.access?.custodian || machine.access.custodian.accountId === accountId)) continue;
                    // Build placement names the Machine; a runtime link also pins its installation.
                    const installationId = selected.installationId ?? machine?.installationId;
                    // Nothing is sent here, so an unconfirmed computer is only not remembered. The delivery refuses it.
                    if (!installationId || !machine?.installationXWingPublicKey || machine.installationId !== installationId) continue;
                    await proof.prove({ machineId, installationId, xWingPublicKey: decodeBase64(machine.installationXWingPublicKey, 'base64url') });
                }
            }
            if (!sentToOthers.size) return saved;
            const own = await (remembered ??= readRemembered());
            if (!own || !accountId) return saved;
            return [...(saved ?? []).filter(item => item.accountId !== accountId), { accountId, c: own.seal([
                // A save that sends nothing names only some of the computers, so it forgets none.
                ...own.recipients.filter(item => (input.selectedInstallations || machineIds.includes(item.machineId)) && !sentToOthers.has(item.machineId)),
                ...sentToOthers.values()]) }];
        },
    };
    return proof;
}
