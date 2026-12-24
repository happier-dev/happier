import type { MachineRecipeStepV1 } from '@happier-dev/protocol/machines/setup/machineRecipeV1';

/** Shared declaration; Software binds the existing daemon username target fact. */
export function createDockerMembershipStep<T extends string | { kind: 'targetFact'; fact: 'daemon.username' }>(daemonUsername: T): {
    id: 'docker-membership'; kind: 'group'; name: 'docker'; members: T[];
    review: NonNullable<Extract<MachineRecipeStepV1, { kind: 'group' }>['review']>;
} {
    return { id: 'docker-membership', kind: 'group', name: 'docker', members: [daemonUsername],
        review: { title: { key: 'bundledPlugins.shared.dockerAdministratorAccess', fallback: 'Docker administrator access' },
            description: { key: 'bundledPlugins.shared.dockerGroupMembershipGivesTheHappierDaemon', fallback: 'Docker group membership gives the Happier daemon root-equivalent administrator power. Happier must restart to pick up new membership. On supported Linux installations, Software Apply restarts Happier after the operation completes.' } } };
}
