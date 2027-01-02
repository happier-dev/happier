import chalk from 'chalk';

import { printJsonEnvelope } from '@/cli/output/jsonEnvelope';

import { WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { CompiledActionCliCommand } from './compileSingleCommand';
import { renderActionCliCommandHelp } from './singleCommandHelp';
import { actionCliEnvelopeKind, loadActionCliPresentation } from './commandPresentation';
import { secretCliArgumentError } from './privateInput';
import { ACTION_CLI_YES_FLAG } from './flags';
import { takesYesFlag } from './terminalConfirmationFlag';
import {
  ACTION_CLI_HELP_FLAGS,
  ACTION_CLI_JSON_OUTPUT_FLAG,
  ACTION_CLI_MACHINE_ID_FLAG,
  ACTION_CLI_SERVER_ID_FLAG,
  ACTION_CLI_WHOLE_INPUT_FLAG,
  actionCliCommandInputArgv,
  describeActionCliCommandFlags,
  parseActionCliInput,
} from './parseCommandInput';
import type {
  ActionCliExecutionDeps,
  ActionCliWorkspaceResolutionResult,
  resolveDefaultCliWorkspaceForCwd as ResolveDefaultCliWorkspaceForCwdFn,
} from './executeCommandRuntime';

export type { ActionCliExecutionDeps, ActionCliWorkspaceResolutionResult };

export async function resolveDefaultCliWorkspaceForCwd(
  params: Parameters<typeof ResolveDefaultCliWorkspaceForCwdFn>[0],
): Promise<ActionCliWorkspaceResolutionResult> {
  const { resolveDefaultCliWorkspaceForCwd: resolveRuntime } = await import('./executeCommandRuntime');
  return await resolveRuntime(params);
}

/**
 * CLI-owned transport flags. They route the invocation and never become Action
 * input, so they are removed before the Action parser sees a single token.
 */
const SERVER_TRANSPORT_VALUE_FLAG = ACTION_CLI_SERVER_ID_FLAG;

function isHelpRequest(argv: readonly string[]): boolean {
  return hasFlagBeforeTerminator(argv, new Set(ACTION_CLI_HELP_FLAGS));
}

export function hasFlagBeforeTerminator(argv: readonly string[], flags: ReadonlySet<string>): boolean {
  for (const token of argv) {
    if (token === '--') return false;
    const name = token.includes('=') ? token.slice(0, token.indexOf('=')) : token;
    if (flags.has(name)) return true;
  }
  return false;
}

/** The exact Machine transport value, read without disturbing Action input. */
export function readTransportMachineId(command: CompiledActionCliCommand, argv: readonly string[]): string | null {
  if (!command.routesByTransportMachineId) return null;
  let selected: string | null = null;
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index] ?? '';
    if (token === '--') break;
    let value: string | null = null;
    const name = token.includes('=') ? token.slice(0, token.indexOf('=')) : token;
    if (!command.transportMachineIdFlags.includes(name)) continue;
    if (token === name) {
      const next = argv[index + 1];
      if (typeof next !== 'string' || next.startsWith('--')) {
        throw Object.assign(new Error(`Option ${name} requires a value.`), { code: 'invalid_arguments' });
      }
      value = next;
      index += 1;
    } else {
      value = token.slice(name.length + 1);
      if (!value) {
        throw Object.assign(new Error(`Option ${name} requires a value.`), { code: 'invalid_arguments' });
      }
    }
    if (value === null) continue;
    if (selected !== null) {
      throw Object.assign(new Error(`Provide ${ACTION_CLI_MACHINE_ID_FLAG} once.`), { code: 'invalid_arguments' });
    }
    selected = value;
  }
  return selected;
}

export function commandTransportValueFlags(command: CompiledActionCliCommand): readonly string[] {
  return [
    ...(command.routesByTransportMachineId ? [...command.transportMachineIdFlags, ...command.transportProjectTargetFlags] : []),
    ...(command.acceptsServerId ? [SERVER_TRANSPORT_VALUE_FLAG] : []),
  ];
}

/**
 * Removes CLI-owned tokens while preserving argv order and every remaining byte.
 * `--` and everything after it survives, so a flag-looking literal message stays
 * a literal.
 */
export function stripTransportTokens(
  command: CompiledActionCliCommand,
  tokens: readonly string[],
): readonly string[] {
  const transportValueFlags = commandTransportValueFlags(command);
  const takesYes = takesYesFlag(command);
  const kept: string[] = [];
  let positionalOnly = false;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] ?? '';
    if (positionalOnly) { kept.push(token); continue; }
    if (token === '--') { positionalOnly = true; kept.push(token); continue; }
    const name = token.includes('=') ? token.slice(0, token.indexOf('=')) : token;
    if (takesYes && token === ACTION_CLI_YES_FLAG) continue;
    if (name === ACTION_CLI_JSON_OUTPUT_FLAG || ACTION_CLI_HELP_FLAGS.includes(name as typeof ACTION_CLI_HELP_FLAGS[number])) continue;
    if (transportValueFlags.includes(name)) {
      if (!token.includes('=')) index += 1;
      continue;
    }
    kept.push(token);
  }
  return kept;
}

async function resolveEnvelopeKind(command: CompiledActionCliCommand): Promise<string> {
  const presentation = await loadActionCliPresentation(command.actionId);
  return presentation?.envelopeKind?.(command) ?? actionCliEnvelopeKind(command.path);
}

export async function reportActionCliInputFailure(params: Readonly<{
  command: CompiledActionCliCommand;
  json: boolean;
  code: string;
  message: string;
  help: string | null;
}>): Promise<void> {
  if (params.json) {
    const kind = await resolveEnvelopeKind(params.command);
    await printJsonEnvelope(
      {
        ok: false,
        kind,
        error: {
          code: params.code,
          ...(params.message ? { message: params.message } : {}),
        },
      },
      { exitCode: 1 },
    );
    return;
  }
  console.error(chalk.red('Error:'), params.message || params.code);
  if (params.help) console.error(params.help);
  process.exitCode = 1;
}

/**
 * Runs one compiled friendly Action command end to end: parse, bind, canonical
 * validation, invocation, presentation.
 *
 * Friendly input is validated before loading runtime execution modules or
 * authenticating. Inputs that require live secret custody or authenticated
 * metadata are prepared with that same executor and validated canonically
 * before invocation. The command's presenter only sees an already executed
 * canonical result.
 */
export async function runCompiledActionCliCommand(params: Readonly<{
  command: CompiledActionCliCommand;
  /** Full argv for this command, starting at its first path segment. */
  argv: readonly string[];
  signal?: AbortSignal;
  deps?: Partial<ActionCliExecutionDeps>;
  /** Consume one already validated success without changing or replaying the Action. */
  consumeSuccess?: (payload: unknown) => boolean | Promise<boolean>;
  /** The generated shell-bridge marker, resolved to this exact Session before invocation. */
  agentBridgeSessionId?: string;
  /** The person already confirmed this in the flow that runs it; an Ask is answered without a second question. */
  confirmedByPerson?: boolean;
}>): Promise<void> {
  const { command } = params;
  const json = hasFlagBeforeTerminator(params.argv, new Set([ACTION_CLI_JSON_OUTPUT_FLAG]));
  let cachedHelp: string | null = null;
  const getHelp = (): string => {
    cachedHelp ??= renderActionCliCommandHelp(command);
    return cachedHelp;
  };

  if (isHelpRequest(params.argv)) {
    const help = getHelp();
    if (json) {
      const kind = await resolveEnvelopeKind(command);
      await printJsonEnvelope({ ok: true, kind, data: { help } });
      return;
    }
    console.log(help);
    return;
  }

  const inputTokens = stripTransportTokens(command, actionCliCommandInputArgv(command, params.argv));
  const secretError = secretCliArgumentError(command.spec, command, inputTokens);
  if (secretError) {
    await reportActionCliInputFailure({
      command,
      json,
      code: 'invalid_arguments',
      message: secretError,
      help: json ? null : getHelp(),
    });
    return;
  }

  const parsed = parseActionCliInput(command, inputTokens);
  if (!parsed.ok) {
    await reportActionCliInputFailure({
      command,
      json,
      code: parsed.code,
      message: parsed.message,
      help: json ? null : getHelp(),
    });
    return;
  }

  const { runParsedActionCliCommand } = await import('./executeCommandRuntime');
  await runParsedActionCliCommand({
    command,
    argv: params.argv,
    json,
    parsed,
    getHelp,
    ...(params.signal ? { signal: params.signal } : {}),
    ...(params.deps ? { deps: params.deps } : {}),
    ...(params.consumeSuccess ? { consumeSuccess: params.consumeSuccess } : {}),
    ...(params.agentBridgeSessionId !== undefined ? { agentBridgeSessionId: params.agentBridgeSessionId } : {}),
    ...(params.confirmedByPerson ? { confirmedByPerson: true } : {}),
  });
}

/**
 * The argv policy one compiled command accepts, exposed so an outer argument
 * assertion never restates a flag list the compiler already owns.
 */
export function describeCompiledActionCliCommandArgvPolicy(command: CompiledActionCliCommand): Readonly<{
  booleanFlags: readonly string[];
  valueFlags: readonly string[];
}> {
  const flags = describeActionCliCommandFlags(command);
  return Object.freeze({
    booleanFlags: Object.freeze([ACTION_CLI_JSON_OUTPUT_FLAG, ...ACTION_CLI_HELP_FLAGS, ...(takesYesFlag(command) ? [ACTION_CLI_YES_FLAG] : []), ...flags.booleanFlags]),
    valueFlags: Object.freeze([
      ...command.transportMachineIdFlags,
      ...command.transportProjectTargetFlags,
      ...(command.acceptsServerId ? [SERVER_TRANSPORT_VALUE_FLAG] : []),
      ACTION_CLI_WHOLE_INPUT_FLAG,
      ...flags.valueFlags,
    ]),
  });
}
