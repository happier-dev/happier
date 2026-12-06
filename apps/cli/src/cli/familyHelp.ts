import { staticCommandDescriptors } from './commandDescriptors';
import { ensureWindowsUtf8CodePage } from '@/utils/platform/windows/ensureWindowsUtf8CodePage';
import { installConsoleWriteErrorGuards, shouldInstallConsoleWriteErrorGuards } from '@/utils/writeConsoleBestEffort';
import { takeCliApiTokenEnvironmentFrom } from '@/auth/cliApiTokenEnvironmentCore';
import { argvBeforeOptionTerminator, isFamilyHelpRequest } from './processArgs';
import { BUNDLED_ACTION_CLI_COMMAND_ROOTS } from '@/plugins/projection/registry/sources/generatedBundledPluginManifests';
import { resolveCliHappyHomeDir } from '@/configuration/resolveCliHappyHomeDir';
import { printJsonEnvelope, wantsJson } from './output/jsonEnvelope';

/** Help references live beside the command registration, never in an alternate registry. */
export async function tryPrintFamilyHelp(args: readonly string[]): Promise<boolean> {
  if (!isFamilyHelpRequest(args)) return false;
  const descriptor = staticCommandDescriptors[args[0] ?? ''];
  const help = descriptor?.help;
  const root = args[0] ?? '';
  const actionRoute = Object.hasOwn(BUNDLED_ACTION_CLI_COMMAND_ROOTS, root) ? BUNDLED_ACTION_CLI_COMMAND_ROOTS[root] : undefined;
  const controls = argvBeforeOptionTerminator(args);
  if (controls[1] === 'help' && !controls.some((arg) => arg === '--help' || arg === '-h')) {
    // Positional roots (send, resume, attach, …) never acquired a `help`
    // subcommand. Only a registered family or an Action namespace owns it.
    const acceptsHelpSubcommand = descriptor
      ? descriptor.helpSubcommand === true
      : actionRoute?.hasRootCommand === false;
    if (!acceptsHelpSubcommand) return false;
  }
  const pluginHelp = !help && !actionRoute
    ? await (await import('./pluginCommandHelp')).resolveReadOnlyPluginCommandHelp(args, resolveCliHappyHomeDir(process.env)) : null;
  if (!help && !actionRoute && pluginHelp === null) return false;
  ensureWindowsUtf8CodePage();
  if (shouldInstallConsoleWriteErrorGuards({ processVersions: process.versions })) installConsoleWriteErrorGuards();
  takeCliApiTokenEnvironmentFrom(process.env);
  if (pluginHelp !== null) {
    if (wantsJson(args)) await printJsonEnvelope({ ok: true, kind: 'plugin_command_help', data: { root: args[0], text: pluginHelp } });
    else console.log(pluginHelp);
    return true;
  }
  const secondWord = controls[1];
  const mayMatchExactAction = Boolean(
    actionRoute
    && (actionRoute.hasRootCommand
      || !actionRoute.secondWords
      || (secondWord !== undefined && !secondWord.startsWith('-') && actionRoute.secondWords.includes(secondWord))),
  );
  if (mayMatchExactAction) {
    const { printPublishedActionCliHelp } = await import('./actions/publishedHelp');
    if (await printPublishedActionCliHelp(args, { exactOnly: true })) return true;
  }
  if (help) {
    await help({ args: [...args], rawArgv: ['happier', ...args], terminalRuntime: null });
    return true;
  }
  if (actionRoute) return await (await import('./actions/publishedHelp')).printPublishedActionCliHelp(args);
  return false;
}
