import type { ActionDefinitionV1, ActionSpec } from '@happier-dev/protocol';
import { listCompiledActionCliCommandsForRoot } from './compiledCommands';
import type { ActionCliField } from './fieldCompiler';
import type { CompiledActionCliCommand } from './compileSingleCommand';
import { ACTION_CLI_PROJECT_TARGET_VALUE_FLAGS } from './executionTarget';
import { readPrivateCliInput } from './privateInput';
import {
  ACTION_CLI_HELP_FLAGS,
  ACTION_CLI_JSON_OUTPUT_FLAG,
  ACTION_CLI_MACHINE_ID_FLAG,
  ACTION_CLI_REQUEST_ID_FLAG,
  ACTION_CLI_SERVER_ID_FLAG,
  ACTION_CLI_WHOLE_INPUT_FLAG,
} from './parseCommandInput';
import {
  buildActionCliCommandUsageLine,
  buildActionCliHelpModel,
  buildFieldOptionRows,
  buildProjectTargetOptionRows,
  projectActionCliHelpDeclaration,
  renderActionCliCommandHelp,
  renderActionCliHelpModel,
  type ActionCliHelpModel,
  type ActionCliHelpRow,
} from './singleCommandHelp';

export {
  buildActionCliCommandUsageLine,
  buildActionCliHelpModel,
  buildFieldOptionRows,
  projectActionCliHelpDeclaration,
  renderActionCliCommandHelp,
  renderActionCliHelpModel,
};
export type { ActionCliHelpModel, ActionCliHelpRow };

type ActionCliInvokeHelpOptions = Readonly<{
  actionId: string;
  definition?: ActionDefinitionV1;
  spec?: ActionSpec;
  supportsWait?: boolean;
  fields: readonly ActionCliField[];
}>;

/** Shared help model for generic built-in and contributed Action invocation. */
export function buildActionCliInvokeHelpModel(options: ActionCliInvokeHelpOptions): ActionCliHelpModel {
  const definition = options.definition;
  const privateInput = options.spec ? readPrivateCliInput(options.spec) : null;
  const notes = definition
    ? [
        `Safety: ${definition.safety}.`,
        `Canonical Action: ${definition.id}.`,
        'Use --<field>-json for one nested value.',
        ...(privateInput ? [privateInput.instruction] : []),
        ...(definition.examples?.mcp?.argsExample
          ? [`Example input: ${definition.examples.mcp.argsExample}`]
          : definition.examples?.voice?.argsExample
            ? [`Example input: ${definition.examples.voice.argsExample}`]
            : []),
      ]
    : [
        `Canonical Action: ${options.actionId}.`,
        'Canonical definition unavailable; this predecessor supports only --input-json.',
      ];
  return Object.freeze({
    title: `happier actions invoke ${options.actionId}`,
    subtitle: definition?.description ?? definition?.title ?? `Invoke ${options.actionId}`,
    usage: `happier actions invoke ${options.actionId} [options]`,
    positionals: Object.freeze([]),
    options: buildFieldOptionRows(options.fields.filter(field => !privateInput?.paths.includes(field.path))),
    cliOptions: Object.freeze([
      ...(privateInput && !privateInput.optionalReadFlag ? [] : [{ label: `${ACTION_CLI_WHOLE_INPUT_FLAG} <json>`, description: 'Whole Action input as JSON' }]),
      ...(privateInput?.optionalReadFlag
        ? [{ label: privateInput.optionalReadFlag, description: 'Read the provider signing secret from stdin or a hidden prompt' }]
        : []),
      { label: `${ACTION_CLI_REQUEST_ID_FLAG} <id>`, description: 'Request correlation identifier; do not reuse after a daemon restart to mean "the same request"' },
      { label: `${ACTION_CLI_SERVER_ID_FLAG} <serverId>`, description: 'Use credentials and endpoint for an exact saved Home' },
      { label: `${ACTION_CLI_MACHINE_ID_FLAG} <machineId>`, description: 'Route this invocation to an exact machine' },
      ...(options.fields.some(field => field.flag === '--session-id') ? []
        : [{ label: '--session-id <sessionId>', description: 'Act in this Session' }]),
      ...buildProjectTargetOptionRows(ACTION_CLI_PROJECT_TARGET_VALUE_FLAGS),
      { label: '--yes', description: 'Approve requested Action confirmations without prompting' },
      ...(options.supportsWait ? [{ label: '--wait', description: 'Require settlement: exits 0 success, 1 failed/cancelled, 2 unexpected, 3 approval held, 4 Machine offline, 5 uncertain. Never resubmits.' }] : []),
      { label: ACTION_CLI_JSON_OUTPUT_FLAG, description: 'Stable JSON envelope on stdout' },
      { label: ACTION_CLI_HELP_FLAGS.join(', '), description: 'Show this help' },
    ].map((row) => Object.freeze(row))),
    notes: Object.freeze(notes),
  });
}

/**
 * One usage line for every compiled command dispatched under `path`, for the
 * family help a static root or nested subcommand owns. The rows come from the
 * same descriptor as dispatch and completion, so a compiled leaf under a root
 * that keeps its own help page cannot be invisible there.
 */
export function listCompiledActionCliUsageLinesForRoot(
  path: readonly string[],
  commands?: readonly CompiledActionCliCommand[],
): readonly string[] {
  const matching = commands
    ? commands.filter((command) => (
      command.visibility !== 'hidden'
      && command.path.length >= path.length
      && path.every((segment, index) => command.path[index] === segment)
    ))
    : listCompiledActionCliCommandsForRoot(path);
  return matching.map((command) => buildActionCliCommandUsageLine(command));
}
