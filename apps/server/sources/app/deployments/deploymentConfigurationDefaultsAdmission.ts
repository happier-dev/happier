import { isDeploymentEnvironmentUpdateNativeAdmissionV1, type ExternalActionExecutionAuthorizationBindingV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { DEPLOYMENT_ENVIRONMENT_UPDATE_ACTION_ID_V1, isDeploymentDomainAddActionIdV1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { isDeploymentDomainNativeAdmissionV1 } from '@happier-dev/protocol/deployments/deploymentCandidatePublicationV1';

/**
 * Which admitted request may read its Project's saved defaults, and for which first setup.
 * An Environment preview names them itself. Adding a first Domain also sets up its health check, which starts with the saved alert channels.
 */
export function readDeploymentConfigurationDefaultsAdmission(binding: ExternalActionExecutionAuthorizationBindingV1) {
    const native = binding.deploymentNativeAdmission;
    if (binding.actionId === DEPLOYMENT_ENVIRONMENT_UPDATE_ACTION_ID_V1) {
        return isDeploymentEnvironmentUpdateNativeAdmissionV1(native) && native.defaultsFor !== undefined
            ? { root: 'environment' as const, environmentId: native.environmentId, defaultsFor: native.defaultsFor } : null;
    }
    // Only a Domain the requester wrote: a maintenance continuation or a temporary address sets up no first check.
    return isDeploymentDomainAddActionIdV1(binding.actionId) && isDeploymentDomainNativeAdmissionV1(native)
        && native.actionId === binding.actionId && native.environmentId === binding.environmentId
        && native.authoredMetadataDigest !== undefined && !native.maintenanceSource && !native.temporaryOriginMachineId
        ? { root: 'domain' as const, environmentId: native.environmentId, defaultsFor: 'alerts' as const } : null;
}
