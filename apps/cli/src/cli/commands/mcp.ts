
import type { CommandContext } from '@/cli/commandRegistry';
import { wantsJson, printJsonEnvelope } from '@/cli/output/jsonEnvelope';
import type { EphemeralResolvedServerSelection } from '@/server/serverSelection';

import type { McpCommandDeps } from './mcp/deps';
import { fail } from '@happier-dev/cli-common/output';

function isHelpToken(value: string): boolean {
  const trimmed = String(value ?? '').trim();
  return trimmed === 'help' || trimmed === '--help' || trimmed === '-h';
}



function resolveCommandKind(args: readonly string[]): string {
  const group = args[0];
  const subcommand = args[1];
  if (group === 'serve' || group === 'start') return 'mcp_serve';
  if (group !== 'servers') return 'mcp_unknown';
  const sub = String(subcommand ?? '').trim();
  if (!sub) return 'mcp_servers_unknown';
  if (sub === 'list') return 'mcp_servers_list';
  if (sub === 'add') return 'mcp_servers_add';
  if (sub === 'detect') return 'mcp_servers_detect';
  if (sub === 'test') return 'mcp_servers_test';
  return `mcp_servers_${sub}`;
}

export async function handleMcpCommand(
  args: string[],
  deps?: Partial<McpCommandDeps>,
  explicitServerSelection?: EphemeralResolvedServerSelection,
): Promise<void> {
  const json = wantsJson(args);
  const group = String(args[0] ?? '').trim();
  const subcommand = String(args[1] ?? '').trim();
  const kind = resolveCommandKind(args);

  try {
    if (!group || isHelpToken(group)) {
      const { printMcpUsage } = await import('./mcp/help');
      await printMcpUsage();
      return;
    }

    if (group === 'serve' || group === 'start') {
      if (isHelpToken(subcommand)) {
        const { printMcpServeUsage } = await import('./mcp/help');
        printMcpServeUsage();
        return;
      }
      const [{ runMcpServeCommand }, { resolveMcpCommandDeps }] = await Promise.all([
        import('./mcp/serve'),
        import('./mcp/deps'),
      ]);
      await runMcpServeCommand(args, resolveMcpCommandDeps(deps), explicitServerSelection);
      return;
    }

    if (group !== 'servers') {
      throw new Error('Usage: happier mcp servers <command>');
    }

    if (!subcommand || isHelpToken(subcommand)) {
      const { printMcpServersUsage } = await import('./mcp/help');
      await printMcpServersUsage();
      return;
    }

    const argv = ['mcp', ...args];
    const actionExecutionDeps = deps?.readStoredCredentials ? { readCredentialsFn: deps.readStoredCredentials } : undefined;
    const { tryHandleMcpServerCliCommand } = await import('@/cli/actions/adapters/mcpServersArgv');
    if (await tryHandleMcpServerCliCommand({ argv, actionExecutionDeps })) return;
    const { resolveAdmittedActionCliCommand } = await import('@/cli/commandRegistry');
    const command = await resolveAdmittedActionCliCommand(argv);
    if (command) {
      const { runCompiledActionCliCommand } = await import('@/cli/actions/executeCommand');
      await runCompiledActionCliCommand({ command, argv, deps: actionExecutionDeps });
      return;
    }

    throw Object.assign(new Error(`Unknown mcp servers subcommand: ${subcommand ?? ''}`), { code: 'unknown_subcommand' });
  } catch (error) {
    if (!json) throw error;
    const { mapUnknownErrorToControlError } = await import('@/cli/control/controlErrorMapping');
    const mapped = mapUnknownErrorToControlError(error);
    await printJsonEnvelope(
      {
        ok: false,
        kind,
        error: { code: mapped.code, ...(mapped.message ? { message: mapped.message } : {}) },
      },
      { exitCode: mapped.unexpected ? 2 : 1 },
    );
  }
}

export async function handleMcpCliCommand(context: CommandContext): Promise<void> {
  const args = context.args.slice(1);
  const json = wantsJson(args);
  const kind = resolveCommandKind(args);

  try {
    await handleMcpCommand(args, undefined, context.explicitServerSelection);
  } catch (error) {
    if (json || kind === 'mcp_serve') {
      const { mapUnknownErrorToControlError } = await import('@/cli/control/controlErrorMapping');
      const mapped = mapUnknownErrorToControlError(error);
      const failure = {
        ok: false as const,
        kind,
        error: { code: mapped.code, ...(mapped.message ? { message: mapped.message } : {}) },
      };
      const exitCode = mapped.unexpected ? 2 : 1;
      if (json) {
        await printJsonEnvelope(failure, { exitCode });
      } else {
        // A stdio client owns stdout from launch, even when startup fails before initialize.
        console.error(JSON.stringify({ v: 1, ...failure }));
        const currentExitCode = typeof process.exitCode === 'number' ? process.exitCode : 0;
        process.exitCode = Math.max(exitCode, currentExitCode);
      }
      return;
    }
    console.error(fail(error instanceof Error ? error.message : 'Unknown error'));
    if (process.env.DEBUG) console.error(error);
    process.exitCode = typeof process.exitCode === 'number' && process.exitCode > 1 ? process.exitCode : 1;
  }
}
