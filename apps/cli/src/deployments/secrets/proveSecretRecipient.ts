import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readInitiatingActionCallerV1, resolveHostStampedAuthority } from '@happier-dev/protocol/actions/invocationAuthority';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import type { DeploymentSecretRecipientV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { verifyMachineInstallationKeySelfBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { readMachineName } from '@happier-dev/protocol/machines/machineDisplayNames';
import { MACHINE_ACTION_BOOTSTRAP_PROJECTION_V1, MachineReadBatchRequestV1Schema, MachineReadBatchResponseV1Schema,
    type MachineReadBatchResultV1 } from '@happier-dev/protocol/machines/machineReadBatchV1';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import { fetchAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentness';
import axios from '@/api/client/credentialAxios';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { resolveCliAccountScopedCryptoMaterial } from '@/auth/accountScopedCryptoMaterial';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { readAuthenticatedHomeServerIdentityId } from '@/features/authenticatedHomeServerIdentity';
import { readAccountE2eeCustody, readCurrentMachineContentRootCredential, type StoredCredentials } from '@/persistence';
import { resolveServerProfileHomeIdentityId } from '@/server/serverProfiles';

/** The exact installation and `machine-secret-grant` key a value is about to be sealed to. */
export type SecretRecipientInstallation = Readonly<{ machineId: string; installationId: string; xWingPublicKey: Uint8Array }>;
export type SecretRecipientProof = Readonly<{
    /** Refuses before the seal unless the key is the person's own computer's, or the computer is someone else's. */
    prove(recipient: SecretRecipientInstallation): Promise<void>;
    /** Every computer this preparation sealed to. Empty for a Plain Account. */
    recipients(): DeploymentSecretRecipientV1[];
}>;

export type SecretDeliveryContext = Pick<ActionExecutorContext,
    'authority' | 'actionCaller' | 'externalActionExecutionAuthorization' | 'approvedActionReplay' | 'presentUserApproval'>;

/**
 * Another person's computer rests on the Home's word, so somebody has to be there to read its name. A Workflow step
 * has nobody. An unapproved Agent call may still use a computer the Home names, but not one the person can't see.
 */
function mayDeliverToAnotherPerson(context: SecretDeliveryContext, owner: object | null): boolean {
    if (readInitiatingActionCallerV1(context.actionCaller)?.kind === 'workflowRun'
        || context.externalActionExecutionAuthorization?.binding.workflowActionOrigin) return false;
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
    machineIds: readonly string[];
    /** The Home admits only the person's own computer here, so any other answer is refused. */
    ownOnly?: true;
    context: SecretDeliveryContext;
    signal?: AbortSignal;
}>): SecretRecipientProof {
    const { accountId, serverId, serverHttpBaseUrl, signal } = input;
    const sealed = new Map<string, DeploymentSecretRecipientV1>();
    const load = async () => {
        const held = accountId !== null && readAccountIdFromToken(input.installedCredentials.token) === accountId
            ? input.installedCredentials : input.credentials;
        const { mode } = await fetchAccountEncryptionCurrentness({ token: held.token, credentials: held,
            serverBaseUrl: serverHttpBaseUrl, signal });
        if (mode === 'plain') return null;
        const credentials = await readCurrentMachineContentRootCredential(serverId, held);
        const headers = { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), Authorization: `Bearer ${credentials.token}` };
        const [response, homeId] = await Promise.all([
            axios.post<unknown>(`${serverHttpBaseUrl}/v1/machines/read-batch`,
                MachineReadBatchRequestV1Schema.parse({ machineIds: [...new Set(input.machineIds)] }),
                { headers: { ...headers, Accept: MACHINE_ACTION_BOOTSTRAP_PROJECTION_V1 }, ...(signal ? { signal } : {}) }),
            input.homeId ?? resolveServerProfileHomeIdentityId(serverId).then(known => known
                ?? readAuthenticatedHomeServerIdentityId({ serverUrl: serverHttpBaseUrl, token: credentials.token, signal })),
        ]);
        const { results } = MachineReadBatchResponseV1Schema.parse(response.data);
        return { credentials, homeId, machines: new Map(results.map(result => [result.machineId, result])),
            contentRoot: readAccountIdFromToken(credentials.token) === accountId && readAccountE2eeCustody(credentials) === 'active'
                ? resolveCliAccountScopedCryptoMaterial(credentials, 'exclude')?.contentRoot : undefined };
    };
    let loaded: ReturnType<typeof load> | undefined;
    // Both refusals name the computer in `remedy`: the Action result keeps only that closed recovery shape.
    const refuseUnbound = async (machineId: string, credentials: StoredCredentials): Promise<never> => {
        // Only the refusal needs the name; a computer whose content does not open is named by its id.
        const machineName = await import('@/api/api').then(({ ApiClient }) => ApiClient.create(credentials)).then(client => client.getMachine(machineId, { signal }))
            .then(machine => readMachineName(machine?.metadata), () => null) ?? machineId;
        signal?.throwIfAborted();
        throw createActionExecuteFailureError({ ok: false, errorCode: 'installation_key_unbound', error: 'installation_key_unbound',
            effectAttempted: false, details: { requiredFact: 'deploymentActionResult',
                remedy: `Update or restart Happier on ${machineName}, then try again. Nothing was sent to it.` } });
    };
    return {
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
                if (!accountId || !contentRoot || !machine.installationPublicKey || machine.installationId !== installationId
                    || !verifyMachineInstallationKeySelfBindingV1({ binding: machine.installationKeySelfBindingV1, contentRoot,
                        expected: { homeId, accountId, machineId, installationId, installationXWingPublicKey,
                            installationPublicKey: decodeBase64(machine.installationPublicKey, 'base64') } }))
                    return refuseUnbound(machineId, facts.credentials);
                sealed.set(machineId, { machineId, owner: 'you' });
                return;
            }
            if (input.ownOnly) return refuseUnbound(machineId, facts.credentials);
            const owner = custodian ? { accountId: custodian.accountId, displayName: custodian.displayName } : null;
            if (!mayDeliverToAnotherPerson(input.context, owner)) throw createActionExecuteFailureError({ ok: false, errorCode: 'secret_recipient_review_required',
                error: 'secret_recipient_review_required', effectAttempted: false, details: { requiredFact: 'deploymentActionResult',
                    remedy: `This would send secrets to ${owner
                        ? `a computer of ${owner.displayName}` : 'a computer you can’t see'}. Nothing was sent. Save the variables yourself to allow it.` } });
            sealed.set(machineId, { machineId, owner });
        },
        recipients: () => [...sealed.values()],
    };
}
