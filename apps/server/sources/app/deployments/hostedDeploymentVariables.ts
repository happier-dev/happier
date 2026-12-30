import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod/mini';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { BROKER_JOBS_PATH_V1, type BrokerJobV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { matchesDecodedJsonCanonicalSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1, DEPLOYMENT_OBSERVATION_GET_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DeploymentBrokerVariablesInputV1Schema } from '@happier-dev/protocol/deployments/deploymentBrokerVariablesV1';
import { isPluginError, PluginError } from '@happier-dev/cli-common/plugins/errors';
import { isDeploymentVariableCustodyRefusalV1 } from '@happier-dev/deployment-protocol/v1';
import { DeploymentBindingsSetResultV1Schema, DeploymentObservationGetResultV1Schema, type DeploymentBindingsSetResultV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { projectHostedDeploymentRoleAddressV1 } from '@happier-dev/protocol/deployments/deploymentDeployIntentV1';
import type { DeploymentHostedBindingsSetStorageInputV1 as Input } from '@happier-dev/protocol/deployments/deploymentStorageInputsV1';
import { DeploymentTargetVariablesReadResultV1Schema, DeploymentTargetVariablesSyncResultV1Schema, projectDeploymentTargetVariableChangesV1,
    projectDeploymentTargetVariableSettlementV1 } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { createArtifactBodyEnvelopeV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { captureDeploymentBindingSavedSecretRevisionsV1, matchesDeploymentBindingSavedSecretCapturesV1,
    readConflictedDeploymentVariableRemovalNamesV1 } from '@happier-dev/protocol/deployments/deploymentBindingPatchV1';

import { admitHostedDeploymentCredentialPinInTx, readAdmittedHostedDeploymentCredentialInTx,
    readPinnedHostedDeploymentBrokerEntryDigestInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import { ACCOUNT_SCOPED_KV_RESERVED_PREFIX, decodeAccountScopedKvJson, encodeAccountScopedKvJson } from '@/app/kv/accountScopedKv';
import { applyUserKvMutationsInTx } from '@/app/kv/kvMutate';
import { createHostedDeploymentHttp } from '@/app/workers/hostedDeploymentTargetRead';
import { platformTargetSupportsRole, readPlatformDeploymentTarget, runPlatformTargetRole } from '@/app/workers/platformTargetRole';
import { inTx, type Tx } from '@/storage/inTx';
import { canAdmitHostedDeployment, deploymentFailure, refuseDeploymentEnvironmentChange, type DeploymentAuthentication } from './deploymentAdmission';
import { projectDeploymentTargetHeader } from './deploymentTargetLinkService';
import { deploymentContentSavedBy, deploymentWriteIsolationLevel, loadDeploymentEnvironmentInTx, projectDeploymentEnvironmentHeader,
    setDeploymentEnvironmentBindingsForAdmittedEnvironmentInTx, lockDeploymentEnvironmentInTx } from './deploymentEnvironmentService';
import { readHostedDeploymentGitTargetInTx } from './deploymentHostedOperation';
import { isPrivateDeploymentBrokerConfigured, submitPrivateBrokerRequest } from './privateBroker/submitPrivateBrokerOperation';
import { createHostedDeploymentStoredContentInTx, readPlainDeploymentEnvironmentContentInTx, updateDeploymentStoredContentInTx } from './deploymentStoredContent';

const unknownOutcome = { ok: false as const, error: 'outcome_unknown', errorCode: 'outcome_unknown' };

/** A consumed receipt stores only the operation's safe result, never inputs or material used at the provider. */
async function writeReceipt(tx: Tx, uid: string, key: string, version: number, result: DeploymentBindingsSetResultV1) {
    const value = encodeAccountScopedKvJson(result);
    if (!value) throw new Error('Unable to encode hosted binding receipt');
    const application = await applyUserKvMutationsInTx(tx, { uid }, [{ key, value, version }]);
    if (!application.success) throw new Error('Hosted binding receipt changed during settlement');
    return application.results[0]!.version;
}

type SelectedTarget = Extract<Awaited<ReturnType<typeof readVariableTargetInTx>>, { ok: true }>;
type PriorContent = Extract<Awaited<ReturnType<typeof readPlainDeploymentEnvironmentContentInTx>>, { ok: true }>;
const brokerUnavailable = { ok: false as const, error: 'broker_operation_unavailable', errorCode: 'broker_operation_unavailable' };
const brokerSyncResult = z.strictObject({ ok: z.literal(true), result: DeploymentTargetVariablesSyncResultV1Schema });
const brokerReadResult = z.strictObject({ ok: z.literal(true), result: DeploymentTargetVariablesReadResultV1Schema });

function refusal(error: string) {
    return { ok: false as const, error, errorCode: error, effectAttempted: false as const };
}

function variableAddress(serverId: string, loaded: AdmittedEnvironment, selected: SelectedTarget) {
    return {
        ...projectHostedDeploymentRoleAddressV1({ serverId, environmentId: loaded.row.id, environmentRevision: loaded.row.revision,
            targetLinkId: selected.link.id, targetLinkRevision: selected.link.revision, claim: selected.target.claim }),
        owned: selected.target.claim.ownedVariables ?? [],
    };
}

/** Relay only a job for the admitted Link and the live Saved Secret pin. */
async function admitVariableBrokerJob(tx: Tx, job: BrokerJobV1, accountId: string, authentication: DeploymentAuthentication,
    address: ReturnType<typeof variableAddress>, selected: SelectedTarget, actionId: typeof DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1 |
        typeof DEPLOYMENT_OBSERVATION_GET_ACTION_ID_V1, operationId?: string) {
    const press = job.press.request;
    if (press.actionId !== actionId || press.homeId !== address.serverId || press.requester.accountId !== accountId
        || press.requester.sessionId !== null || (operationId !== undefined && press.operationId !== operationId)) return brokerUnavailable;
    const parsed = DeploymentBrokerVariablesInputV1Schema.safeParse(job.input);
    if (!parsed.success) return brokerUnavailable;
    const signed = parsed.data;
    if (signed.target !== selected.target.target
        || !matchesDecodedJsonCanonicalSigningInput(signed.operands, address)) {
        return deploymentFailure('deployment_conflict');
    }
    const pin = await admitHostedDeploymentCredentialPinInTx(tx, accountId, selected.pin, authentication);
    if (pin && 'ok' in pin) return refusal(pin.error);
    if (pin?.custody !== 'broker' || pin.entryDigest !== signed.credentialEntryDigest) return brokerUnavailable;
    return { ok: true as const, signed };
}

async function prepareBrokerVariablesWrite(tx: Tx, input: Extract<Input, { broker: true }>, accountId: string,
    authentication: DeploymentAuthentication, loaded: AdmittedEnvironment,
    selected: SelectedTarget, previous: PriorContent, plain: boolean) {
    const job = input.brokerJob;
    if (!job?.sealedInput) return brokerUnavailable;
    const admitted = await admitVariableBrokerJob(tx, job, accountId, authentication,
        variableAddress(input.serverId, loaded, selected), selected, DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1, input.actionOperationId);
    if (!admitted.ok) return admitted;
    if (admitted.signed.role !== 'variables.sync') return brokerUnavailable;
    const { preparedArtifact, referencedSavedSecretRevisions, savedSecretEntries } = admitted.signed;
    if (!plain && savedSecretEntries.length !== 0) return brokerUnavailable;
    const capturesByRef = new Map(referencedSavedSecretRevisions.map(capture => [formatSharedSavedSecretRefV1(capture.resourceId), capture]));
    for (const entry of savedSecretEntries) {
        const captured = capturesByRef.get(entry.ref);
        if (!captured || captured.revision !== entry.resourceRevision) return deploymentFailure('deployment_conflict');
        const pinned = await readPinnedHostedDeploymentBrokerEntryDigestInTx(tx, accountId,
            { resourceId: captured.resourceId, resourceRevision: captured.revision }, authentication);
        if (!pinned.ok) return refusal(pinned.error);
        if (pinned.entryDigest !== entry.entryDigest) return brokerUnavailable;
    }
    const prepared = await readPlainDeploymentEnvironmentContentInTx(tx, accountId, loaded.admission.owner, preparedArtifact, true);
    if (!prepared.ok) return prepared;
    if (prepared.content) {
        const { bindings, ...definition } = prepared.content;
        if (!previous.content) return deploymentFailure('deployment_content_unavailable');
        const { bindings: previousBindings, ...previousDefinition } = previous.content;
        if (!isDeepStrictEqual(definition, previousDefinition)
            || !isDeepStrictEqual(bindings.filter(binding => binding.purpose !== 'variable'),
                previousBindings.filter(binding => binding.purpose !== 'variable'))
            || !matchesDeploymentBindingSavedSecretCapturesV1(captureDeploymentBindingSavedSecretRevisionsV1(bindings),
                referencedSavedSecretRevisions)) return deploymentFailure('deployment_conflict');
    }
    return { ok: true as const,
        putEnvironmentContent: async (_tx: Tx) => ({ ok: true as const, reference: preparedArtifact,
            candidate: prepared, referencedSavedSecretRevisions }),
        run: async () => {
            const result = await submitPrivateBrokerRequest(BROKER_JOBS_PATH_V1, job, brokerSyncResult, new AbortController().signal);
            return result.ok ? result.result : { ok: false as const, error: result.errorCode ?? result.error, errorCode: result.errorCode };
        } };
}

async function prepareHomeVariablesWrite(tx: Tx, input: Extract<Input, { variables: unknown }>, accountId: string,
    authentication: DeploymentAuthentication, loaded: AdmittedEnvironment, selected: SelectedTarget, previous: PriorContent) {
    if (!previous.content) return deploymentFailure('deployment_content_unavailable');
    const previousBindings = previous.content.bindings;
    const content = { ...previous.content,
        bindings: [...previousBindings.filter(binding => binding.purpose !== 'variable'), ...input.variables] };
    const { referencedSavedSecretRevisions, environmentId, actionOperationId } = input;
    if (!matchesDeploymentBindingSavedSecretCapturesV1(captureDeploymentBindingSavedSecretRevisionsV1(content.bindings),
        referencedSavedSecretRevisions)) return deploymentFailure('deployment_conflict');
    const credential = await readAdmittedHostedDeploymentCredentialInTx(tx, {
        requesterAccountId: accountId, bindingId: environmentId, jobId: actionOperationId,
    }, selected.pin);
    if (!credential.ok) return refusal(credential.error);
    const address = variableAddress(input.serverId, loaded, selected);
    const roleInput = { ...address, ...projectDeploymentTargetVariableChangesV1({
        owned: address.owned, desiredRevision: input.expectedRevision + 1, set: input.variables,
        useOurs: input.providerVariables?.useOurs ?? [], keepTheirs: input.providerVariables?.keepTheirs ?? [],
    }) };
    return { ok: true as const,
        putEnvironmentContent: async (settlement: Tx, failures: readonly { key: string; code: string }[]) => {
            const retainPrevious = readConflictedDeploymentVariableRemovalNamesV1(failures, roleInput.remove, content.bindings);
            const settledContent = { ...content, bindings: [...content.bindings,
                ...previousBindings.filter(binding => binding.purpose === 'variable' && retainPrevious.has(binding.name))] };
            const body = encodePlainArtifactStoredContent(createArtifactBodyEnvelopeV1(JSON.stringify(settledContent), previous.artifactOwner,
                deploymentContentSavedBy(accountId, authentication)));
            const stored = await updateDeploymentStoredContentInTx(settlement, accountId, loaded.admission, loaded.row,
                { expectedBodyVersion: loaded.row.contentBodyVersion!, body }, DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1,
                [], undefined, true);
            return stored.ok ? { ...stored, candidate: { ...previous, content: settledContent },
                referencedSavedSecretRevisions: retainPrevious.size
                    ? captureDeploymentBindingSavedSecretRevisionsV1(settledContent.bindings) : referencedSavedSecretRevisions,
            } : stored;
        },
        run: async () => {
            const variableSecrets = new Map(input.variableSecrets.map(secret => [JSON.stringify([secret.ref, secret.resourceRevision]), secret.value]));
            try {
                const target = selected.target.target;
                const http = createHostedDeploymentHttp(readPlatformDeploymentTarget(target), credential.value.secretValue, globalThis.fetch);
                return DeploymentTargetVariablesSyncResultV1Schema.parse(await runPlatformTargetRole(target, 'variables.sync', roleInput, {
                    http, now: Date.now, signal: new AbortController().signal,
                    secrets: { async readSavedSecret(ref: string, options?: { resourceRevision?: number }) {
                        const value = variableSecrets.get(JSON.stringify([ref, options?.resourceRevision]));
                        if (value === undefined) throw new PluginError({ code: 'secret_missing' });
                        return value;
                    } },
                }));
            } catch (error) {
                const code = isPluginError(error) ? error.code : 'outcome_unknown';
                return { ok: false as const, error: code, errorCode: code };
            }
        } };
}

export async function setHostedDeploymentVariables(accountId: string, authentication: DeploymentAuthentication,
    input: Input): Promise<DeploymentBindingsSetResultV1> {
    const useBroker = 'broker' in input;
    if (isPrivateDeploymentBrokerConfigured() !== useBroker) return useBroker ? brokerUnavailable : deploymentFailure('unsupported_action');
    const { environmentId, expectedRevision, targetLinkId, expectedTargetLinkRevision, actionOperationId } = input;
    const address = createHash('sha256').update(JSON.stringify([environmentId, actionOperationId])).digest('hex');
    const key = `${ACCOUNT_SCOPED_KV_RESERVED_PREFIX}deployment-hosted-variables/v1/${address}`;
    const isolationLevel = deploymentWriteIsolationLevel();
    const admitted = await inTx(async tx => {
        await lockDeploymentEnvironmentInTx(tx, environmentId);
        const loaded = await loadDeploymentEnvironmentInTx(tx, accountId, input.serverId, environmentId, authentication);
        if (!loaded.ok) return loaded;
        const { row, admission } = loaded;
        const refusal = refuseDeploymentEnvironmentChange(admission, row);
        if (refusal) return refusal;
        if (!canAdmitHostedDeployment(admission.owner, accountId, authentication)) return deploymentFailure('deployment_access_denied');
        const mode = await tx.account.findUnique({ where: { id: accountId }, select: { encryptionMode: true } });
        const plain = mode?.encryptionMode === 'plain';
        if (!useBroker && !plain) return deploymentFailure('unsupported_action');
        if (row.runtimeTargetLinkId !== targetLinkId) return deploymentFailure('deployment_conflict');
        const receipt = await tx.userKVStore.findUnique({ where: { accountId_key: { accountId, key } }, select: { value: true } });
        if (receipt) return { ok: 'settled' as const, settled: receipt.value ? DeploymentBindingsSetResultV1Schema.parse(decodeAccountScopedKvJson(receipt.value)) : unknownOutcome };
        if (row.revision !== expectedRevision) {
            return deploymentFailure('deployment_conflict');
        }
        const selected = await readVariableTargetInTx(tx, accountId, loaded, targetLinkId, 'variables.sync');
        if (!selected.ok) return selected;
        if (selected.link.revision !== expectedTargetLinkRevision) return deploymentFailure('deployment_conflict');
        const previous = await readPlainDeploymentEnvironmentContentInTx(tx, accountId, admission.owner, row);
        if (!previous.ok) return previous;
        const prepared = useBroker
            ? await prepareBrokerVariablesWrite(tx, input, accountId, authentication, loaded, selected, previous, plain)
            : await prepareHomeVariablesWrite(tx, input, accountId, authentication, loaded, selected, previous);
        if (!prepared.ok) return prepared;
        const version = await writeReceipt(tx, accountId, key, -1, unknownOutcome);
        return { ok: true as const, loaded, selected, previous, prepared, version };
    }, { isolationLevel });
    if (admitted.ok === 'settled') return admitted.settled;
    if (!admitted.ok) return admitted;
    const { loaded, selected: { link, target }, previous, prepared, version } = admitted;
    const { claim } = target;
    const result = await prepared.run();
    const settleFailure = async (failure: Extract<DeploymentBindingsSetResultV1, { ok: false }>) => {
        await inTx(tx => writeReceipt(tx, accountId, key, version, failure), { isolationLevel }).catch(() => undefined);
        return failure;
    };
    if ('ok' in result) return settleFailure(result);
    const custodyRefusal = result.failures.find(failure => isDeploymentVariableCustodyRefusalV1(failure.code));
    if (custodyRefusal) return settleFailure({ ok: false, error: custodyRefusal.code, errorCode: custodyRefusal.code,
        details: { key: custodyRefusal.key }, effectAttempted: false });
    return await inTx(async tx => {
        await lockDeploymentEnvironmentInTx(tx, environmentId);
        const row = await tx.deploymentEnvironment.findFirst({ where: { id: environmentId, revision: expectedRevision, deletedAt: null }, select: { id: true } });
        if (!row) throw new Error('Environment advanced before variables settled');
        const environmentContent = await prepared.putEnvironmentContent(tx, result.failures);
        if (!environmentContent.ok) throw new Error('Environment artifact refused variables settlement');
        const nextClaim = { ...claim, ownedVariables: result.owned };
        const linkContent = await createHostedDeploymentStoredContentInTx(tx, accountId, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1,
            nextClaim, 'Deployment target', environmentId);
        const saved = await setDeploymentEnvironmentBindingsForAdmittedEnvironmentInTx(tx, accountId, {
            environmentId, serverId: input.serverId, expectedRevision, ...environmentContent.reference,
            referencedSavedSecretRevisions: environmentContent.referencedSavedSecretRevisions, grants: [],
            targetLinkContent: { targetLinkId, expectedTargetLinkRevision, ...linkContent },
        }, loaded, authentication, undefined, undefined, {
            previousContent: previous, candidateContent: environmentContent.candidate, runtimeLink: link,
            hostedTargetContent: { previous: claim, candidate: nextClaim },
        });
        if (!saved.ok) throw new Error('Environment refused variables settlement');
        const settled = { ...saved, targetLinkRevision: link.revision + 1, preparedArtifact: environmentContent.reference,
            providerVariables: projectDeploymentTargetVariableSettlementV1(result, true) };
        await writeReceipt(tx, accountId, key, version, settled);
        return settled;
    }, { isolationLevel }).catch(() => {
        // The provider may have written before local settlement refused. The consumed receipt remains uncertain.
        return unknownOutcome;
    });
}

type AdmittedEnvironment = Extract<Awaited<ReturnType<typeof loadDeploymentEnvironmentInTx>>, { ok: true }>;

async function readVariableTargetInTx(tx: Tx, accountId: string, loaded: AdmittedEnvironment,
    targetLinkId: string, role: 'variables.read' | 'variables.sync') {
    const { row } = loaded;
    if (row.controllerMachineId !== null || row.runtimeTargetLinkId !== targetLinkId) return deploymentFailure('deployment_conflict');
    const link = await tx.deploymentTargetLink.findFirst({ where: { id: targetLinkId, environmentId: row.id,
        deletedAt: null, detachedAt: null, sourceKind: 'plugin' }, include: { machines: { orderBy: { position: 'asc' } } } });
    if (!link) return deploymentFailure('deployment_conflict');
    const target = await readHostedDeploymentGitTargetInTx(tx, accountId, loaded, link);
    if (!target.ok) return target;
    if (target.principal.target.kind !== 'hosted' || !await platformTargetSupportsRole(target.target, role)) {
        return deploymentFailure('unsupported_action');
    }
    return { ok: true as const, link, target, pin: target.principal.target.hostedCredential };
}

export async function readHostedDeploymentVariables(accountId: string, authentication: DeploymentAuthentication,
    address: Pick<Input, 'serverId' | 'environmentId' | 'targetLinkId'> & { brokerJob?: BrokerJobV1 }, signal: AbortSignal) {
    const { serverId, environmentId, targetLinkId, brokerJob } = address;
    if (isPrivateDeploymentBrokerConfigured() !== Boolean(brokerJob)) {
        return brokerJob ? brokerUnavailable : deploymentFailure('unsupported_action');
    }
    const admitted = await inTx(async tx => {
        const loaded = await loadDeploymentEnvironmentInTx(tx, accountId, serverId, environmentId, authentication);
        if (!loaded.ok) return loaded;
        if (!canAdmitHostedDeployment(loaded.admission.owner, accountId, authentication)) return deploymentFailure('deployment_access_denied');
        const selected = await readVariableTargetInTx(tx, accountId, loaded, targetLinkId, 'variables.read');
        if (!selected.ok) return selected;
        const operands = variableAddress(serverId, loaded, selected);
        if (brokerJob) {
            const broker = await admitVariableBrokerJob(tx, brokerJob, accountId, authentication, operands,
                selected, DEPLOYMENT_OBSERVATION_GET_ACTION_ID_V1);
            if (!broker.ok) return broker;
            if (broker.signed.role !== 'variables.read' || brokerJob.sealedInput) return brokerUnavailable;
            return { ...selected, loaded, read: () => submitPrivateBrokerRequest(BROKER_JOBS_PATH_V1, brokerJob, brokerReadResult, signal) };
        }
        const credential = await readAdmittedHostedDeploymentCredentialInTx(tx, {
            requesterAccountId: accountId, bindingId: environmentId, jobId: randomUUID(),
        }, selected.pin);
        if (!credential.ok) return { ok: false as const, error: credential.error, errorCode: credential.error, effectAttempted: false as const };
        return { ...selected, loaded, read: async () => {
            const http = createHostedDeploymentHttp(readPlatformDeploymentTarget(selected.target.target), credential.value.secretValue, globalThis.fetch);
            const result = await runPlatformTargetRole(selected.target.target, 'variables.read', operands, { http, signal, now: Date.now });
            return { ok: true as const, result: DeploymentTargetVariablesReadResultV1Schema.parse(result) };
        } };
    });
    if (!admitted.ok) return admitted;
    const { loaded, link, target } = admitted;
    try {
        const read = await admitted.read();
        if (!read.ok) return { ok: false as const, error: read.errorCode ?? read.error, errorCode: read.errorCode };
        return DeploymentObservationGetResultV1Schema.parse({ ok: true,
            environment: projectDeploymentEnvironmentHeader(loaded.row, serverId, loaded.admission), targetLink: projectDeploymentTargetHeader(link),
            credentialPrincipal: target.principal, providerVariables: read.result,
        });
    } catch (error) {
        const code = isPluginError(error) ? error.code : 'deployment_unavailable';
        return { ok: false as const, error: code, errorCode: code };
    }
}
