import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import type { FastifyReply } from 'fastify';
import type { HomeConnectionDescriptorV1 } from '@happier-dev/protocol/auth/accountDirectory';
import { ManagedHostedSshEventV1Schema, type ManagedEnrollmentFullCorrelationV1,
    type ManagedHostedSshEventV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { isManagedOpaquePresetMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { isPluginError } from '@happier-dev/cli-common/plugins/errors';
import { resolveHomeTargetFromDescriptor } from '@happier-dev/cli-common/homeTarget';
import { hasRemoteHomeApplicationCarrier } from '@happier-dev/cli-common/homeEnrollment';
import { resolveExecutableCommand } from '@happier-dev/cli-common/process';
import { readManagedBootstrapCredential, ManagedMachineControllerError } from '@happier-dev/cli-common/machines/managed';
import { createAsyncGeneratorFromEventProducer } from '@happier-dev/cli-common/systemTasks';
import { runManagedMachineEnrollment, SystemTaskExecutionError } from '@happier-dev/cli-common/systemTasks/nativeRemoteSshBootstrap';
import type { PublicReleaseRingLabel } from '@happier-dev/release-runtime/releaseRings';
import { listSavedSecretResourceMaterialsForAccountInTx, readOwnedHomeCloudCredentialSecretValuesInTx }
    from '@/app/account/savedSecrets/savedSecretResourceService';
import { acquireHostedQualifiedCredential } from '@/app/account/connectedAccounts/hostedQualifiedConnectedAccount';
import { reportManagedAcquire } from '@/app/machines/managed/managedMutations';
import { ManagedMachineError, type StoredManagedMachine, projectManagedMachine, readManagedAdmissionState,
    readManagedEnrollmentAccountId } from '@/app/machines/managed/managedRows';
import { inReadSnapshot } from '@/storage/inTx';
import { createHostedMachineMaterializer, hostedMachineProvisionerTargets,
    readHostedMachineNetworkPolicy, readHostedMachineProvisionerTargetKey } from './hostedMachineProvisionerTargets';
import { resolveHostedManagedSshBootstrap } from './hostedMachineProviderEffectHost';
import { createHostedManagedSshTask } from './hostedManagedSshEnrollment';

export async function admitHostedManagedSsh(input: Readonly<{
    row: StoredManagedMachine;
    requester: string;
    requestId: string;
    descriptor: HomeConnectionDescriptorV1 | undefined;
    signal?: AbortSignal;
}>) {
    const { row, requester, descriptor } = input;
    if (row.custodianAccountId !== requester || readManagedEnrollmentAccountId(row) !== requester
        || row.controllerMachineId !== null || row.admittedActionRequestId !== input.requestId
        || row.creationState !== 'active' || row.desired === 'delete'
        || readManagedAdmissionState(row.admittedInput).computeInput?.selection.kind !== 'one-off') {
        throw new ManagedMachineError('permission_denied');
    }
    if (!descriptor || row.homeId !== descriptor.homeServerIdentityId || !hasRemoteHomeApplicationCarrier(descriptor)
        || !resolveExecutableCommand('ssh') || !resolveExecutableCommand('ssh-keyscan')) {
        throw new ManagedMachineError('controller_unavailable');
    }
    const machine = projectManagedMachine(row);
    if (isManagedOpaquePresetMachineV1(machine) || machine.preset || (machine.enrollmentIdentity?.kind === 'dedicatedDaemonUser'
        && machine.enrollmentIdentity.adminAccessAtCreation === 'ask')) {
        throw new ManagedMachineError('enrollment_attendance_required');
    }
    const identity = machine.launch.provider;
    const key = readHostedMachineProvisionerTargetKey(identity.pluginId, identity.localId);
    const target = key === null ? undefined : hostedMachineProvisionerTargets[key];
    if (!target || target.transport !== 'ssh') throw new ManagedMachineError('provider_unavailable');
    const provider = await target.load();
    const selection = machine.launch.credentials?.find(item => item.purpose.purpose === target.purpose
        && sameStrictJsonValue(item.purpose.consumer, identity));
    if (!selection || !('account' in selection) || selection.account.service.pluginId !== identity.pluginId
        || selection.account.service.localId !== provider.ACCOUNT_ID) {
        throw new ManagedMachineError('credential_unavailable');
    }
    const credential = await acquireHostedQualifiedCredential({
        ownerAccountId: requester, ref: selection.account, jobId: input.requestId,
        refreshOwnerId: `hosted-growth:${input.requestId}`, signal: input.signal,
        readReferencedSecrets: references => inReadSnapshot(tx =>
            readOwnedHomeCloudCredentialSecretValuesInTx(tx, { ownerAccountId: requester, references }), { signal: input.signal }),
        async materialize({ authenticationModeId, credentialValues }) {
            if (authenticationModeId === 'token' && credentialValues.token) {
                return credentialValues.token;
            }
            throw new ManagedMachineError('credential_unavailable');
        },
        async refresh() {
            throw new ManagedMachineError('credential_unavailable');
        },
    });
    if (!credential.ok) throw new ManagedMachineError(credential.error === 'secret_requires_home_managed_storage'
        ? 'account_mode_mismatch' : 'credential_unavailable');
    return { machine, provider, target, credential, account: selection.account, requester,
        homeTarget: resolveHomeTargetFromDescriptor({ descriptor, authority: 'current_connection' }) };
}

export function streamHostedManagedSsh(reply: FastifyReply, admitted: Awaited<ReturnType<typeof admitHostedManagedSsh>>,
    correlation: ManagedEnrollmentFullCorrelationV1, channel: PublicReleaseRingLabel) {
    const abort = new AbortController();
    const closed = () => abort.abort();
    reply.raw.once('close', closed);
    const events = createAsyncGeneratorFromEventProducer<ManagedHostedSshEventV1, void>(async emit => {
        try {
            const { signal } = abort;
            const { machine, requester, provider, target, account } = admitted;
            const credentialRef = machine.bootstrapCredentialRef;
            if (machine.resource?.origin !== 'created' || credentialRef?.kind !== 'shared_resource') {
                throw new ManagedMachineError('credential_unavailable');
            }
            const [secret] = await inReadSnapshot(tx =>
                listSavedSecretResourceMaterialsForAccountInTx(tx, requester, undefined, [credentialRef.resourceId]));
            if (!secret || !('storedContent' in secret) || secret.ownerAccountId !== requester || secret.encryptionMode !== 'plain'
                || (credentialRef.resourceRevision !== undefined && secret.revision !== credentialRef.resourceRevision)
                || secret.storedContent?.t !== 'plain' || secret.storedContent.v.v !== 1) {
                throw new ManagedMachineError('credential_unavailable');
            }
            const credential = readManagedBootstrapCredential(secret.storedContent.v.value);
            if (!credential.guestHostPublicKey) throw new ManagedMachineError('credential_unavailable');
            const { carrier } = await resolveHostedManagedSshBootstrap({
                ...readHostedMachineNetworkPolicy(target, provider.PLUGIN),
                plugin: provider.PLUGIN, pluginId: provider.PLUGIN.manifest.id, localId: target.localId,
                bindMaterializer: context => createHostedMachineMaterializer(target, provider, admitted.credential.value, context,
                    { resourceId: account.accountId, resourceRevision: admitted.credential.credentialRevision }),
                signal, fetch: globalThis.fetch, resource: correlation.resource, credentialRef,
                guestHostPublicKey: credential.guestHostPublicKey,
            });
            const result = await runManagedMachineEnrollment({
                correlation, homeCorrelation: correlation, target: admitted.homeTarget, carrier,
                channel, signal, guestHostPublicKey: credential.guestHostPublicKey,
            }, {
                readCurrentManagedRow: async () => machine,
                createPromptId: randomUUID,
                approveLocalAuthRequest: async () => { throw new SystemTaskExecutionError('admission_unavailable', 'Admitted Browser approval is required.'); },
                async approveAdmittedEnrollmentRequest({ publicKey, homeServerIdentityId, pairing, supportsTokenOnly }) {
                    emit(ManagedHostedSshEventV1Schema.parse({ kind: 'pairing', publicKey, homeServerIdentityId, pairing,
                        ...(supportsTokenOnly === undefined ? {} : { supportsTokenOnly }) }));
                },
                runTask: async () => { throw new SystemTaskExecutionError('provider_unavailable', 'Hosted SSH requires its retained SSH task.'); },
                runSshTask: createHostedManagedSshTask({
                    channel, signal, privateKey: credential.bootstrapPrivateKey,
                    async onInstalled() {
                        if (!machine.bootstrapInstalled) {
                            await reportManagedAcquire({ homeId: correlation.homeId, managedId: correlation.managedId,
                                requestId: correlation.requestId, expectedIntentRevision: correlation.expectedIntentRevision,
                                result: { kind: 'bound', resource: correlation.resource }, bootstrapInstalled: true }, { requestAuthority: 'creation' });
                        }
                    },
                }),
            });
            emit({ kind: 'complete', machineId: result.machineId });
        } catch (error) {
            const code = error instanceof ManagedMachineError || error instanceof ManagedMachineControllerError
                || error instanceof SystemTaskExecutionError || isPluginError(error) ? error.code : abort.signal.aborted ? 'cancelled' : 'failed';
            emit({ kind: 'refused', code });
        } finally {
            reply.raw.removeListener('close', closed);
        }
    });
    const stream = Readable.from((async function* () {
        for await (const event of events) yield `${JSON.stringify(event)}\n`;
    })());
    stream.once('close', closed);
    return stream;
}
