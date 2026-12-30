import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { HOSTED_BOOTSTRAP_LOGIN_RETIREMENT, ManagedOpaqueMachineSetupStateV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { resolvePublicReleaseRingLabelForId } from '@happier-dev/release-runtime/releaseRings';
import { openHostedPresetSnapshot } from '@/app/machines/managed/hostedMachineCleanup';
import { readHostedCredentialRef } from '@/app/machines/managed/managedMachineProjection';
import { settleHostedBootstrapLoginRetirement } from '@/app/machines/managed/machineSetup';
import { ManagedMachineError, type StoredManagedMachine } from '@/app/machines/managed/managedRows';
import { readServerGuestCliIdentity } from '@/app/runtime/serverRelease';
import { openHostedProvider, openHostedServerSsh } from './hostedMachineProviderEffectHost';
import { createHostedMachineMaterializer } from './hostedMachineProvisionerTargets';
import { deriveHostedServerSshKeys } from './hostedServerSshKeys';

// The provisioner installs one bare key. Its type and blob come from the selected, pinned login pair.
const REMOVE_BOOTSTRAP_LOGIN = `set -eu
read -r type key comment
file="$HOME/.ssh/authorized_keys"
test -e "$file" || exit 0
tmp=$(mktemp "$file.XXXXXX")
trap 'rm -f -- "$tmp"' EXIT
awk -v type="$type" -v key="$key" '$1 != type || $2 != key' "$file" > "$tmp"
mv -f -- "$tmp" "$file"
`;

type RetirementRow = Pick<StoredManagedMachine, 'id' | 'homeId' | 'custodianAccountId' | 'admittedActionRequestId' |
    'admittedInput' | 'launch' | 'presetId' | 'bootstrapCredentialRef' | 'machineSetup' | 'enrolledMachineId'>;

/** Called after an authenticated daemon report. A failure is visible on the machine and does not settle its Run. */
export async function retireHostedBootstrapLogin(input: Readonly<{
    row: RetirementRow; retryFailed: boolean; signal: AbortSignal; fetch: typeof fetch;
}>): Promise<void> {
    const { row, signal } = input;
    const { enrolledMachineId } = row;
    const setup = ManagedOpaqueMachineSetupStateV1Schema.safeParse(row.machineSetup);
    if (!enrolledMachineId || !setup.success || setup.data.operation?.operationId !== HOSTED_BOOTSTRAP_LOGIN_RETIREMENT
        || (setup.data.state !== 'pending' && !(input.retryFailed && setup.data.state === 'failed'))) return;

    let errorCode: string | undefined;
    try {
        signal.throwIfAborted();
        const opened = (await openHostedPresetSnapshot(row))?.opened;
        const credentialRef = readHostedCredentialRef(row);
        if (!opened?.launch || opened.nativeResult?.kind !== 'bound' || credentialRef?.kind !== 'saved_secret') {
            throw new ManagedMachineError('provider_unavailable');
        }
        const { target, provider, policy, credential, account } = await openHostedProvider({
            managedId: row.id, requesterAccountId: row.custodianAccountId, requestId: row.admittedActionRequestId,
            ...opened.launch.provider, credentialRef, made: true,
        });
        const ssh = await openHostedServerSsh({
            plugin: provider.PLUGIN, pluginId: provider.PLUGIN.manifest.id, localId: target.localId,
            ...policy, fetch: input.fetch, signal, resource: opened.nativeResult.resource,
            credentialRef: { kind: 'shared_resource', resourceId: credentialRef.resourceId, resourceRevision: credentialRef.resourceRevision },
            keys: deriveHostedServerSshKeys(process.env, row.id),
            channel: resolvePublicReleaseRingLabelForId(readServerGuestCliIdentity().channel),
            bindMaterializer: context => createHostedMachineMaterializer(target, provider, credential, context, account),
        });
        try {
            if (!ssh.publicKey) throw new ManagedMachineError('credential_unavailable');
            const removed = await ssh.transport.exec({ command: REMOVE_BOOTSTRAP_LOGIN, input: `${ssh.publicKey}\n`, signal });
            if (removed.status !== 0) throw new ManagedMachineError('provider_unavailable');
        } finally {
            await ssh.close();
        }
    } catch (error) {
        if (signal.aborted) return;
        errorCode = readActionErrorCodeV1(error) ?? 'provider_unavailable';
    }
    if (setup.data.state === 'failed' && setup.data.errorCode === errorCode) return;
    await settleHostedBootstrapLoginRetirement({ homeId: row.homeId, managedId: row.id, enrolledMachineId, previous: row.machineSetup, errorCode });
}
