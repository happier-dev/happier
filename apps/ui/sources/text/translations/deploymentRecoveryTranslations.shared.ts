import type { DeploymentRecoveryNamedSentenceV1, DeploymentRecoverySentenceIdV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import { fillTranslation } from './fillTranslation';

type DeploymentRecoveryCopyId = DeploymentRecoverySentenceIdV1 | DeploymentRecoveryNamedSentenceV1['id'];

/** Every sentence the Protocol's recovery owner can say; a new one there does not compile here without its words. */
export type DeploymentRecoveryCopy = Readonly<{
    /** What "{subject}" says in the image sentences, with and without the image's own name. */
    imageNamed: string;
    imageUnnamed: string;
    registrySignIn: string;
    registrySecretFormat: string;
    folderFilesOnlyOn: string;
    /** The key refusal on somebody else's computer, where only its owner can restart Happier. */
    installationKeyUnboundGuest: string;
    /** Who that is when the owner has no display name. */
    installationKeyUnboundOwner: string;
    backupBusy: string;
    backupBusyUnnamed: string;
    remedy: Readonly<Record<DeploymentRecoveryCopyId, string>>;
    action: Readonly<Record<DeploymentRecoveryCopyId, string>>;
}>;

export function createDeploymentRecoveryTranslations(copy: DeploymentRecoveryCopy) {
    const named = fillTranslation<{ image: string; service: string }>(copy.imageNamed);
    const unnamed = fillTranslation<{ service: string }>(copy.imageUnnamed);
    const image = (sentence: string) => ({ image: name, service }: { image?: string; service: string }) =>
        fillTranslation<{ subject: string }>(sentence)({ subject: name ? named({ image: name, service }) : unnamed({ service }) });
    const { remedy } = copy;
    return {
        deploymentRecovery: {
            registrySignIn: fillTranslation<{ host: string }>(copy.registrySignIn),
            registrySecretFormat: copy.registrySecretFormat,
            folderFilesOnlyOn: fillTranslation<{ machine: string }>(copy.folderFilesOnlyOn),
            installationKeyUnboundGuest: ({ owner }: { owner: string | null }) =>
                fillTranslation<{ owner: string }>(copy.installationKeyUnboundGuest)({ owner: owner ?? copy.installationKeyUnboundOwner }),
            backupBusy: fillTranslation<{ operation: string }>(copy.backupBusy),
            backupBusyUnnamed: copy.backupBusyUnnamed,
            remedy: {
                ...remedy,
                docker_socket_access_denied_at: fillTranslation<{ endpoint: string }>(remedy.docker_socket_access_denied_at),
                clone_provider_unsupported: fillTranslation<{ provider: string }>(remedy.clone_provider_unsupported),
                source_file_missing: fillTranslation<{ path: string }>(remedy.source_file_missing),
                source_file_unreadable: fillTranslation<{ path: string }>(remedy.source_file_unreadable),
                image_not_found: image(remedy.image_not_found),
                image_pull_denied: image(remedy.image_pull_denied),
                image_network_unavailable: image(remedy.image_network_unavailable),
                image_command_failed: image(remedy.image_command_failed),
                service_exited: fillTranslation<{ service: string; exitStatus: number }>(remedy.service_exited),
                backup_service_not_running: fillTranslation<{ service: string }>(remedy.backup_service_not_running),
                service_not_stopped_named: fillTranslation<{ service: string }>(remedy.service_not_stopped_named),
                service_exited_variable_missing: fillTranslation<{ service: string; exitStatus: number; variable: string }>(remedy.service_exited_variable_missing),
                folder_source_on_machine: fillTranslation<{ machine: string }>(remedy.folder_source_on_machine),
                installation_key_unbound_on: fillTranslation<{ machine: string }>(remedy.installation_key_unbound_on),
                secret_recipient_review_required_of: fillTranslation<{ person: string }>(remedy.secret_recipient_review_required_of),
                environment_repository_changed: fillTranslation<{ repository: string }>(remedy.environment_repository_changed),
                domain_admin_access_on_machine: fillTranslation<{ machine: string }>(remedy.domain_admin_access_on_machine),
            },
            action: copy.action,
        },
    } as const;
}
