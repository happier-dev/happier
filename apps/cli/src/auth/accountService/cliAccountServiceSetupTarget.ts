import { resolveEffectiveSignInService } from '@happier-dev/cli-common/accountService';
import { resolveHappyHomeDirFromEnvironment } from '@happier-dev/cli-common/agents';

import { configuration } from '@/configuration';

import {
  CliAccountServiceSessionError,
  createCliAccountServiceSessionOwner,
  type CliAccountServiceSelectionAuthority,
} from './cliAccountServiceSession';

type ServiceSelectionInput = Parameters<typeof resolveEffectiveSignInService>[0];

export function resolveCliAccountServiceSetupTarget(input: ServiceSelectionInput & Readonly<{
  endpoint?: string;
  expectedServerIdentityId?: string;
  persistedSelection: CliAccountServiceSelectionAuthority | null;
}>) {
  const organizationPolicy = configuration.organizationPolicy;
  const policyService = organizationPolicy.status === 'loaded' ? organizationPolicy.policy.accountService : undefined;
  if (policyService?.locked) return { kind: 'no_target_default' as const, endpoint: policyService.url };
  if (input.endpoint) {
    return {
      kind: 'no_target_default' as const,
      endpoint: input.endpoint,
      ...(input.expectedServerIdentityId ? { expectedServerIdentityId: input.expectedServerIdentityId } : {}),
    };
  }
  const buildService = configuration.buildDefaultProfile.accountService;
  return resolveEffectiveSignInService({
    targetContext: input.targetContext,
    deviceSelection: input.persistedSelection
      ? { endpoint: input.persistedSelection.endpoint, expectedServerIdentityId: input.persistedSelection.serverIdentityId }
      : input.deviceSelection,
    builtInNoTargetDefault: policyService
      ? { endpoint: policyService.url }
      : input.builtInNoTargetDefault ?? (buildService ? { endpoint: buildService.url } : undefined),
  });
}

export async function canFindHomesThroughAccountService(): Promise<boolean> {
  const targetContext = { kind: 'none' } as const;
  if (resolveCliAccountServiceSetupTarget({ targetContext, persistedSelection: null }).kind !== 'not_offered') {
    return true;
  }
  const session = createCliAccountServiceSessionOwner({ happyHomeDir: resolveHappyHomeDirFromEnvironment(process.env) });
  try {
    return Boolean(await session.readSelection());
  } catch (error) {
    if (!(error instanceof CliAccountServiceSessionError)) throw error;
    return false;
  }
}
