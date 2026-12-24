import { isRecord } from '@happier-dev/plugin-sdk';
import type { AgentCliAuthContributionV1 } from '@happier-dev/plugin-sdk/agents/runtime';

import { KILO_ACP_COMMAND } from '../acp/command.js';

function readPayerScope(stdout: string): 'personal' | 'organization' | undefined {
  try {
    const profile: unknown = JSON.parse(stdout);
    if (!isRecord(profile)) return;
    if (profile.organizationId === null) return 'personal';
    if (typeof profile.organizationId === 'string'
      && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(profile.organizationId)) return 'organization';
  } catch {
    // Unknown output must never imply a payer.
  }
}

export const detectKiloCloudReadiness: AgentCliAuthContributionV1['detectAuthStatus'] = async ({
  sessionSource,
  runDeclaredSystemToolCommand,
}) => {
  if (sessionSource !== 'cloud') return { state: 'unknown', reason: 'unsupported' };
  const run = (args: readonly string[]) => runDeclaredSystemToolCommand({ toolId: KILO_ACP_COMMAND.toolId, args });
  const [profile, help] = await Promise.all([
    run(['--pure', 'profile', '--json']),
    run(['--pure', 'cloud', 'start', '--help']),
  ]);
  const helpText = `${help.stdout}\n${help.stderr}`;
  const cloudSupport = help.ok
    ? ['--repo', '--branch', '--prompt-stdin', '--stream'].every(flag => helpText.includes(flag))
      ? 'supported' as const : 'agent_cli_update_required' as const
    : undefined;
  const qualified = cloudSupport ? { cloudSupport } : {};
  const cloudPayerScope = profile.ok ? readPayerScope(profile.stdout) : undefined;
  if (cloudPayerScope) return { state: 'logged_in', method: 'oauth_cli', source: 'command', ...qualified, cloudPayerScope };
  // Kilo 7.11 says it in its own words; older versions named the gateway.
  if (/Not signed in to Kilo|Not authenticated with Kilo Gateway/.test(profile.stderr)) {
    return { state: 'logged_out', reason: 'missing_credentials', source: 'command', ...qualified };
  }
  if (profile.stderr.includes('Your Kilo login has expired or was revoked.')) {
    return { state: 'logged_out', reason: 'expired', source: 'command', ...qualified };
  }
  return { state: 'unknown', reason: 'probe_failed', source: 'command', ...qualified };
};
