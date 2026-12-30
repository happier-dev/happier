import type { CommandContext } from '@/cli/commandRegistry';
import { STATUS_USAGE } from './statusHelp';
import { readCliToolName } from '@/cli/runtime/publicReleaseChannel';

export async function handleStatusCliCommand(context: CommandContext): Promise<void> {
  if (context.args.includes('--help') || context.args.includes('-h')) { console.log(STATUS_USAGE); return; }
  if (context.args.includes('--yes')) {
    throw new Error(`${readCliToolName()} status is read-only. Use \`${readCliToolName()} doctor repair --yes\` to apply repairs.`);
  }

  const { handleServiceRepairCliCommand } = await import('./service/repair/handleServiceRepairCliCommand');
  await handleServiceRepairCliCommand({
    argv: ['repair', '--report-only', ...context.args.slice(1)],
    commandPath: 'happier status',
  });
}
