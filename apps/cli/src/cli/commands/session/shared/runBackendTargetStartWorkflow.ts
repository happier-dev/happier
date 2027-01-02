import chalk from 'chalk';

import type { StoredCredentials } from '@/persistence';
import { parseWorkflowActionCliInput } from '@/cli/actions/workflowActionInput';
import { invalidCommandArguments } from '@/cli/commands/shared/argvFlags';
import { wantsJson, printJsonEnvelope, writeJsonStdout } from '@/cli/output/jsonEnvelope';

import {
  hasBackendTargetSelectionFromCsv,
  resolveBackendTargetKeysFromCsv,
} from './normalizeBackendTargetKeys';
import { createSessionCommandExecutor } from './createSessionCommandExecutor';
import { normalizeSessionStartActionResults } from './sessionStartActionResults';
import { formatCliActionFailureText, projectCliActionFailure, unwrapCliActionSuccessPayload } from './normalizeActionExecuteResult';
import { tryHandleApprovalRequestCreated } from './tryHandleApprovalRequestCreated';
import { readCliToolName } from '@/cli/runtime/publicReleaseChannel';

/**
 * The one retained "start runs for selected Agent targets" workflow behind
 * `session delegate|plan|voice-agent start`. The workflow owns only what an
 * Action cannot: the Session selector, the exact Machine route, and resolving
 * the typed `--backends` list against the live option catalog. Every Action
 * field — instructions, run shape, model, Team credential, overlays — is parsed
 * by the shared compiled field parser and validated by the Action's own schema.
 */
export type BackendTargetStartWorkflow = Readonly<{
  actionId: 'subagents.delegate.start' | 'subagents.plan.start' | 'voice_agent.start';
  kind: string;
  usageLine: string;
  startedLabel: string;
  /** `--agent` as a spelling of `--backends`, `--role`, and the instructions positional. */
  delegateSpellings?: boolean;
}>;

const BACKEND_FLAGS = ['--backends', '--backend'] as const;
const MACHINE_ID_FLAG = '--machine-id';
const ROLE_FLAG = '--role';

export async function runBackendTargetStartWorkflow(
  workflow: BackendTargetStartWorkflow,
  argv: string[],
  deps: Readonly<{ readCredentialsFn: () => Promise<StoredCredentials | null> }>,
): Promise<void> {
  const usage = `Usage: ${workflow.usageLine}`;
  const backendFlags: readonly string[] = workflow.delegateSpellings
    ? [...BACKEND_FLAGS, '--agent']
    : BACKEND_FLAGS;
  const args = parseWorkflowActionCliInput(argv, {
    actionId: workflow.actionId,
    usage,
    startIndex: 2,
    maxPositionals: workflow.delegateSpellings ? 2 : 1,
    workflowValueFlags: [...backendFlags, MACHINE_ID_FLAG, ...(workflow.delegateSpellings ? [ROLE_FLAG] : [])],
    // The established spelling of the retention field (plan §13.3).
    fieldAliases: [{ path: 'retentionPolicy', aliases: ['--retention'] }],
    workflowOwnedFields: ['sessionId', 'backendTargetKeys'],
  });
  const json = wantsJson(argv);
  const [idOrPrefix = '', positionalInstructions] = args.positionals;
  if (!idOrPrefix.trim()) throw invalidCommandArguments(usage, 'Missing Session.');
  if (positionalInstructions !== undefined && args.supplies('instructions')) {
    throw invalidCommandArguments(usage, 'Provide instructions either as an argument or with --instructions, not both.');
  }
  const backendsRaw = backendFlags.map((flag) => args.readWorkflowValue(flag)).find((value) => value !== null) ?? null;
  const selectsBackends = hasBackendTargetSelectionFromCsv(backendsRaw);
  const roleId = workflow.delegateSpellings ? args.readWorkflowValue(ROLE_FLAG)?.trim() || null : null;
  // A Role or a Crew row brings its own Agent; without one it runs on the Session's.
  if (!selectsBackends && !args.supplies('backendTargetKeys')
    && !(workflow.delegateSpellings && (roleId || args.supplies('roleId') || args.supplies('crewRowId')))) {
    throw invalidCommandArguments(usage, workflow.delegateSpellings ? 'Missing --agent, --backends or --role.' : 'Missing --backends.');
  }
  if (!positionalInstructions?.trim() && !args.supplies('instructions')) {
    throw invalidCommandArguments(usage, 'Missing instructions.');
  }
  const machineId = args.readWorkflowValue(MACHINE_ID_FLAG);

  const credentials = await deps.readCredentialsFn();
  if (!credentials) {
    if (json) {
      await printJsonEnvelope({ ok: false, kind: workflow.kind, error: { code: 'not_authenticated' } });
      return;
    }
    console.error(chalk.red('Error:'), `Not authenticated. Run "${readCliToolName()} auth login" first.`);
    process.exit(1);
  }

  const executor = createSessionCommandExecutor({
    credentials,
    ...(machineId !== null ? { machineId } : {}),
  });
  const sessionTarget = await executor.resolveSessionTarget(idOrPrefix);
  if (!sessionTarget.ok) {
    const failure = projectCliActionFailure({ errorCode: sessionTarget.code,
      ...(sessionTarget.candidates ? { candidates: sessionTarget.candidates } : {}) });
    if (json) {
      await printJsonEnvelope({
        ok: false,
        kind: workflow.kind,
        error: failure,
      });
      return;
    }
    throw new Error(failure.message ?? failure.code);
  }
  const { sessionId } = sessionTarget;

  const composed = args.compose({
    // The request itself names the Session: an Agent's shell sends only the input.
    sessionId,
    ...(roleId ? { roleId } : {}),
    ...(selectsBackends
      ? {
          backendTargetKeys: await resolveBackendTargetKeysFromCsv({
            value: backendsRaw,
            actionId: workflow.actionId,
            sessionId,
            executor,
          }),
        }
      : {}),
    ...(positionalInstructions !== undefined ? { instructions: positionalInstructions } : {}),
  });
  if (!composed.ok) throw invalidCommandArguments(usage, composed.message);
  const started = await executor.execute(workflow.actionId, composed.input, {
    defaultSessionId: sessionId,
  });
  if (started.ok && await tryHandleApprovalRequestCreated({
    envelopeKind: workflow.kind,
    json,
    result: unwrapCliActionSuccessPayload(started.result),
    automationNotices: started.automationNotices,
  })) return;
  const normalized = normalizeSessionStartActionResults(started);

  if (!normalized.ok) {
    const failure = projectCliActionFailure(normalized, undefined, { actionId: workflow.actionId });
    if (json) {
      await printJsonEnvelope({
        ok: false,
        kind: workflow.kind,
        error: failure,
      });
      return;
    }
    console.error(chalk.red('Error:'), formatCliActionFailureText(undefined, normalized, { actionId: workflow.actionId }));
    process.exit(1);
  }

  const results = normalized.results;
  const printSetupNotice = async () => {
    // An API token calls only the Actions it was given.
    if (credentials.credentialProvenance === 'api_token') return;
    await (await import('@/cli/actions/projectSetupApprovalNotice')).printRunProjectSetupApprovalNotice(
      (actionId, request) => executor.execute(actionId, request, { defaultSessionId: sessionId }), sessionId);
  };
  if (json) {
    await printJsonEnvelope({ ok: true, kind: workflow.kind, data: { sessionId, results } });
    await printSetupNotice();
    return;
  }

  console.log(chalk.green('✓'), workflow.startedLabel);
  await writeJsonStdout({ sessionId, results }, { pretty: true });
  await printSetupNotice();
}
