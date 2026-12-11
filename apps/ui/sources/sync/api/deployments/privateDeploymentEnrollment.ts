import { DeploymentBrokerEnrollmentPackageV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';

import { serverAccountScopedResourceKey, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createPersistentUiState } from '@/sync/domains/state/persistentUiState';

// Only the independently imported public enrollment package is retained.
export const privateDeploymentEnrollments = createPersistentUiState('private-vercel-enrollment-v1', value => {
    const parsed = DeploymentBrokerEnrollmentPackageV1Schema.safeParse(value);
    return parsed.success ? parsed.data : null;
});

export function privateDeploymentEnrollmentKey(lifetime: ServerAccountScopeLifetime, projectSourceId: string): string {
    return serverAccountScopedResourceKey(lifetime.scope, projectSourceId);
}
