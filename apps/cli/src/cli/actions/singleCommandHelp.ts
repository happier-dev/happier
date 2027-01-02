import { asksAfterTypedCommandV1 } from '@happier-dev/protocol/actions/typedCommandActionIds';
import { booleanFlagUsage, buildFieldOptionRows } from './fieldHelp';
export { buildFieldOptionRows } from './fieldHelp';
import { ActionCliHelpRow, ActionCliHelpModel, renderActionCliHelpModel } from './helpModel';
import type { ActionCliHelpDeclaration } from './helpDeclarations';
import { actionCliCommandPattern } from './commandPatterns';
import { actionCliEnvelopeKind } from './commandPresentationMetadata';
import { readPrivateCliInput } from './privateInput';
import { ACTION_CLI_YES_FLAG } from './flags';
import { takesYesFlag } from './terminalConfirmationFlag';
export { renderActionCliHelpModel } from './helpModel';
export type { ActionCliHelpRow, ActionCliHelpModel } from './helpModel';
import { ACTION_CLI_PROJECT_DIRECTORY_FLAG, ACTION_CLI_WORKSPACE_REF_ID_FLAG } from './executionTarget';
import {
  actionCliCommandUsagePath,
  type CompiledActionCliCommand,
} from './compileSingleCommand';
import {
  ACTION_CLI_HELP_FLAGS,
  ACTION_CLI_JSON_OUTPUT_FLAG,
  ACTION_CLI_SERVER_ID_FLAG,
  ACTION_CLI_WHOLE_INPUT_FLAG,
} from './parseCommandInput';

export function buildProjectTargetOptionRows(flags: readonly string[]): readonly ActionCliHelpRow[] {
  return [
    ...(flags.includes(ACTION_CLI_PROJECT_DIRECTORY_FLAG)
      ? [{ label: `${ACTION_CLI_PROJECT_DIRECTORY_FLAG} <path>`, description: 'Use this project directory on the selected machine' }] : []),
    ...(flags.includes(ACTION_CLI_WORKSPACE_REF_ID_FLAG)
      ? [{ label: `${ACTION_CLI_WORKSPACE_REF_ID_FLAG} <id>`, description: 'Bind the project to an exact workspace reference' }] : []),
  ];
}

function buildCliOptionRows(command: CompiledActionCliCommand, wholeInputAllowed: boolean): readonly ActionCliHelpRow[] {
  return Object.freeze([
    ...(command.routesByTransportMachineId
      ? [{ label: `${command.transportMachineIdFlags.join(', ')} <machineId>`, description: 'Route this invocation to an exact machine' }]
      : []),
    ...buildProjectTargetOptionRows(command.transportProjectTargetFlags),
    ...(command.acceptsServerId
      ? [{
          label: `${ACTION_CLI_SERVER_ID_FLAG} <serverId>`,
          description: `Use credentials and endpoint for an exact saved Home${command.requiresServerId ? ' [required]' : ''}`,
        }]
      : []),
    ...(takesYesFlag(command)
      ? [{ label: ACTION_CLI_YES_FLAG, description: 'Answer the question with yes; needed when no terminal can ask' }]
      : []),
    ...(wholeInputAllowed
      ? [{ label: `${ACTION_CLI_WHOLE_INPUT_FLAG} <json>`, description: 'Whole Action input as JSON' }]
      : []),
    { label: ACTION_CLI_JSON_OUTPUT_FLAG, description: 'Stable JSON envelope on stdout' },
    { label: ACTION_CLI_HELP_FLAGS.join(', '), description: 'Show this help' },
  ].map((row) => Object.freeze(row)));
}

/**
 * The help model comes from the same compiled descriptor the parser and
 * completion use, so a documented flag is always an accepted flag.
 */
export function buildActionCliHelpModel(command: CompiledActionCliCommand): ActionCliHelpModel {
  const privateInput = readPrivateCliInput(command.spec);
  const usageArguments = [
    ...command.positionals.slice(command.positionalsBeforeLastSegment.length).map((field) => `<${field.path}>`),
    ...(command.variadicPositional ? [`<${command.variadicPositional.path}...>`] : []),
  ];
  const notes: string[] = [];
  if (command.deprecated) {
    notes.push(
      `Deprecated: use \`${command.deprecated.replacement}\`. Removed when ${command.deprecated.removalCondition}.`,
    );
  }
  if (asksAfterTypedCommandV1(command.spec)) {
    notes.push('This Action requires approval before it takes effect.');
  }
  notes.push(`Canonical Action: ${command.actionId}.`);
  notes.push('Use --<field>-json for one nested value.');
  if (privateInput) notes.push(privateInput.instruction);
  else if (command.positionalsBeforeLastSegment.length) notes.push('A command target repeated in --input-json must match its positional selector.');

  return Object.freeze({
    title: `happier ${command.path.join(' ')}`,
    subtitle: command.spec.description ?? command.spec.title,
    usage: `happier ${actionCliCommandUsagePath(command)}${usageArguments.length ? ` ${usageArguments.join(' ')}` : ''} [options]`,
    positionals: Object.freeze([
      ...command.positionals,
      ...(command.variadicPositional ? [command.variadicPositional] : []),
    ].map((field) => Object.freeze({
      // A positional is also reachable by its flag spellings; listing them here
      // keeps them documented without duplicating the row under Options.
      label: [`<${field.path}>`, field.flag, ...field.aliases].join(', '),
      description: field.title ?? field.path,
    }))),
    options: buildFieldOptionRows(
      command.fields.filter((field) => (
          !command.positionals.some((positional) => positional.path === field.path)
          && command.variadicPositional?.path !== field.path
        )),
    ),
    cliOptions: buildCliOptionRows(command, privateInput === null),
    notes: Object.freeze(notes),
  });
}

/**
 * One usage line for a nested help index, derived from the same descriptor as
 * the command's own help page. A migrated leaf therefore cannot be listed with a
 * grammar its parser does not accept.
 */
export function buildActionCliCommandUsageLine(command: CompiledActionCliCommand): string {
  const positionals = [
    ...command.positionals.slice(command.positionalsBeforeLastSegment.length).map((field) => `<${field.path}>`),
    ...(command.variadicPositional ? [`<${command.variadicPositional.path}...>`] : []),
  ];
  const options = command.fields
    .filter((field) => (
      !command.positionals.some((positional) => positional.path === field.path)
      && command.variadicPositional?.path !== field.path
    ))
    .map((field) => (field.kind === 'boolean'
      ? `[${booleanFlagUsage(field)}]`
      : field.kind === 'json'
        ? `[${field.aliases[0] ?? `${field.flag}-json`} <json>]`
        : `[${field.flag} <value>]`));
  const deprecation = command.deprecated
    ? ` (deprecated: use "${command.deprecated.replacement}")`
    : '';
  return [
    `happier ${actionCliCommandUsagePath(command)}`,
    ...positionals,
    ...options,
    '[--json]',
  ].join(' ') + deprecation;
}

export function renderActionCliCommandHelp(command: CompiledActionCliCommand): string {
  return renderActionCliHelpModel(buildActionCliHelpModel(command));
}

export function projectActionCliHelpDeclaration(command: CompiledActionCliCommand, envelopeKind = actionCliEnvelopeKind(command.path)): ActionCliHelpDeclaration {
  return {
    actionId: command.actionId, path: command.path, visibility: command.visibility,
    pattern: actionCliCommandPattern(command), title: command.spec.title, envelopeKind,
    usageLine: buildActionCliCommandUsageLine(command),
    rootUsageLine: `happier ${actionCliCommandUsagePath(command)}${
      command.actionId === 'workflow.definition.import' ? ' <file|->'
      : command.actionId === 'workflow.definition.export' ? ' <definition-id> [file|-]'
      : command.positionals.length || command.variadicPositional
        ? ` ${[
            ...command.positionals.slice(command.positionalsBeforeLastSegment.length).map((field) => `<${field.path}>`),
            ...(command.variadicPositional ? [`<${command.variadicPositional.path}...>`] : []),
          ].join(' ')}`
        : ''
    }`,
    help: buildActionCliHelpModel(command),
  };
}
