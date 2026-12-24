import { loadOrganizationPolicy } from '@happier-dev/cli-common/organizationPolicy/readOrganizationPolicyFile';

import { resolveCliRuntimeAssetPath } from '@/packagedRuntime/assets/resolveCliRuntimeAssetPath';

export function loadCliOrganizationPolicy() {
  return loadOrganizationPolicy({ resolveRuntimeAssetPath: resolveCliRuntimeAssetPath });
}

/** What a person reads when the installed policy cannot be used: which file, where in it, and who repairs it. */
export function describeInvalidOrganizationPolicy(path: string, issueCode: string): string {
  return `Happier can't read this Machine's organization policy (policy.json, at ${path}: ${issueCode}), so Agents can't start here. `
    + "Ask the Machine's administrator to fix that file and restart Happier.";
}
