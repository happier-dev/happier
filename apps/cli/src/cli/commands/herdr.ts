import { HERDR_USAGE } from './herdrHelp';

import type { CommandContext } from '../commandRegistry';

export async function handleHerdrCliCommand(context: CommandContext): Promise<void> {
  const args = context.args.slice(1);
  if (args.length > 0 && !(args.length === 1 && (args[0] === '--help' || args[0] === '-h'))) {
    throw new Error(HERDR_USAGE);
  }
  if (args.length === 1) {
    console.log(HERDR_USAGE);
    return;
  }
  if (process.env.HERDR_ENV === '1') {
    console.log('Already inside Herdr. Use its workspace and pane controls here.');
    return;
  }
  const { launchHerdrForeground } = await import('@/integrations/herdr/launchHerdrForeground');
  await launchHerdrForeground();
}
