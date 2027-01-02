import chalk from 'chalk';
import { ExecutionRunGetResponseAnswerSchema, ExecutionRunListResponseSchema, ExecutionRunStartResponseSchema, ExecutionRunStopResponseSchema, ExecutionRunWaitResultSchema, type ExecutionRunPublicState } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { ExecutionRunTurnStreamCancelResponseSchema, ExecutionRunTurnStreamReadResponseSchema, ExecutionRunTurnStreamStartResponseSchema } from '@happier-dev/protocol/execution/runs/streaming';
import { readExecutionRunEmptyPoolRef } from '@happier-dev/protocol/execution/runs/requestedConfiguration';
import { describePoolWithoutAccountV1 } from '@happier-dev/protocol/connect/connectedServiceAuthGroupMemberRuntimeStatePolicy';
import { sameQualifiedConnectedAccountGroupRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountProjectionsV4';
import { isExecutionRunTerminalStatus } from '@happier-dev/protocol/execution/runs/waitForTerminal';

import type { ActionCliPresentation } from '@/cli/actions/commandPresentation';
import { ACTION_CLI_ENVELOPE_KINDS } from '@/cli/actions/commandPresentationMetadata';
import { printJsonEnvelope, writeJsonStdout } from '@/cli/output/jsonEnvelope';
import { terminalText } from '@/cli/output/terminalText';

function readRecord(value: unknown): Readonly<Record<string, unknown>> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Readonly<Record<string, unknown>>
    : {};
}

function readInputString(input: Readonly<Record<string, unknown>>, key: string): string {
  const value = input[key];
  return typeof value === 'string' ? value : '';
}

function fixedEnvelopeKind(kind: string): NonNullable<ActionCliPresentation['envelopeKind']> {
  return () => kind;
}

function printRunsWaitingForSetupAnswer(input: Readonly<Record<string, unknown>>, runs: readonly ExecutionRunPublicState[]): void {
  const place = readInputString(input, 'sessionId') ? 'in Happier, in this Session' : 'in Happier';
  for (const run of runs) {
    if (run.waitingFor !== 'project_setup_answer') continue;
    console.log(chalk.yellow('!'), `Run ${run.runId} waits for an answer about the setup steps. The person who started it can answer ${place}.`);
  }
}

const runStartContentOmissionLabels = {
  skill: 'Skills',
  prompt_library: 'prompt library',
  mcp_server: 'MCP servers',
  git_identity: 'Git identity',
  project_setup: 'Project setup',
} satisfies Record<NonNullable<ExecutionRunPublicState['startContentOmissions']>[number], string>;

function printRunStartContentOmissions(run: Pick<ExecutionRunPublicState, 'runId' | 'startContentOmissions'>): void {
  if (!run.startContentOmissions?.length) return;
  const omissions = new Set<string>(run.startContentOmissions);
  const names = Object.entries(runStartContentOmissionLabels)
    .filter(([kind]) => omissions.has(kind))
    .map(([, name]) => name);
  console.log(chalk.yellow('!'), chalk.yellow(terminalText(
    `Run ${run.runId} started without: ${names.join(', ')}. They couldn't come along to its computer.`,
  )));
}

export const EXECUTION_RUN_LIST_PRESENTATION: ActionCliPresentation = {
  envelopeKind: fixedEnvelopeKind(ACTION_CLI_ENVELOPE_KINDS['execution.run.list']),
  presentSuccess: async (payload, context) => {
    const result = ExecutionRunListResponseSchema.parse(payload);
    if (context.json) {
      await printJsonEnvelope({
        ok: true,
        kind: 'session_run_list',
        data: { sessionId: readInputString(context.input, 'sessionId'), ...result },
      });
      return true;
    }
    console.log(chalk.green('✓'), 'execution runs listed');
    printRunsWaitingForSetupAnswer(context.input, result.runs);
    for (const run of result.runs) printRunStartContentOmissions(run);
    await writeJsonStdout(result, { pretty: true });
    return true;
  },
};

export const EXECUTION_RUN_GET_PRESENTATION: ActionCliPresentation = {
  envelopeKind: fixedEnvelopeKind(ACTION_CLI_ENVELOPE_KINDS['execution.run.get']),
  presentSuccess: async (payload, context) => {
    const result = ExecutionRunGetResponseAnswerSchema.parse(payload);
    if (context.json) {
      await printJsonEnvelope({
        ok: true,
        kind: 'session_run_get',
        data: { sessionId: readInputString(context.input, 'sessionId'), ...result },
      });
      return true;
    }
    console.log(chalk.green('✓'), 'execution run fetched');
    printRunsWaitingForSetupAnswer(context.input, [result.run]);
    printRunStartContentOmissions(result.run);
    const pool = readExecutionRunEmptyPoolRef(result.run);
    if (pool && context.readConnectedAccountsProfile) {
      const profile = await context.readConnectedAccountsProfile().catch(() => undefined);
      const poolName = profile && profile.id === result.run.startedByAccountId
        ? profile.connectedAccountGroupsV4.find(group => sameQualifiedConnectedAccountGroupRef(group.ref, pool))?.displayName
        : undefined;
      if (poolName) console.log(chalk.yellow('!'), terminalText(describePoolWithoutAccountV1(poolName)));
    }
    await writeJsonStdout(result, { pretty: true });
    return true;
  },
};

export const EXECUTION_RUN_START_PRESENTATION: ActionCliPresentation = {
  envelopeKind: fixedEnvelopeKind(ACTION_CLI_ENVELOPE_KINDS['execution.run.start']),
  presentSuccess: async (payload, context) => {
    const result = ExecutionRunStartResponseSchema.parse(payload);
    const backendTarget = readRecord(context.input.backendTarget);
    if (context.json) {
      await printJsonEnvelope({
        ok: true,
        kind: 'session_run_start',
        data: {
          sessionId: readInputString(context.input, 'sessionId'),
          ...result,
          intent: context.input.intent,
          backendId: backendTarget.backendId,
          backendTarget: context.input.backendTarget,
        },
      });
      return true;
    }
    console.log(chalk.green('✓'), 'execution run started');
    printRunStartContentOmissions(result);
    await writeJsonStdout(result, { pretty: true });
    return true;
  },
};

export const EXECUTION_RUN_STOP_PRESENTATION: ActionCliPresentation = {
  envelopeKind: fixedEnvelopeKind(ACTION_CLI_ENVELOPE_KINDS['execution.run.stop']),
  presentSuccess: async (payload, context) => {
    const result = ExecutionRunStopResponseSchema.parse({ ok: true, ...readRecord(payload) });
    const status = isExecutionRunTerminalStatus(result.status) ? result.status : undefined;
    if (context.json) {
      await printJsonEnvelope({
        ok: true,
        kind: 'session_run_stop',
        data: {
          sessionId: readInputString(context.input, 'sessionId'),
          runId: readInputString(context.input, 'runId'),
          stopped: status === undefined || status === 'cancelled',
          ...(status ? { status } : {}),
          ...(result.queuedPersonMessageCount === undefined ? {} : { queuedPersonMessageCount: result.queuedPersonMessageCount }),
        },
      });
      return true;
    }
    console.log(chalk.green('✓'), status ? `run ended (${status})` : 'stopped run');
    return true;
  },
};

export const EXECUTION_RUN_WAIT_PRESENTATION: ActionCliPresentation = {
  envelopeKind: fixedEnvelopeKind(ACTION_CLI_ENVELOPE_KINDS['execution.run.wait']),
  presentSuccess: async (payload, context) => {
    const result = ExecutionRunWaitResultSchema.parse({ ok: true, ...readRecord(payload) });
    if (!result.ok) throw new Error(`execution_run_wait_${result.code}`);
    const sessionId = readInputString(context.input, 'sessionId');
    if ('disposition' in result && result.disposition === 'observation_timeout') {
      if (context.json) {
        await printJsonEnvelope({
          ok: true,
          kind: 'session_run_wait',
          data: {
            sessionId,
            runId: result.runId,
            status: result.status,
            disposition: result.disposition,
            timeoutMs: result.timeoutMs,
            observedAtMs: result.observedAtMs,
            deadlineAtMs: result.deadlineAtMs,
            ...('result' in result ? { result: result.result } : {}),
          },
        });
        return true;
      }
      const observedStatus = result.status === 'running' ? 'is still running' : `was observed as ${result.status}`;
      console.log(chalk.yellow('!'), `observation ended after ${result.timeoutMs}ms: run ${result.runId} ${observedStatus}`);
      if ('result' in result) printRunStartContentOmissions(result.result.run);
      return true;
    }
    if ('disposition' in result) {
      const runId = result.result.run.runId;
      if (context.json) {
        await printJsonEnvelope({
          ok: true,
          kind: 'session_run_wait',
          data: { sessionId, runId, status: result.status, disposition: result.disposition, result: result.result },
        });
        return true;
      }
      if (result.disposition === 'needs_attention') {
        console.log(chalk.yellow('!'), `run ${runId} needs attention`);
      } else if (result.status === 'running' && !readInputString(context.input, 'condition')
        && !result.result.run.waitingFor) {
        const last = result.result.run.inputTurns?.last;
        if (last?.state === 'failed') console.log(chalk.red('!'), `run ${runId} turn failed`, last.error?.code ?? '');
        else if (last?.state === 'cancelled') console.log(chalk.yellow('!'), `run ${runId} turn stopped`);
        else console.log(chalk.green('✓'), `run ${runId} turn completed`);
      } else if (!result.result.run.waitingFor) {
        console.log(chalk.green('✓'), `run ${runId} snapshot: ${result.status}`);
      }
      printRunsWaitingForSetupAnswer(context.input, [result.result.run]);
      printRunStartContentOmissions(result.result.run);
      await writeJsonStdout(result.result, { pretty: true });
      return true;
    }
    if (context.json) {
      await printJsonEnvelope({
        ok: true,
        kind: 'session_run_wait',
        data: {
          sessionId,
          runId: readInputString(context.input, 'runId'),
          status: result.status,
          ...(result.result.run.startContentOmissions
            ? { startContentOmissions: result.result.run.startContentOmissions }
            : {}),
        },
      });
      return true;
    }
    console.log(chalk.green('✓'), `run finished: ${result.status}`);
    printRunStartContentOmissions(result.result.run);
    return true;
  },
};

function streamPresentation(params: Readonly<{
  kind: string;
  human: string;
  includePayload: boolean;
  fixed?: Readonly<Record<string, unknown>>;
  parsePayload: (payload: unknown) => Readonly<Record<string, unknown>>;
}>): ActionCliPresentation {
  return {
    envelopeKind: fixedEnvelopeKind(params.kind),
    presentSuccess: async (payload, context) => {
      const parsedPayload = params.parsePayload(payload);
      const data = {
        sessionId: readInputString(context.input, 'sessionId'),
        runId: readInputString(context.input, 'runId'),
        ...(typeof context.input.streamId === 'string' ? { streamId: context.input.streamId } : {}),
        ...(params.includePayload ? parsedPayload : {}),
        ...(params.fixed ?? {}),
      };
      if (context.json) {
        await printJsonEnvelope({ ok: true, kind: params.kind, data });
        return true;
      }
      console.log(chalk.green('✓'), params.human);
      if (params.includePayload) await writeJsonStdout(parsedPayload, { pretty: true });
      return true;
    },
  };
}

export const EXECUTION_RUN_STREAM_START_PRESENTATION = streamPresentation({
  kind: ACTION_CLI_ENVELOPE_KINDS['execution.run.stream.start'],
  human: 'run stream started',
  includePayload: true,
  parsePayload: (payload) => ExecutionRunTurnStreamStartResponseSchema.parse(payload),
});

export const EXECUTION_RUN_STREAM_READ_PRESENTATION = streamPresentation({
  kind: ACTION_CLI_ENVELOPE_KINDS['execution.run.stream.read'],
  human: 'run stream read',
  includePayload: true,
  parsePayload: (payload) => ExecutionRunTurnStreamReadResponseSchema.parse(payload),
});

export const EXECUTION_RUN_STREAM_CANCEL_PRESENTATION = streamPresentation({
  kind: ACTION_CLI_ENVELOPE_KINDS['execution.run.stream.cancel'],
  human: 'run stream cancelled',
  includePayload: false,
  fixed: { cancelled: true },
  parsePayload: (payload) => ExecutionRunTurnStreamCancelResponseSchema.parse({ ok: true, ...readRecord(payload) }),
});
