import { existsSync } from 'node:fs';
import { evaluateFeatureBuildPolicy } from '@happier-dev/protocol/features/buildPolicy';
import { getCanonicalFeatureId } from '@happier-dev/protocol/features/catalog';
import { resolveEmbeddedFeaturePolicyEnv, resolveFeatureBuildPolicyFromEnvOrEmbedded } from '@happier-dev/protocol/features/embeddedFeaturePolicy';
import { applyFeatureDependencies, evaluateFeatureDecisionBase } from '@happier-dev/protocol/features/featureDecisionEngine';
import type { FeatureDecision, FeatureId } from '@happier-dev/protocol';
import { showRelayHostHelp } from './hostHelp';

function hasInstalledOrganizationPolicySource(): boolean {
  if (process.platform === 'linux') return existsSync('/etc/happier/policy.json');
  if (process.platform === 'darwin') {
    return existsSync('/Library/Application Support/Happier/policy.json')
      || existsSync('/Library/Managed Preferences/dev.happier.policy.plist');
  }
  return true;
}

function isBuildPolicyFeatureEnabledWithoutOrgPolicy(featureId: FeatureId, env: NodeJS.ProcessEnv): boolean {
  const embeddedEnv = resolveEmbeddedFeaturePolicyEnv(
    env.HAPPIER_FEATURE_POLICY_ENV ?? env.HAPPIER_EMBEDDED_POLICY_ENV,
  );
  const policy = resolveFeatureBuildPolicyFromEnvOrEmbedded({
    embeddedEnv: embeddedEnv ?? undefined,
    allowRaw: env.HAPPIER_BUILD_FEATURES_ALLOW,
    denyRaw: env.HAPPIER_BUILD_FEATURES_DENY,
  });
  const memo = new Map<FeatureId, FeatureDecision>();
  const resolve = (id: FeatureId): FeatureDecision => {
    const canonical = getCanonicalFeatureId(id);
    const cached = memo.get(canonical);
    if (cached) return cached;
    const base = evaluateFeatureDecisionBase({
      featureId: canonical,
      scope: { scopeKind: 'runtime' },
      supportsClient: true,
      buildPolicy: evaluateFeatureBuildPolicy(policy, canonical),
      localPolicyEnabled: true,
      serverSupported: true,
      serverEnabled: true,
    });
    if (base.state !== 'enabled') {
      memo.set(canonical, base);
      return base;
    }
    const out = applyFeatureDependencies({
      featureId: canonical,
      baseDecision: base,
      resolveDependencyDecision: resolve,
    });
    memo.set(canonical, out);
    return out;
  };
  return resolve(featureId).state === 'enabled';
}

async function showRelayAccessHelpDynamic(): Promise<void> {
  const { showRelayAccessHelp } = await import('./accessHelp');
  if (hasInstalledOrganizationPolicySource()) {
    const { resolveCliFeatureDecision } = await import('@/features/featureDecisionService');
    showRelayAccessHelp(featureId => resolveCliFeatureDecision({ featureId, env: process.env }).state === 'enabled');
    return;
  }
  showRelayAccessHelp(featureId => isBuildPolicyFeatureEnabledWithoutOrgPolicy(featureId, process.env));
}

export async function printRelayFamilyHelp(args: readonly string[]): Promise<void> {
  if (args[1] === 'host') { showRelayHostHelp(args[2]); return; }
  if (args[1] === 'access') { await showRelayAccessHelpDynamic(); return; }
  await showRelayHelp();
}

export async function showRelayHelp(): Promise<void> {
  // Keep help output concise; detailed relay profile management remains under `happier server ...` for now.
  console.log('happier relay inspect-target [--json]');
  console.log('happier relay use <relay-url | --local [--local-channel stable|preview|dev]> [--json] [--server-url <url>] [--webapp-url <url>] [--local-server-url <url>] [--name <name>]');
  console.log('happier relay add <relay-url | --local [--local-channel stable|preview|dev]> [--json] [--server-url <url>] [--webapp-url <url>] [--local-server-url <url>] [--name <name>]');
  console.log('happier relay set <relay-url | --local [--local-channel stable|preview|dev]> [--use] [--json] [--server-url <url>] [--webapp-url <url>] [--local-server-url <url>] [--name <name>]');
  showRelayHostHelp();
  await showRelayAccessHelpDynamic();
  console.log('happier relay start-daemon [--local-channel stable|preview|dev]   # activate local relay profile + start the daemon');
  console.log('happier relay auth [--local-channel stable|preview|dev] [auth flags]  # activate local relay profile + `auth login` against it');
  console.log('');
  console.log('--local picks the local relay matching the current CLI channel; if none exists, the command errors and lists other channels.');
  console.log('--local-channel forces an explicit channel.');
}
