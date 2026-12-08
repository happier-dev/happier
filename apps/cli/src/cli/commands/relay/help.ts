import { existsSync } from 'node:fs';
import { renderHelpPage } from '@happier-dev/cli-common/output';
import { evaluateFeatureBuildPolicy } from '@happier-dev/protocol/features/buildPolicy';
import { getCanonicalFeatureId } from '@happier-dev/protocol/features/catalog';
import { resolveEmbeddedFeaturePolicyEnv, resolveFeatureBuildPolicyFromEnvOrEmbedded } from '@happier-dev/protocol/features/embeddedFeaturePolicy';
import { applyFeatureDependencies, evaluateFeatureDecisionBase } from '@happier-dev/protocol/features/featureDecisionEngine';
import type { FeatureDecision, FeatureId } from '@happier-dev/protocol';
import { showRelayHostHelp } from './hostHelp';

// Built-in `homeRelay` provider descriptors in canonical catalog order, verified against
// `filterRelayAccessProviderDescriptors` in w42eCliMcpHillclimb.cost.test.ts.
const HOME_RELAY_ACCESS_PROVIDERS = [
  { id: 'localOnly' },
  { id: 'lan' },
  { id: 'tailscaleServe', buildPolicyFeatureId: 'setup.relayAccess.allowTailscale' as const },
  { id: 'tailscaleFunnel', buildPolicyFeatureId: 'setup.relayAccess.allowTailscale' as const },
  { id: 'cloudflareNamed', buildPolicyFeatureId: 'setup.relayAccess.allowCloudflareTunnel' as const },
] as const;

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

function renderFastRelayAccessHelp(env: NodeJS.ProcessEnv = process.env): void {
  const allowed = {
    'setup.relayAccess.allowTailscale': isBuildPolicyFeatureEnabledWithoutOrgPolicy('setup.relayAccess.allowTailscale', env),
    'setup.relayAccess.allowCloudflareTunnel': isBuildPolicyFeatureEnabledWithoutOrgPolicy('setup.relayAccess.allowCloudflareTunnel', env),
  };
  const providerIds = HOME_RELAY_ACCESS_PROVIDERS
    .filter((entry) => !('buildPolicyFeatureId' in entry) || allowed[entry.buildPolicyFeatureId])
    .map((entry) => entry.id);
  console.log(renderHelpPage({
    title: 'happier relay access',
    subtitle: 'Relay share URL configuration',
    usage: [
      { label: 'happier relay access status [--ssh <user@host>] [--ssh-port <number>] [--ssh-auth agent|keyfile|password] [--identity-file <path>] [--ssh-config-file <path>] [--known-hosts-path <path>] [--trusted-host-key <line>] [--yes] [--json]', description: 'Show configured method + current share URL (if available)' },
      { label: 'happier relay access configure --provider <provider-id> [--config <json>] [--credential-refs <json>] [--upstream-url <url>] [--ssh <user@host>] [--ssh-port <number>] [--ssh-auth agent|keyfile|password] [--identity-file <path>] [--ssh-config-file <path>] [--known-hosts-path <path>] [--trusted-host-key <line>] [--yes] [--json]', description: 'Configure share URL strategy' },
      { label: 'happier relay access disable [--ssh <user@host>] [--ssh-port <number>] [--ssh-auth agent|keyfile|password] [--identity-file <path>] [--ssh-config-file <path>] [--known-hosts-path <path>] [--trusted-host-key <line>] [--yes] [--json]', description: 'Disable share URL strategy (remove persisted config)' },
    ],
    notes: [
      `Providers: ${providerIds.join(', ')}`,
      'String config fields also accept --<field> <value>. Credentials use Saved Secret or Connected Account references, never raw values.',
      'The share URL may require completing provider setup on the host before it becomes available.',
      'Share URLs are provider status only. Home routes are admitted through server-published connection descriptors.',
      'When using --ssh, Happier manages an app-scoped known_hosts file (StrictHostKeyChecking=yes). Use --yes to auto-accept host trust prompts in non-interactive runs.',
    ],
  }));
}

async function showRelayAccessHelpDynamic(): Promise<void> {
  if (!hasInstalledOrganizationPolicySource()) {
    renderFastRelayAccessHelp();
    return;
  }
  const { showRelayAccessHelp } = await import('./accessHelp');
  showRelayAccessHelp();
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
