import { showAutomationHelp, WATCH_PR_COMMAND_USAGE } from './automationHelp';
import chalk from 'chalk';
import { randomUUID } from 'node:crypto';
import { WORKFLOW_TRIGGER_ADD_ACTION_ID } from '@happier-dev/protocol/actions/workflowTriggerActionIds';

import type { AutomationDefinitionListResponse } from '@happier-dev/protocol';
import type { AvailableAutomationAccountEncryptionV1 } from '@happier-dev/protocol/automations/automationAccountCurrentnessV1';
import type { CommandContext } from '@/cli/commandRegistry';
import { assertCommandArguments, readRawFlagValue } from '@/cli/commands/shared/argvFlags';
import { printJsonEnvelope, wantsJson } from '@/cli/output/jsonEnvelope';
import type { StoredCredentials } from '@/persistence';
import type { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { fail } from '@happier-dev/cli-common/output';

type AutomationCommandDeps = Readonly<{
  readCredentialsFn: (serverId?: string) => Promise<StoredCredentials | null>;
  listAutomationDefinitionsFn: (params: Readonly<{
    token: string;
    limit?: number;
    cursor?: string;
  }>) => Promise<AutomationDefinitionListResponse>;
  createExecutorFn: (params: Parameters<typeof createCliActionExecutorFromCredentials>[0]) =>
    Pick<ReturnType<typeof createCliActionExecutorFromCredentials>, 'execute'> |
    Promise<Pick<ReturnType<typeof createCliActionExecutorFromCredentials>, 'execute'>>;
  /** The existing credential/currentness owner; tests may substitute its HTTP boundary. */
  resolveAutomationEncryptionFn?: (credentials: StoredCredentials) => Promise<AvailableAutomationAccountEncryptionV1>;
}>;

const DEFAULT_DEPS: AutomationCommandDeps = {
  readCredentialsFn: async (serverId) => {
    const persistence = await import('@/persistence');
    return serverId ? await persistence.readStoredCredentialsForServerId(serverId) : await persistence.readCredentials();
  },
  listAutomationDefinitionsFn: async (params) => (
    await import('@/api/automations')
  ).listAutomationDefinitions(params),
  createExecutorFn: async (params) => (await import('@/session/actions/createCliActionExecutorFromCredentials'))
    .createCliActionExecutorFromCredentials(params),
  resolveAutomationEncryptionFn: async (credentials) => (
    await import('@/session/actions/workflowTriggers')
  ).createCliAutomationEncryptionResolver({ credentials })(),
};



function parseListArgs(args: readonly string[]): Readonly<{ cursor: string | null }> {
  const usage = 'Usage: happier automation list [--cursor <opaque>] [--json]';
  assertCommandArguments(args, {
    usage,
    startIndex: 1,
    booleanFlags: ['--json'],
    valueFlags: ['--cursor'],
    inlineValueFlags: [],
    maxPositionals: 0,
  });
  const cursor = readRawFlagValue(args, '--cursor');
  if (cursor !== null && cursor.trim().length === 0) throw new Error(usage);
  return { cursor };
}

async function parseRunArgs(args: readonly string[]): Promise<Readonly<{
  automationId: string;
  idempotencyKey: string | null;
}>> {
  const positionals: string[] = [];
  let idempotencyKey: string | null = null;
  for (let index = 1; index < args.length; index += 1) {
    const value = args[index] ?? '';
    if (value === '--json') continue;
    if (value === '--idempotency-key') {
      const next = args[index + 1]?.trim();
      if (!next || next.startsWith('-')) throw new Error('Missing value for --idempotency-key');
      idempotencyKey = next;
      index += 1;
      continue;
    }
    if (value.startsWith('--idempotency-key=')) {
      idempotencyKey = value.slice('--idempotency-key='.length).trim();
      if (!idempotencyKey) throw new Error('Missing value for --idempotency-key');
      continue;
    }
    if (value.startsWith('-')) throw new Error(`Unknown automation run option: ${value}`);
    positionals.push(value.trim());
  }
  if (positionals.length !== 1 || !positionals[0]) {
    throw new Error('Usage: happier automation run <automation-id> [--idempotency-key <key>] [--json]');
  }
  if (idempotencyKey) {
    const { AutomationManualIdempotencyKeyV1Schema } = await import('@happier-dev/protocol/automations/automationOccurrenceV1');
    const parsedKey = AutomationManualIdempotencyKeyV1Schema.safeParse(idempotencyKey);
    if (!parsedKey.success) {
      throw new Error('--idempotency-key must be NFC-normalized and at most 191 UTF-8 bytes');
    }
    idempotencyKey = parsedKey.data;
  }
  return { automationId: positionals[0], idempotencyKey };
}

function parsePauseOrResumeArgs(
  subcommand: 'pause' | 'resume',
  args: readonly string[],
): Readonly<{
  automationId: string;
  triggerId: string | null;
  expectedRevision: number | null;
}> {
  const usage = `Usage: happier automation ${subcommand} <automation-id> [--trigger-id <id>] [--expected-revision <n>] [--json]`;
  assertCommandArguments(args, {
    usage,
    startIndex: 1,
    booleanFlags: ['--json'],
    valueFlags: ['--trigger-id', '--expected-revision'],
    inlineValueFlags: [],
    maxPositionals: 1,
  });
  const positionals: string[] = [];
  for (let index = 1; index < args.length; index += 1) {
    const token = args[index] ?? '';
    if (token === '--json') continue;
    if (token === '--trigger-id' || token === '--expected-revision') {
      index += 1;
      continue;
    }
    if (token.startsWith('--trigger-id=') || token.startsWith('--expected-revision=')) continue;
    if (token.startsWith('-')) throw new Error(usage);
    positionals.push(token.trim());
  }
  if (positionals.length !== 1 || !positionals[0]) throw new Error(usage);
  const triggerId = readRawFlagValue(args, '--trigger-id');
  if (triggerId !== null && triggerId.trim().length === 0) throw new Error(usage);
  const rawRevision = readRawFlagValue(args, '--expected-revision');
  let expectedRevision: number | null = null;
  if (rawRevision !== null) {
    if (!/^\d+$/u.test(rawRevision.trim())) throw new Error(usage);
    expectedRevision = Number(rawRevision.trim());
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw new Error(usage);
  }
  return {
    automationId: positionals[0],
    triggerId: triggerId !== null ? triggerId.trim() : null,
    expectedRevision,
  };
}

async function parseWatchPrArgs(args: readonly string[]) {
  const usage = `Usage: ${WATCH_PR_COMMAND_USAGE}`;
  assertCommandArguments(args, {
    usage, startIndex: 1, booleanFlags: ['--json', '--once'],
    valueFlags: ['--session', '--workflow', '--on', '--by'], inlineValueFlags: [], maxPositionals: 0,
  });
  const date = readRawFlagValue(args, '--by');
  if (!args.includes('--once') || date === null || !/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/u.test(date)) {
    throw new Error(usage);
  }
  const { WorkflowTriggerAddRequestV1Schema } = await import('@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1');
  const parsed = WorkflowTriggerAddRequestV1Schema.safeParse({
    lifetimeSession: { sessionId: readRawFlagValue(args, '--session') },
    workflow: readRawFlagValue(args, '--workflow'),
    trigger: { kind: readRawFlagValue(args, '--on'), enabled: true,
      deadline: { kind: 'once', scheduledAt: Date.parse(date) } },
  });
  if (!parsed.success) throw new Error(usage);
  return parsed.data;
}

async function materializeAutomationListDisplays(
  result: AutomationDefinitionListResponse,
  resolveEncryption: (credentials: StoredCredentials) => Promise<AvailableAutomationAccountEncryptionV1>,
  credentials: StoredCredentials,
): Promise<AutomationDefinitionListResponse> {
  const [
    { hasPrivateAutomationDefinitionDisplayCarrierV1, readAutomationDefinitionDisplayV1 },
    { sameAutomationAccountContentIdentityV1 },
  ] = await Promise.all([
    import('@happier-dev/protocol/automations/automationDefinitionDisplayReaderV1'),
    import('@happier-dev/protocol/automations/automationAccountCurrentnessV1'),
  ]);
  if (!result.automations.some(hasPrivateAutomationDefinitionDisplayCarrierV1)) return result;
  const opened = await resolveEncryption(credentials);
  const automations = result.automations.map(automation => {
    if (!hasPrivateAutomationDefinitionDisplayCarrierV1(automation)) return automation;
    const display = readAutomationDefinitionDisplayV1({ definition: automation, encryption: opened });
    if (display.kind !== 'available') {
      throw Object.assign(new Error('automation_stored_content_unavailable'), { code: 'automation_stored_content_unavailable' });
    }
    return { ...automation, name: display.display.name, description: display.display.description };
  });
  const current = await resolveEncryption(credentials);
  if (!sameAutomationAccountContentIdentityV1(opened.witness, current.witness)) {
    throw Object.assign(new Error('automation_stored_content_unavailable'), { code: 'automation_stored_content_unavailable' });
  }
  return { ...result, automations };
}

export async function handleAutomationCommand(
  args: string[],
  deps: AutomationCommandDeps = DEFAULT_DEPS,
): Promise<void> {
  const subcommand = args[0];
  if (!subcommand || subcommand === 'help' || subcommand === '--help' || subcommand === '-h') {
    showAutomationHelp();
    return;
  }
  if (
    subcommand !== 'list'
    && subcommand !== 'run'
    && subcommand !== 'pause'
    && subcommand !== 'resume'
    && subcommand !== 'watch-pr'
  ) {
    throw new Error(`Unknown automation subcommand: ${subcommand}`);
  }

  if (subcommand === 'list') {
    const parsed = parseListArgs(args);
    const { configuration } = await import('@/configuration');
    const credentials = await deps.readCredentialsFn(configuration.activeServerId);
    if (!credentials) {
      const error = new Error('Not authenticated. Run "happier auth login" first.');
      (error as Error & { code?: string }).code = 'not_authenticated';
      throw error;
    }
    const listed = await deps.listAutomationDefinitionsFn({
      token: credentials.token,
      ...(parsed.cursor !== null ? { cursor: parsed.cursor } : {}),
    });
    const result = await materializeAutomationListDisplays(listed,
      deps.resolveAutomationEncryptionFn ?? DEFAULT_DEPS.resolveAutomationEncryptionFn!, credentials);
    if (wantsJson(args)) {
      await printJsonEnvelope({ ok: true, kind: 'automation_list', data: result });
      return;
    }
    if (result.automations.length === 0) {
      console.log('No automations.');
    } else {
      for (const automation of result.automations) {
        const state = automation.enabled ? chalk.green('active') : chalk.yellow('paused');
        console.log(`${automation.id}\t${automation.name || '(unnamed)'}\t${state}`);
      }
    }
    if (result.nextCursor) {
      console.log(chalk.dim(
        `More automations are available. Continue with: happier automation list --cursor ${result.nextCursor}`,
      ));
    }
    return;
  }

  const invocation = subcommand === 'watch-pr'
    ? { action: WORKFLOW_TRIGGER_ADD_ACTION_ID, input: await parseWatchPrArgs(args), kind: 'automation_watch_pr' as const } as const
    : subcommand === 'pause' || subcommand === 'resume'
      ? {
          action: 'workflow.trigger.update' as const,
          input: parsePauseOrResumeArgs(subcommand, args),
          enabled: subcommand === 'resume',
          kind: subcommand === 'pause' ? 'automation_pause' as const : 'automation_resume' as const,
        } as const
      : { action: 'workflow.trigger.run_now' as const, input: await parseRunArgs(args), kind: 'automation_run' as const } as const;
  const [{ configuration }, { resolveServerHttpBaseUrl }] = await Promise.all([
    import('@/configuration'),
    import('@/api/client/serverHttpBaseUrl'),
  ]);
  const serverId = configuration.activeServerId;
  const serverApiUrl = resolveServerHttpBaseUrl();
  const credentials = await deps.readCredentialsFn(serverId);
  if (!credentials) {
    const error = new Error('Not authenticated. Run "happier auth login" first.');
    (error as Error & { code?: string }).code = 'not_authenticated';
    throw error;
  }
  const executor = await deps.createExecutorFn({ credentials, serverId, serverApiUrl });
  const actionContext = () => ({
    surface: 'cli' as const,
    authority: 'present_user' as const,
    actionCaller: { kind: 'host' as const },
    serverId,
    actionRequestId: randomUUID(),
  });
  let actionInput: unknown;
  if (invocation.kind === 'automation_watch_pr') {
    actionInput = invocation.input;
  } else if (invocation.kind === 'automation_run') {
    actionInput = {
      automationId: invocation.input.automationId,
      ...(invocation.input.idempotencyKey ? { idempotencyKey: invocation.input.idempotencyKey } : {}),
    };
  } else {
    let expectedRevision = invocation.input.expectedRevision;
    if (expectedRevision === null) {
      const listed = await executor.execute(
        'workflow.trigger.list',
        { automationId: invocation.input.automationId },
        actionContext(),
      );
      if (!listed.ok) {
        throw Object.assign(new Error(listed.error), {
          code: listed.errorCode,
          actionFailure: true,
          ...(listed.details === undefined ? {} : { details: listed.details }),
        });
      }
      const { WorkflowActionOutputSchemasV1 } = await import('@happier-dev/protocol/workflows/actionsV1');
      const parsedList = WorkflowActionOutputSchemasV1['workflow.trigger.list'].parse(listed.result);
      const currentSet = parsedList.sets.find((set) => set.automationId === invocation.input.automationId);
      if (!currentSet) {
        throw Object.assign(new Error('automation_not_found'), { code: 'automation_not_found', actionFailure: true });
      }
      expectedRevision = currentSet.revision;
    }
    actionInput = {
      automationId: invocation.input.automationId,
      ...(invocation.input.triggerId ? { triggerId: invocation.input.triggerId } : {}),
      expectedRevision,
      patch: { enabled: invocation.enabled },
    };
  }
  const outcome = await executor.execute(invocation.action, actionInput, actionContext());
  if (!outcome.ok) {
    throw Object.assign(new Error(outcome.error), { code: outcome.errorCode, actionFailure: true,
      ...(outcome.details === undefined ? {} : { details: outcome.details }) });
  }
  const [{ tryHandleApprovalRequestCreated }, { WorkflowActionOutputSchemasV1 }] = await Promise.all([
    import('@/cli/commands/session/shared/tryHandleApprovalRequestCreated'),
    import('@happier-dev/protocol/workflows/actionsV1'),
  ]);
  if (await tryHandleApprovalRequestCreated({ envelopeKind: invocation.kind, json: wantsJson(args), result: outcome.result })) return;
  if (invocation.kind === 'automation_watch_pr') {
    const receipt = WorkflowActionOutputSchemasV1[WORKFLOW_TRIGGER_ADD_ACTION_ID].parse(outcome.result);
    if (wantsJson(args)) await printJsonEnvelope({ ok: true, kind: invocation.kind, data: receipt });
    else {
      console.log(chalk.green(`Saved PR watch ${receipt.triggerId ?? receipt.set.automationId}`));
      if (receipt.postWriteFailure) console.log(chalk.yellow(`PR binding needs attention (${receipt.postWriteFailure.errorCode}).`));
    }
    return;
  }
  if (invocation.kind === 'automation_pause' || invocation.kind === 'automation_resume') {
    const receipt = WorkflowActionOutputSchemasV1['workflow.trigger.update'].parse(outcome.result);
    if (wantsJson(args)) {
      await printJsonEnvelope({ ok: true, kind: invocation.kind, data: receipt });
      return;
    }
    console.log(chalk.green(
      invocation.kind === 'automation_pause'
        ? `Paused automation ${receipt.set.automationId}`
        : `Resumed automation ${receipt.set.automationId}`,
    ));
    return;
  }
  const receipt = WorkflowActionOutputSchemasV1['workflow.trigger.run_now'].parse(outcome.result);
  if (wantsJson(args)) {
    await printJsonEnvelope({ ok: true, kind: 'automation_run', data: receipt });
    return;
  }
  console.log(chalk.green(`Queued automation run ${receipt.run.id}`));
}

export async function handleAutomationCliCommand(context: CommandContext): Promise<void> {
  const args = context.args.slice(1);
  try {
    await handleAutomationCommand(args);
  } catch (error) {
    if (wantsJson(args)) {
      const { mapUnknownErrorToControlError } = await import('@/cli/control/controlErrorMapping');
      const mapped = mapUnknownErrorToControlError(error);
      const failure = error !== null && typeof error === 'object' && 'actionFailure' in error && error.actionFailure === true
        && 'code' in error && typeof error.code === 'string' ? error : null;
      await printJsonEnvelope({
        ok: false,
        kind: args[0] === 'list'
          ? 'automation_list'
          : args[0] === 'pause'
            ? 'automation_pause'
            : args[0] === 'resume'
              ? 'automation_resume'
              : args[0] === 'watch-pr'
                ? 'automation_watch_pr'
                : 'automation_run',
        error: { code: failure?.code ?? mapped.code, ...(mapped.message ? { message: mapped.message } : {}),
          ...(failure && 'details' in failure ? { details: failure.details } : {}) },
      }, { exitCode: failure ? 1 : mapped.unexpected ? 2 : 1 });
      return;
    }
    console.error(fail(error instanceof Error ? error.message : 'Unknown error'));
    process.exitCode = 1;
  }
}
