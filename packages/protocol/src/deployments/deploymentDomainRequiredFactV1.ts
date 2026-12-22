import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { deploymentDomainCaddyRequiredFactsV1 } from './deploymentDomainCaddyFailureV1.js';
import { DeploymentFailureRecoveryV1Schema } from './deploymentFailureFactsV1.js';

export const DeploymentDomainNativeRequiredFactV1Schema = lazyZodSchema(() => z.union([z.enum([
    'nativeExecutionResult', 'networkExposure',
    'reachabilityPosture', 'cloudflarePreparation', 'activeDomainMembers', 'domainIngress',
    'memberCaddyObservation', 'privateCaddyListener', 'sharedTunnelOrigin',
    'edgeCaddyMachine', 'publicCaddyObservation', 'publicCaddyListener', ...deploymentDomainCaddyRequiredFactsV1,
]), DeploymentFailureRecoveryV1Schema.shape.requiredFact]));
