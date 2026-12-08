import { resolveAdmittedActionCliCommand, type CommandContext } from '@/cli/commandRegistry';
import { runCompiledActionCliCommand } from '@/cli/actions/executeCommand';

/** The compatibility entry delegates parsing, policy and delivery to the Action. */
export async function handleNotifyCliCommand(context: CommandContext): Promise<void> {
  const command = await resolveAdmittedActionCliCommand(['notify']);
  if (!command) throw new Error('notifications.notify_me CLI surface unavailable');
  await runCompiledActionCliCommand({ command, argv: context.args });
}
