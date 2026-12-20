import { loadOrganizationPolicy } from '@happier-dev/cli-common/organizationPolicy/readOrganizationPolicyFile';

import { resolveCliRuntimeAssetPath } from '@/packagedRuntime/assets/resolveCliRuntimeAssetPath';

export function loadCliOrganizationPolicy() {
  return loadOrganizationPolicy({ resolveRuntimeAssetPath: resolveCliRuntimeAssetPath });
}
