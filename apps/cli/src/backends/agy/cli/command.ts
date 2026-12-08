import type { CommandContext } from '@/cli/commandRegistry';
import { passthroughProviderCliArgs } from '@/cli/providerCliPassthrough';
import { stripInheritedConnectedServiceEnvironment } from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import { withInitializedAcpAgentProcess } from '@/agent/acp/connection/withInitializedAcpAgentProcess';
import { requireProviderCliLaunchSpec } from '@/runtime/managedTools/requireProviderCliLaunchSpec';
import { resolveAgyAcpLaunch } from '../acp/agyAcpLaunch';
import { AgyTransport } from '../acp/transport';

/**
 * The machine login's environment, even from a connected-account session's shell: drop that
 * session's selection and materialized profile, then use the machine launch (OS keyring storage).
 */
function resolveAgyMachineLoginLaunch(): Readonly<{ args: readonly string[]; env: NodeJS.ProcessEnv }> {
  const processEnv: NodeJS.ProcessEnv = stripInheritedConnectedServiceEnvironment(process.env);
  const launch = resolveAgyAcpLaunch(processEnv);
  for (const key of launch.unsetEnv) delete processEnv[key];
  return { args: launch.args, env: { ...processEnv, ...launch.env } };
}

/** agy has no sign-out flag; its ACP server signs out through the ACP `logout` method. */
async function signOutAgyMachineLogin(): Promise<void> {
  const launch = resolveAgyMachineLoginLaunch();
  const cli = requireProviderCliLaunchSpec('agy', { processEnv: launch.env });
  const transport = new AgyTransport();
  await withInitializedAcpAgentProcess({
    command: cli.command, args: [...cli.args, 'acp', ...launch.args], cwd: process.cwd(), env: launch.env,
    transport, clientName: 'happier-agy-auth', initializeTimeoutMs: transport.getInitTimeout(),
  }, async ({ connection, initialized }) => {
    if (!initialized.agentCapabilities?.auth?.logout) {
      throw new Error('This Antigravity CLI version does not support sign-out. Update the Antigravity CLI.');
    }
    await connection.peer.logout({});
  });
}

export async function handleAgyCliCommand(context: CommandContext): Promise<void> {
  if (context.args[1] !== 'auth') {
    const { handleCatalogDefinedAcpCliCommand } = await import('@/agent/acp/catalog/handleCatalogDefinedAcpCliCommand');
    await handleCatalogDefinedAcpCliCommand('agy', context);
    return;
  }

  const action = context.args[2];
  if (!action || ['help', '--help', '-h'].includes(action) || context.args.includes('--help')) {
    console.log('happier agy auth login\nhappier agy auth logout');
    return;
  }
  if ((action !== 'login' && action !== 'logout') || context.args.length > 3) throw new Error('Unknown AGY auth command. Run "happier agy auth --help".');

  if (action === 'logout') {
    await signOutAgyMachineLogin();
    console.log('Signed out of the Antigravity CLI machine login. Connected Antigravity accounts are unaffected.');
    return;
  }

  const launch = resolveAgyMachineLoginLaunch();
  console.log('Signing in with the Antigravity CLI. Open the login link it prints and paste the authorization code when asked.');
  passthroughProviderCliArgs({ agentId: 'agy', providerArgs: ['acp', ...launch.args, '--login'], processEnv: launch.env });
  console.log('Antigravity login completed. You can now start a Happier AGY session.');
}
