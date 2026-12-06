
import type { CommandContext } from '@/cli/commandRegistry';
import { wantsJson, printJsonEnvelope } from '@/cli/output/jsonEnvelope';

import { showProfilesHelp } from './profiles/help';
import { fail } from '@happier-dev/cli-common/output';

export async function handleProfilesCommand(args: string[]): Promise<void> {
  const json = wantsJson(args);
  const subcommand = args[0];
  const kind = (() => {
    const sub = String(subcommand ?? '').trim();
    if (!sub) return 'profiles_unknown';
    if (sub === 'list') return 'profiles_list';
    return `profiles_${sub}`;
  })();

  try {
    if (!subcommand || subcommand === 'help' || subcommand === '--help' || subcommand === '-h') {
      showProfilesHelp();
      return;
    }

    const { runProfilesSubcommand } = await import('./profiles/subcommands');
    const handled = await runProfilesSubcommand(subcommand, args);
    if (handled) {
      return;
    }

    throw new Error(`Unknown profiles subcommand: ${subcommand}`);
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

export async function handleProfilesCliCommand(context: CommandContext): Promise<void> {
  const args = context.args.slice(1);
  const json = wantsJson(args);
  const subcommand = args[0];
  const kind = (() => {
    const sub = String(subcommand ?? '').trim();
    if (!sub) return 'profiles_unknown';
    if (sub === 'list') return 'profiles_list';
    return `profiles_${sub}`;
  })();

  try {
    await handleProfilesCommand(args);
  } catch (error) {
    if (json) {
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
      return;
    }

    console.error(fail(error instanceof Error ? error.message : 'Unknown error'));
    showProfilesHelp();
    if (process.env.DEBUG) console.error(error);
    process.exitCode = typeof process.exitCode === 'number' && process.exitCode > 1 ? process.exitCode : 1;
  }
}
