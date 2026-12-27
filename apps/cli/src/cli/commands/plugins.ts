import { errorFrame } from '@happier-dev/cli-common/output';

import type { CommandContext } from '@/cli/commandRegistry';
import { printJsonEnvelope, wantsJson } from '@/cli/output/jsonEnvelope';
import type { PluginsCommandDeps, PluginsCommandRuntime } from './pluginsManagementCommands';

export async function printPluginUsage(): Promise<void> {
  const { renderPluginHelp } = await import('./pluginsHelp');
  console.log(renderPluginHelp());
}

export async function handlePluginsCommand(
  args: string[],
  deps?: PluginsCommandDeps,
  runtime: PluginsCommandRuntime = {},
): Promise<void> {
  const subcommand = String(args[0] ?? '').trim();
  if (!subcommand || subcommand === 'help' || subcommand === '--help' || subcommand === '-h') {
    await printPluginUsage();
    return;
  }
  if (subcommand === 'list') {
    const { runPluginsListCommand } = await import('./pluginsCatalogCommands');
    await runPluginsListCommand(args);
    return;
  }
  if (subcommand === 'show' || subcommand === 'actions') {
    const { runPluginsCatalogEntryCommand } = await import('./pluginsCatalogCommands');
    await runPluginsCatalogEntryCommand(args, subcommand);
    return;
  }
  if (subcommand === 'pack') {
    const { runPluginsPackCommand } = await import('@/plugins/packaging/packCommand');
    await runPluginsPackCommand(args);
    return;
  }
  const { handlePluginsManagementCommand } = await import('./pluginsManagementCommands');
  await handlePluginsManagementCommand(args, subcommand, deps, runtime);
}

export async function handlePluginsCliCommand(context: CommandContext): Promise<void> {
  try {
    await handlePluginsCommand(context.args.slice(1), undefined, { signal: context.signal });
  } catch (error) {
    const args = context.args.slice(1);
    if (wantsJson(args)) {
      const subcommand = String(args[0] ?? '').trim();
      const kind = subcommand ? `plugins_${subcommand}` : 'plugins_unknown';
      await printJsonEnvelope(
        {
          ok: false,
          kind,
          error: {
            code: 'operation_failed',
            message: error instanceof Error ? error.message : 'Unknown error',
          },
        },
        { exitCode: 1 },
      );
      return;
    }
    const { resolveInvokerName } = await import('@/cli/runtime/resolveInvokerName');
    console.error(errorFrame('Error:', [error instanceof Error ? error.message : 'Unknown error',
      `All commands: ${resolveInvokerName() ?? 'happier'} plugins help`]));
    if (process.env.DEBUG) console.error(error);
    process.exitCode = typeof process.exitCode === 'number' && process.exitCode > 1 ? process.exitCode : 1;
  }
}
