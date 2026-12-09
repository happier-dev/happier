import { environmentSecretBindingIdentityV1, type DeploymentEnvironmentHeaderV1, type EnvironmentSecretBindingV1 } from '@happier-dev/deployments/contracts/v1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';

export type EnvironmentSecretBindingProjectionV1 = Readonly<{
    identity: string;
    /** The canonical binding contains refs or deliberately public values, never secret bodies. */
    binding: EnvironmentSecretBindingV1;
    hasPhaseControl: boolean;
    masked: boolean;
    bakedIntoImage: boolean;
    /** Linking delivers secret material to Machine controllers, not just the configuring person. */
    secretDisclosure: Readonly<{ kind: 'environmentMachines' } | { kind: 'teamEnvironmentMachines'; teamId: string }> | null;
}>;

function sameSecretDisclosure(
    left: EnvironmentSecretBindingProjectionV1['secretDisclosure'],
    right: EnvironmentSecretBindingProjectionV1['secretDisclosure'],
): boolean {
    if (left === right) return true;
    if (left === null || right === null || left.kind !== right.kind) return false;
    return left.kind !== 'teamEnvironmentMachines' || (right.kind === 'teamEnvironmentMachines' && left.teamId === right.teamId);
}

/** Purpose-row projection at its producer; equal echoes retain keyed row identities. */
export function projectEnvironmentSecretBindingsV1(
    bindings: readonly EnvironmentSecretBindingV1[],
    previous: readonly EnvironmentSecretBindingProjectionV1[] = [],
    environmentOwner?: DeploymentEnvironmentHeaderV1['owner'],
): readonly EnvironmentSecretBindingProjectionV1[] {
    const byIdentity = new Map(previous.map(row => [row.identity, row]));
    const machineDisclosure: NonNullable<EnvironmentSecretBindingProjectionV1['secretDisclosure']> = environmentOwner?.kind === 'team'
        ? { kind: 'teamEnvironmentMachines', teamId: environmentOwner.teamId } : { kind: 'environmentMachines' };
    const next = bindings.map(binding => {
        const identity = environmentSecretBindingIdentityV1(binding);
        const retained = byIdentity.get(identity);
        const secretDisclosure = binding.source.kind === 'secret' ? machineDisclosure : null;
        if (retained && sameSecretDisclosure(retained.secretDisclosure, secretDisclosure)
            && sameStrictJsonValue(retained.binding, binding)) return retained;
        return { identity, binding, hasPhaseControl: binding.purpose === 'variable',
            masked: binding.source.kind === 'secret',
            secretDisclosure,
            bakedIntoImage: binding.purpose === 'variable' && binding.phase === 'build' && binding.source.kind !== 'secret' };
    });
    return next.length === previous.length && next.every((row, index) => row === previous[index]) ? previous : next;
}
