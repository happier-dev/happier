export {
    isPlatformDeploymentTargetKey, platformTargetSupportsRole, readPlatformDeploymentContributionKey,
    readPlatformDeploymentTarget, readPlatformDeploymentTargetKey, runPlatformTargetRole,
    type PlatformDeploymentTarget, type PlatformDeploymentTargetKey,
    type PlatformTargetRole, type PlatformTargetRoleIo,
} from './targetRole.js';
export { bindPlatformDeploymentReceipt, readPlatformDeploymentProgress } from './receipt.js';
export { projectPrivateBrokerVercelInspection, runPrivateBrokerDeploymentEffect } from './privateBrokerVercel.js';
