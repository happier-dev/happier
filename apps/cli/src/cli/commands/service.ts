import type { CommandContext } from '@/cli/commandRegistry';
import { resolveInvokerName } from '@/cli/runtime/resolveInvokerName';

export async function handleServiceCliCommand(context: CommandContext): Promise<void> {
  const commandPath = `${resolveInvokerName() ?? 'happier'} service`;

  if (context.args[1] === 'repair') {
    const { handleServiceRepairCliCommand } = await import('./service/repair/handleServiceRepairCliCommand');
    await handleServiceRepairCliCommand({
      argv: context.args.slice(1),
      commandPath,
    });
    return;
  }

  const { runDaemonServiceCliCommand } = await import('@/daemon/service/cli');
  await runDaemonServiceCliCommand({
    argv: context.args.slice(1),
    commandPath,
  });
}
