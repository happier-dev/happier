import { createHash } from 'node:crypto';
import type { DeploymentReferenceAddressV1, DeploymentReferenceFactV1 } from '@happier-dev/protocol/deployments/deploymentReadsV1';
import { environmentSecretBindingIdentityV1 } from '@happier-dev/protocol/deployments/storedAppInputV1';

function referenceAddressesByBinding(addresses: readonly DeploymentReferenceAddressV1[]) {
    const result = new Map<string, { reference: DeploymentReferenceAddressV1; digest: string | null }>();
    for (const reference of addresses) {
        const key = JSON.stringify([reference.machineId, reference.installationId,
            environmentSecretBindingIdentityV1({ purpose: 'variable', phase: reference.phase, name: reference.name }),
            reference.source.environmentId, reference.source.export, reference.source.via, reference.source.component]);
        const digest = createHash('sha256').update(reference.address).digest('hex');
        const previous = result.get(key);
        result.set(key, { reference, digest: !previous || previous.digest === digest ? digest : null });
    }
    return result;
}

/** Separate binding identity from the observed address version. Only facts leave the caller. */
export function compareDeploymentReferenceAddressesForHost(
    subjects: readonly DeploymentReferenceAddressV1[],
    observations: readonly DeploymentReferenceAddressV1[],
): Array<DeploymentReferenceFactV1 & Pick<DeploymentReferenceAddressV1, 'route'>> {
    const observed = referenceAddressesByBinding(observations);
    return [...referenceAddressesByBinding(subjects)].map(([key, { reference, digest }]) => {
        const current = observed.get(key);
        const status = !digest || !current?.digest ? 'unknown'
            : digest === current.digest ? 'unchanged' : 'redeploy_required';
        return { name: reference.name, phase: reference.phase, status,
            ...(reference.route ? { route: reference.route } : {}) };
    });
}
