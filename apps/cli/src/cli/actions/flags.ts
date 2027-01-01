import { WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { CompiledActionCliCommand } from './compileSingleCommand';

export const ACTION_CLI_HELP_FLAGS = Object.freeze(['--help', '-h'] as const);

export const ACTION_CLI_JSON_OUTPUT_FLAG = '--json' as const;

export const ACTION_CLI_WHOLE_INPUT_FLAG = '--input-json' as const;

export const ACTION_CLI_MACHINE_ID_FLAG = '--machine-id' as const;

export const ACTION_CLI_SERVER_ID_FLAG = '--server-id' as const;

/** Answers the question a command asks at the person's own terminal. */
export const ACTION_CLI_YES_FLAG = '--yes' as const;

/** What can't be undone, and a Workflow start, ask at the person's terminal; `--yes` answers there. */
export function takesYesFlag(command: Pick<CompiledActionCliCommand, 'actionId' | 'spec' | 'fields'>): boolean {
  return (command.spec.irreversible === true || command.actionId === WORKFLOW_RUN_START_ACTION_ID_V1)
    && !command.fields.some(field => field.flag === ACTION_CLI_YES_FLAG || field.aliases.includes(ACTION_CLI_YES_FLAG));
}

export const ACTION_CLI_REQUEST_ID_FLAG = '--request-id' as const;

export const ACTION_CLI_GLOBAL_FLAGS: readonly string[] = Object.freeze([
  ...ACTION_CLI_HELP_FLAGS,
  ACTION_CLI_JSON_OUTPUT_FLAG,
]);

export const ACTION_CLI_COMPILER_OWNED_FLAGS: readonly string[] = Object.freeze([
  ...ACTION_CLI_GLOBAL_FLAGS,
  ACTION_CLI_WHOLE_INPUT_FLAG,
]);

/** A command in a Session's shell runs where that Session runs; every such command refuses another place in these words. */
export function sessionPlacementRefusal(flag: string): string {
  return `This command runs in a Session and uses that Session's Home, computer and Project. Run it again without ${flag}, or start a Session where it should run.`;
}

export const ACTION_CLI_MANAGED_ID_FLAG = '--managed-id';
export const ACTION_CLI_MANAGED_CREATION_REQUEST_ID_FLAG = '--managed-creation-request-id';
