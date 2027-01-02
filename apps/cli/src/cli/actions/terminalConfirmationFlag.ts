import { WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { CompiledActionCliCommand } from './compileSingleCommand';
import { ACTION_CLI_YES_FLAG } from './flags';

/** What can't be undone, and a Workflow start, ask at the person's terminal; `--yes` answers there. */
export function takesYesFlag(command: Pick<CompiledActionCliCommand, 'actionId' | 'spec' | 'fields'>): boolean {
  return (command.spec.irreversible === true || command.actionId === WORKFLOW_RUN_START_ACTION_ID_V1)
    && !command.fields.some(field => field.flag === ACTION_CLI_YES_FLAG || field.aliases.includes(ACTION_CLI_YES_FLAG));
}
