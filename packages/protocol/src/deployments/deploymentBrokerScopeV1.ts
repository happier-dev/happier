import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { ScmHostingRepositoryIdentityV1Schema } from '../scm/hostingRepositoryIdentity.js';
import { DeploymentTargetProviderEnvironmentV1Schema } from '../plugins/contributions/deploymentTargetRolesV1.js';
import { DeploymentIdentifierV1Schema, DeploymentRevisionV1Schema, isPrivateBrokerCredentialResourceId } from './deploymentIdentifiersV1.js';

export const PrivateBrokerCredentialBindingV1Schema = lazyZodSchema(() => z.strictObject({
    brokerId: DeploymentIdentifierV1Schema, homeId: DeploymentIdentifierV1Schema, accountId: DeploymentIdentifierV1Schema,
    tenantId: DeploymentIdentifierV1Schema, projectId: DeploymentIdentifierV1Schema,
    resourceId: DeploymentIdentifierV1Schema.check(z.refine(isPrivateBrokerCredentialResourceId)), resourceRevision: DeploymentRevisionV1Schema,
}));

export const PrivateBrokerTargetPinV1Schema = lazyZodSchema(() => z.strictObject({
    projectSourceId: DeploymentIdentifierV1Schema, sourceRevision: DeploymentRevisionV1Schema,
    providerAccountId: DeploymentIdentifierV1Schema, providerProjectId: DeploymentIdentifierV1Schema,
    repository: ScmHostingRepositoryIdentityV1Schema, providerEnvironment: DeploymentTargetProviderEnvironmentV1Schema,
}));
