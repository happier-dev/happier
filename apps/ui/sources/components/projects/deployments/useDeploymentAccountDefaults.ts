import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useScopedAccountSettingObservation } from '@/sync/ops/account/useScopedAccountSettingObservation';

export function useDeploymentAccountDefaults(lifetime: ServerAccountScopeLifetime | null) {
    const { value: preferences, ...read } = useScopedAccountSettingObservation(lifetime, 'deploymentDefaultsV1');
    return { preferences, ...read };
}
