import type { ActionDefinitionV1 } from '@happier-dev/protocol';
import {
  listCompiledActionCliCommands,
  type ActionCliField,
  type CompiledActionCliCommand,
} from './compiledCommands';
import { ACTION_CLI_PROJECT_TARGET_VALUE_FLAGS } from './executionTarget';
import { supportsFiniteActionOutcome } from './finiteOutcome';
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
  fields: readonly ActionCliField[];
}>;

/** Shared help model for generic built-in and contributed Action invocation. */
export function buildActionCliInvokeHelpModel(options: ActionCliInvokeHelpOptions): ActionCliHelpModel {
  const definition = options.definition;
  const notes = definition
    ? [
        `Safety: ${definition.safety}.`,
        `Canonical Action: ${definition.id}.`,
        'Use --<field>-json for one nested value.',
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
    options: buildFieldOptionRows(options.fields),
    cliOptions: Object.freeze([
      { label: `${ACTION_CLI_WHOLE_INPUT_FLAG} <json>`, description: 'Whole Action input as JSON' },
      { label: `${ACTION_CLI_REQUEST_ID_FLAG} <id>`, description: 'Request correlation identifier; do not reuse after a daemon restart to mean "the same request"' },
      { label: `${ACTION_CLI_SERVER_ID_FLAG} <serverId>`, description: 'Use credentials and endpoint for an exact saved Home' },
      { label: `${ACTION_CLI_MACHINE_ID_FLAG} <machineId>`, description: 'Route this invocation to an exact machine' },
      ...buildProjectTargetOptionRows(ACTION_CLI_PROJECT_TARGET_VALUE_FLAGS),
      { label: '--yes', description: 'Approve requested Action confirmations without prompting' },
      ...(supportsFiniteActionOutcome(options.actionId) ? [{ label: '--wait', description: 'Require settlement: exits 0 success, 1 failed/cancelled, 2 unexpected, 3 approval held, 4 Machine offline, 5 uncertain. Never resubmits.' }] : []),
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
  commands: readonly CompiledActionCliCommand[] = listCompiledActionCliCommands(),
): readonly string[] {
  return commands
    .filter((command) => (
      command.visibility !== 'hidden'
      && command.path.length >= path.length
      && path.every((segment, index) => command.path[index] === segment)
    ))
    .map((command) => buildActionCliCommandUsageLine(command));
}
