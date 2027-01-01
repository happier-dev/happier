import type { SessionModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import chalk from 'chalk';

import { readProviderConnectionFlag } from '@/cli/commands/session/shared/readProviderConnectionFlag';

import type { AgentId } from '@happier-dev/agents';
import { areSameAgentRoutingIdentity } from '@happier-dev/agents/runtime/identity/routing';
import { DEFAULT_AGENT_ID } from '@happier-dev/protocol/agents/defaultAgent';
import { readBundledAgentNativeCliOptionGrammar } from '@/plugins/projection/registry/bundledAgentNativeCliOptions';
import type { AgentCliSessionCommandBuildInputV1 } from '@happier-dev/plugin-sdk/agents/runtime';
import { parseAgentPermissionIntentV1Alias } from '@happier-dev/protocol/runtime/permissionIntentV1';
import { SessionCreationCorrespondenceV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { SessionCreationTagV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { deserializeSessionModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import { MachinePoolSelectionOriginV1Schema } from '@happier-dev/protocol/machines/pools/selectionOriginV1';
import { readNonBlankOpaqueIdentifier } from '@happier-dev/protocol/strings/opaqueIdentifier';
import type { SessionCreationCorrespondenceV1, MachinePoolSelectionOriginV1, SecretReferenceOverlayV1 } from '@happier-dev/protocol';
import { SESSION_PERMISSION_INTENT_INPUTS } from '@happier-dev/protocol/sessions/metadata/permission-modes';
import { SecretReferenceOverlayV1Schema } from '@happier-dev/protocol/profiles/secretReferenceOverlayV1';
import { SessionTeamCredentialBindingIntentsV1Schema } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';
import type { SessionTeamCredentialBindingIntentListV1 } from '@happier-dev/protocol/teams';

import { isPermissionMode, type PermissionMode } from '@/api/permissionModes';
import {
  deserializeNativeForkSourceV1,
  type NativeForkSource,
} from '@/session/shared/spawnSessionContract';

import { parseConnectedServicesLaunchAuth } from './connectedServicesLaunchAuth';
import { isRootPromptFlag, ROOT_PROMPT_FLAG } from './processArgs';

export type RootPrompt = Readonly<{ index: number; argumentCount: number; text: string }>;

export function readRootPrompt(args: readonly string[], controlArgs: readonly string[]): RootPrompt | undefined {
  let prompt: RootPrompt | undefined;
  for (const [index, flag] of controlArgs.entries()) {
    if (!isRootPromptFlag(flag)) continue;
    if (prompt) throw new Error('--prompt can only be given once');
    const separate = flag === ROOT_PROMPT_FLAG;
    const text = separate ? args[index + 1] : flag.slice(ROOT_PROMPT_FLAG.length + 1);
    if (!text?.trim()) throw new Error('Missing value for --prompt (expected first message text)');
    if (text.startsWith('-')) {
      throw new Error('The prompt cannot start with a dash. Type dash-prefixed text after --.');
    }
    prompt = { index, argumentCount: separate ? 2 : 1, text };
  }
  return prompt;
}

/**
 * Partitions raw provider command arguments into Happier-owned session options
 * and provider-native passthrough arguments. This module is pure parsing only:
 * it performs no I/O beyond existing CLI error reporting and exits on invalid
 * Happier-owned values so callers do not launch sessions with ambiguous state.
 */
export interface ProviderSessionArgPartitionResult {
  readonly startedBy: 'daemon' | 'terminal' | undefined;
  readonly refreshSettings: boolean;
  readonly profileQuery: string | undefined;
  readonly connectedServicesAuthRaw: string | undefined;
  readonly connectedServicesAuthJsonRaw: string | undefined;
  readonly permissionMode: PermissionMode | undefined;
  readonly permissionModeUpdatedAt: number | undefined;
  readonly sessionModeId: string | undefined;
  readonly sessionModeUpdatedAt: number | undefined;
  readonly modelId: string | undefined;
  readonly providerConnectionId: string | undefined;
  readonly modelUpdatedAt: number | undefined;
  readonly modelSelection: SessionModelSelection | undefined;
  /** One-shot, value-free Saved Secret reference override for this launch. */
  readonly secretReferenceOverlay: SecretReferenceOverlayV1 | undefined;
  readonly existingSessionId: string | undefined;
  readonly resume: string | undefined;
  readonly nativeForkSource: NativeForkSource | undefined;
  /** Daemon-to-runner carrier; never forwarded to a provider CLI. */
  readonly sessionCreationTag: string | undefined;
  /** Daemon-to-runner immutable create-or-rejoin recipe; never provider passthrough. */
  readonly sessionCreationCorrespondence: SessionCreationCorrespondenceV1 | undefined;
  /** Daemon-to-runner informational origin for a fresh Session create. */
  readonly placementOrigin: MachinePoolSelectionOriginV1 | undefined;
  /** Daemon-to-runner mutable title for a fresh canonical Session create. */
  readonly initialTitle: string | undefined;
  readonly initialAccessFilePath: string | undefined;
  readonly primaryTeamId: string | null | undefined;
  readonly teamCredentialBindings: SessionTeamCredentialBindingIntentListV1 | undefined;
  readonly startingMode: string | undefined;
  readonly directory: string | undefined;
  readonly providerArgs: string[];
  readonly nativeArgs: readonly string[];
  readonly nativeOptionRefusal: string | undefined;
  /** What a person typed beside the options: the Session's first message. */
  readonly typedText: string | undefined;
  /** Options neither Happier nor the Agent's Session start reads. */
  readonly unsupportedOptions: readonly string[];
  /** Options typed here that the Agent's own Session start reads. */
  readonly agentSessionFlags: readonly string[];
  readonly helpRequested: boolean;
  readonly versionRequested: boolean;
  readonly versionFlag: string | undefined;
}

export interface ProviderSessionArgPartitionOptions {
  readonly args: readonly string[];
  readonly providerSubcommand?: AgentId | string | null;
  readonly explicitProviderSubcommand?: boolean;
  readonly rootPrompt?: RootPrompt;
  /** Declared in the Agent's manifest (`cli.commandPolicy.sessionFlags`). */
  readonly agentSessionFlags?: readonly string[];
  readonly directoryFlags?: readonly string[];
  readonly forwardModelFlag?: boolean;
  readonly forwardResumeFlag?: boolean;
  readonly yoloProviderArgs?: readonly string[];
  readonly versionFlags?: readonly string[];
}

/** Projects Happier's parsed arguments into the Agent-owned public command input. */
export function buildAgentCliSessionCommandBuildInput(params: Readonly<{
  settings: Readonly<Record<string, unknown>>;
  processEnv: NodeJS.ProcessEnv | Readonly<Record<string, string | undefined>>;
  startedBy: 'terminal' | 'daemon';
  isExplicitCliSubcommand: boolean;
  parsed: ProviderSessionArgPartitionResult;
}>): AgentCliSessionCommandBuildInputV1 {
  return Object.freeze({
    isExplicitCliSubcommand: params.isExplicitCliSubcommand,
    parsed: Object.freeze({
      ...(params.parsed.startingMode === undefined
        ? {}
        : { startingMode: params.parsed.startingMode }),
      ...(params.parsed.directory === undefined
        ? {}
        : { directory: params.parsed.directory }),
      ...(params.parsed.resume === undefined
        ? {}
        : { resume: params.parsed.resume }),
      agentArgs: Object.freeze([...(params.parsed.nativeArgs.length ? params.parsed.agentSessionFlags : params.parsed.providerArgs)]),
    }),
    settings: params.settings,
    // The daemon/catalog owner resolves the exact scope-qualified Agent
    // Settings immediately before invoking the Agent callback. The transport
    // still carries the public shape so every realm validates one contract;
    // this pre-resolution producer therefore contributes the truthful empty
    // projection rather than an old flat or optional spelling.
    pluginSettings: Object.freeze({}),
    environment: Object.freeze(Object.fromEntries(
      Object.entries(params.processEnv).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
    )),
    startOrigin: params.startedBy,
  });
}

const PERMISSION_MODE_FLAG = '--permission-mode';
const AGENT_MODE_FLAG = '--agent-mode';
const MODEL_FLAG = '--model';
const AUTH_FLAG = '--auth';
const AUTO_PERMISSION_FLAG = '--auto';
const YOLO_PERMISSION_FLAG = '--yolo';
const HELP_FLAGS = new Set(['-h', '--help']);
// A real terminal starts an Agent from its manifest, before any plugin runtime can add to these.
const DEFAULT_DIRECTORY_FLAGS = ['-C', '--cd'] as const;
const DEFAULT_YOLO_FLAGS = ['--dangerously-skip-permissions'] as const;
const DEFAULT_VERSION_FLAGS = ['-v', '--version'] as const;

const PERMISSION_MODE_EXAMPLES = [
  '--permission-mode read_only',
  '--permission-mode auto',
  '--permission-mode yolo',
] as const;

function parsePermissionModeAlias(raw: string): PermissionMode | null {
  const parsed = parseAgentPermissionIntentV1Alias(raw);
  return parsed && isPermissionMode(parsed) ? parsed : null;
}

function exitWithMissingValue(flag: string, expected: string): never {
  console.error(chalk.red(`Missing value for ${flag} (expected: ${expected})`));
  process.exit(1);
}

function readRequiredNext(args: readonly string[], index: number, flag: string, expected: string): string {
  const next = args[index + 1];
  if (typeof next !== 'string' || next.startsWith('-')) {
    exitWithMissingValue(flag, expected);
  }
  return next;
}

function parseSessionControlTimestamp(raw: string, flag: string): number {
  const parsedAt = Number(raw);
  // A stored session control has zero until somebody first chooses it, as released 0.2 writes it.
  if (!raw.trim() || !Number.isFinite(parsedAt) || parsedAt < 0) {
    console.error(chalk.red(`Invalid ${flag} value: ${raw}. Expected a non-negative number (unix ms)`));
    process.exit(1);
  }
  return Math.floor(parsedAt);
}

function splitEqualsFlag(raw: string): { flag: string; value: string } | null {
  if (!raw.startsWith('-')) return null;
  const equalsIndex = raw.indexOf('=');
  if (equalsIndex < (raw.startsWith('--') ? 3 : 2)) return null;
  return {
    flag: raw.slice(0, equalsIndex),
    value: raw.slice(equalsIndex + 1),
  };
}

function normalizeOptionalValue(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function normalizeOptionalFlagValue(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || raw.startsWith('-')) return undefined;
  return normalizeOptionalValue(raw);
}

/**
 * The Agent minted its own resume id, so the runner reads it for presence and
 * keeps every byte the daemon passed on the command line.
 */
function readOpaqueIdentifierValue(raw: unknown): string | undefined {
  return readNonBlankOpaqueIdentifier(raw) ?? undefined;
}

function readOpaqueIdentifierFlagValue(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || raw.startsWith('-')) return undefined;
  return readOpaqueIdentifierValue(raw);
}

/**
 * Only host options that keep a fresh terminal Session on foreground admission.
 * Positional text, native syntax, and context overrides need full discovery.
 */
export function areForegroundSessionOptions(args: readonly string[]): boolean {
  let hasAuth = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === AUTO_PERMISSION_FLAG || arg === YOLO_PERMISSION_FLAG) continue;

    const equals = splitEqualsFlag(arg);
    const flag = equals?.flag ?? arg;
    if (flag !== PERMISSION_MODE_FLAG && flag !== AGENT_MODE_FLAG && flag !== MODEL_FLAG && flag !== AUTH_FLAG) return false;

    const raw = equals ? equals.value : args[index + 1];
    if (typeof raw !== 'string' || !normalizeOptionalFlagValue(raw)) return false;
    if (flag === PERMISSION_MODE_FLAG && !parsePermissionModeAlias(raw)) return false;
    if (flag === AUTH_FLAG) {
      if (hasAuth) return false;
      try {
        if (parseConnectedServicesLaunchAuth(raw).kind !== 'native') return false;
      } catch {
        return false;
      }
      hasAuth = true;
    }
    if (!equals) index += 1;
  }
  return true;
}

export function partitionProviderSessionArgs(
  opts: ProviderSessionArgPartitionOptions,
): ProviderSessionArgPartitionResult {
  const input =
    (opts.explicitProviderSubcommand ??
      Boolean(opts.providerSubcommand && opts.args[0] && areSameAgentRoutingIdentity(opts.args[0], opts.providerSubcommand)))
      ? opts.args.slice(1)
      : [...opts.args];
  const directoryFlags = new Set<string>(opts.directoryFlags ?? DEFAULT_DIRECTORY_FLAGS);
  const yoloFlags = new Set<string>(opts.yoloProviderArgs ?? DEFAULT_YOLO_FLAGS);
  const versionFlags = new Set(opts.versionFlags ?? DEFAULT_VERSION_FLAGS);
  const nativeOptions = readBundledAgentNativeCliOptionGrammar(opts.providerSubcommand ?? DEFAULT_AGENT_ID);

  let startedBy: 'daemon' | 'terminal' | undefined;
  let refreshSettings = false;
  let profileQuery: string | undefined;
  let connectedServicesAuthRaw: string | undefined;
  let connectedServicesAuthJsonRaw: string | undefined;
  let permissionMode: PermissionMode | undefined;
  let permissionModeUpdatedAt: number | undefined;
  let sessionModeId: string | undefined;
  let sessionModeUpdatedAt: number | undefined;
  let modelId: string | undefined;
  let providerConnectionId: string | null | undefined;
  let modelUpdatedAt: number | undefined;
  let modelSelection: SessionModelSelection | undefined;
  const secretReferenceOverlayBindings: Record<string, { ref: string; revision?: number }> = {};
  let existingSessionId: string | undefined;
  let resume: string | undefined;
  let nativeForkSource: NativeForkSource | undefined;
  let sessionCreationTag: string | undefined;
  let sessionCreationCorrespondence: SessionCreationCorrespondenceV1 | undefined;
  let placementOrigin: MachinePoolSelectionOriginV1 | undefined;
  let initialTitle: string | undefined;
  let initialAccessFilePath: string | undefined;
  let primaryTeamId: string | null | undefined;
  let teamCredentialBindings: SessionTeamCredentialBindingIntentListV1 | undefined;
  let startingMode: string | undefined;
  let directory: string | undefined;
  let helpRequested = false;
  let versionFlag: string | undefined;
  const providerArgs: string[] = [];
  const nativeArgs: string[] = [];
  let nativeOptionRefusal: string | undefined;
  const typedWords: string[] = [];
  const unsupportedOptions: string[] = [];
  const agentSessionFlags: string[] = [];

  for (let i = 0; i < input.length; i += 1) {
    if (i === opts.rootPrompt?.index) {
      i += opts.rootPrompt.argumentCount - 1;
      continue;
    }
    const arg = input[i];
    if (arg === '--') {
      providerArgs.push(...input.slice(i));
      typedWords.push(...input.slice(i + 1));
      break;
    }
    const equals = splitEqualsFlag(arg);
    const flag = equals?.flag ?? arg;
    const equalsValue = equals?.value;

    if (HELP_FLAGS.has(arg)) {
      helpRequested = true;
      providerArgs.push(arg);
      continue;
    }
    if (versionFlags.has(arg)) {
      versionFlag = arg;
      providerArgs.push(arg);
      continue;
    }

    if (arg === '--refresh-settings') {
      refreshSettings = true;
      continue;
    }

    if (arg === AUTO_PERMISSION_FLAG) {
      permissionMode = parsePermissionModeAlias('auto')!;
      continue;
    }

    if (yoloFlags.has(arg)) {
      permissionMode = 'yolo';
      providerArgs.push(arg);
      continue;
    }

    if (arg === YOLO_PERMISSION_FLAG) {
      permissionMode = 'yolo';
      providerArgs.push(...(opts.yoloProviderArgs ?? []));
      continue;
    }

    if (flag === '--started-by') {
      const raw = equalsValue ?? readRequiredNext(input, i, '--started-by', 'daemon|terminal');
      if (!equalsValue) i += 1;
      if (raw !== 'daemon' && raw !== 'terminal') {
        console.error(chalk.red(`Invalid --started-by value: ${raw}. Expected: daemon|terminal`));
        process.exit(1);
      }
      startedBy = raw;
      continue;
    }

    if (flag === '--profile' || flag === '--launch-profile') {
      const raw = equalsValue ?? input[i + 1];
      if (!equalsValue && typeof raw === 'string' && !raw.startsWith('-')) i += 1;
      profileQuery = equalsValue !== undefined ? normalizeOptionalValue(raw) : normalizeOptionalFlagValue(raw);
      continue;
    }

    if (flag === AUTH_FLAG || flag === '--connected-services') {
      if (connectedServicesAuthRaw !== undefined) {
        console.error(chalk.red('Choose only one of --auth or --connected-services.'));
        process.exit(1);
      }
      const raw = equalsValue ?? readRequiredNext(input, i, flag, 'default|native|cs:<id>');
      if (equalsValue === undefined) i += 1;
      connectedServicesAuthRaw = normalizeOptionalValue(raw) ?? exitWithMissingValue(flag, 'default|native|cs:<id>');
      continue;
    }

    if (flag === '--auth-json' || flag === '--connected-services-json') {
      if (connectedServicesAuthJsonRaw !== undefined) {
        console.error(chalk.red('Choose only one of --auth-json or --connected-services-json.'));
        process.exit(1);
      }
      const raw = equalsValue ?? readRequiredNext(input, i, flag, 'connected-service bindings JSON');
      if (equalsValue === undefined) i += 1;
      connectedServicesAuthJsonRaw = normalizeOptionalValue(raw) ?? exitWithMissingValue(flag, 'connected-service bindings JSON');
      continue;
    }

    if (flag === '--secret-ref') {
      const raw = equalsValue ?? readRequiredNext(
        input,
        i,
        '--secret-ref',
        'NAME=<personal-ref> or NAME=<shared-resource-ref>@<revision>',
      );
      if (!equalsValue) i += 1;
      const normalized = normalizeOptionalValue(raw)
        ?? exitWithMissingValue(
          '--secret-ref',
          'NAME=<personal-ref> or NAME=<shared-resource-ref>@<revision>',
        );
      const separator = normalized.indexOf('=');
      const name = separator === -1 ? '' : normalized.slice(0, separator);
      const refAndRevision = separator === -1 ? '' : normalized.slice(separator + 1);
      // `@` is not legal in a canonical Saved Secret reference, so the LAST
      // one unambiguously introduces the optional resource revision.
      const revisionSeparator = refAndRevision.lastIndexOf('@');
      const ref = revisionSeparator === -1 ? refAndRevision : refAndRevision.slice(0, revisionSeparator);
      const rawRevision = revisionSeparator === -1 ? null : refAndRevision.slice(revisionSeparator + 1);
      if (!name || !ref || Object.prototype.hasOwnProperty.call(secretReferenceOverlayBindings, name)) {
        console.error(chalk.red(
          `Invalid --secret-ref value: ${normalized}. Expected one NAME=<personal-ref> or NAME=<shared-resource-ref>@<revision> per requirement.`,
        ));
        process.exit(1);
      }
      const revision = rawRevision === null ? undefined : Number(rawRevision);
      if (revision !== undefined && (!Number.isSafeInteger(revision) || revision <= 0)) {
        console.error(chalk.red(`Invalid --secret-ref revision: ${rawRevision}. Expected a positive integer.`));
        process.exit(1);
      }
      secretReferenceOverlayBindings[name] = revision === undefined ? { ref } : { ref, revision };
      continue;
    }

    if (flag === PERMISSION_MODE_FLAG || arg === AUTO_PERMISSION_FLAG) {
      const raw = arg === AUTO_PERMISSION_FLAG ? 'auto' : equalsValue ?? readRequiredNext(input, i, PERMISSION_MODE_FLAG, SESSION_PERMISSION_INTENT_INPUTS.join('|'));
      if (arg !== AUTO_PERMISSION_FLAG && !equalsValue) i += 1;
      const parsed = parsePermissionModeAlias(raw);
      if (!parsed) {
        console.error(
          chalk.red(
            `Invalid --permission-mode value: ${raw}. Valid values: ${SESSION_PERMISSION_INTENT_INPUTS.join(', ')}. Examples: ${PERMISSION_MODE_EXAMPLES.join(
              ' | ',
            )}`,
          ),
        );
        process.exit(1);
      }
      permissionMode = parsed;
      continue;
    }

    if (flag === '--permission-mode-updated-at') {
      const raw = equalsValue ?? readRequiredNext(input, i, '--permission-mode-updated-at', 'unix ms timestamp');
      if (!equalsValue) i += 1;
      permissionModeUpdatedAt = parseSessionControlTimestamp(raw, '--permission-mode-updated-at');
      continue;
    }

    if (flag === AGENT_MODE_FLAG) {
      const raw = equalsValue ?? readRequiredNext(input, i, AGENT_MODE_FLAG, 'ACP session mode id');
      if (!equalsValue) i += 1;
      const normalized = normalizeOptionalValue(raw);
      if (!normalized) {
        console.error(chalk.red('Invalid --agent-mode value: empty'));
        process.exit(1);
      }
      sessionModeId = normalized;
      continue;
    }

    if (flag === '--agent-mode-updated-at') {
      const raw = equalsValue ?? readRequiredNext(input, i, '--agent-mode-updated-at', 'unix ms timestamp');
      if (!equalsValue) i += 1;
      sessionModeUpdatedAt = parseSessionControlTimestamp(raw, '--agent-mode-updated-at');
      continue;
    }

    if (flag === MODEL_FLAG) {
      const raw = equalsValue ?? readRequiredNext(input, i, MODEL_FLAG, 'model id');
      if (!equalsValue) i += 1;
      if (!raw.trim()) {
        console.error(chalk.red('Invalid --model value: empty'));
        process.exit(1);
      }
      modelId = raw;
      if (opts.forwardModelFlag) {
        if (equalsValue !== undefined) {
          providerArgs.push(arg);
        } else {
          providerArgs.push(arg, raw);
        }
      }
      continue;
    }

    if (flag === '--model-updated-at') {
      const raw = equalsValue ?? readRequiredNext(input, i, '--model-updated-at', 'unix ms timestamp');
      if (!equalsValue) i += 1;
      modelUpdatedAt = parseSessionControlTimestamp(raw, '--model-updated-at');
      continue;
    }

    if (flag === '--provider-connection') {
      const raw = equalsValue ?? readRequiredNext(input, i, '--provider-connection', 'provider connection id');
      if (!equalsValue) i += 1;
      try {
        const value = readProviderConnectionFlag(['--provider-connection', raw]);
        providerConnectionId = value == null ? value : ProviderConnectionIdSchema.parse(value);
      } catch {
        console.error(chalk.red('Invalid --provider-connection value'));
        process.exit(1);
      }
      continue;
    }

    if (flag === '--model-selection-v1') {
      const raw = equalsValue ?? readRequiredNext(input, i, '--model-selection-v1', 'base64url model selection');
      if (!equalsValue) i += 1;
      try {
        modelSelection = deserializeSessionModelSelection(raw);
      } catch {
        console.error(chalk.red('Invalid --model-selection-v1 value: expected canonical base64url model selection'));
        process.exit(1);
      }
      continue;
    }

    if (flag === '--existing-session') {
      const raw = equalsValue ?? input[i + 1];
      if (!equalsValue && typeof raw === 'string' && !raw.startsWith('-')) i += 1;
      existingSessionId = equalsValue !== undefined ? normalizeOptionalValue(raw) : normalizeOptionalFlagValue(raw);
      continue;
    }

    if (flag === '--resume' || flag === '-r') {
      const raw = equalsValue ?? input[i + 1];
      const hasValue = typeof raw === 'string' && !raw.startsWith('-');
      if (equalsValue === undefined && hasValue) i += 1;
      resume = equalsValue !== undefined ? readOpaqueIdentifierValue(raw) : readOpaqueIdentifierFlagValue(raw);
      if (resume === undefined) unsupportedOptions.push(flag);
      if (opts.forwardResumeFlag) {
        if (equalsValue !== undefined) {
          providerArgs.push(arg);
        } else if (hasValue) {
          providerArgs.push(arg, raw);
        } else {
          providerArgs.push(arg);
        }
      }
      continue;
    }

    if (flag === '--native-fork-source-v1') {
      if (nativeForkSource) {
        console.error(chalk.red('--native-fork-source-v1 may only be provided once'));
        process.exit(1);
      }
      const raw = equalsValue ?? readRequiredNext(
        input,
        i,
        '--native-fork-source-v1',
        'canonical native fork source',
      );
      if (!equalsValue) i += 1;
      try {
        nativeForkSource = deserializeNativeForkSourceV1(raw);
      } catch {
        console.error(chalk.red('Invalid --native-fork-source-v1 value'));
        process.exit(1);
      }
      continue;
    }

    if (flag === '--session-creation-tag-v1') {
      if (sessionCreationTag !== undefined) {
        console.error(chalk.red('--session-creation-tag-v1 may only be provided once'));
        process.exit(1);
      }
      const raw = equalsValue ?? readRequiredNext(
        input,
        i,
        '--session-creation-tag-v1',
        'canonical Session creation tag',
      );
      if (!equalsValue) i += 1;
      const parsed = SessionCreationTagV1Schema.safeParse(raw);
      if (!parsed.success) {
        console.error(chalk.red('Invalid --session-creation-tag-v1 value'));
        process.exit(1);
      }
      sessionCreationTag = parsed.data;
      continue;
    }

    if (flag === '--session-creation-correspondence-v1') {
      if (sessionCreationCorrespondence !== undefined) {
        console.error(chalk.red('--session-creation-correspondence-v1 may only be provided once'));
        process.exit(1);
      }
      const raw = equalsValue ?? readRequiredNext(
        input,
        i,
        '--session-creation-correspondence-v1',
        'canonical Session creation correspondence',
      );
      if (!equalsValue) i += 1;
      try {
        const value: unknown = JSON.parse(raw);
        sessionCreationCorrespondence = SessionCreationCorrespondenceV1Schema.parse(value);
      } catch {
        console.error(chalk.red('Invalid --session-creation-correspondence-v1 value'));
        process.exit(1);
      }
      continue;
    }

    if (flag === '--session-primary-team-id-v1') {
      if (primaryTeamId !== undefined) {
        console.error(chalk.red('--session-primary-team-id-v1 may only be provided once'));
        process.exit(1);
      }
      const raw = equalsValue ?? readRequiredNext(input, i, flag, 'initial Team context');
      if (!equalsValue) i += 1;
      try {
        const value: unknown = JSON.parse(raw);
        if (value !== null && (typeof value !== 'string' || value.length === 0)) throw new Error('Invalid Team context');
        primaryTeamId = value;
      } catch {
        console.error(chalk.red('Invalid --session-primary-team-id-v1 value'));
        process.exit(1);
      }
      continue;
    }

    if (flag === '--session-initial-access-file-v1') {
      if (initialAccessFilePath !== undefined) {
        console.error(chalk.red('--session-initial-access-file-v1 may only be provided once'));
        process.exit(1);
      }
      initialAccessFilePath = equalsValue ?? readRequiredNext(input, i, flag, 'protected initial access file');
      if (!equalsValue) i += 1;
      continue;
    }

    if (flag === '--session-team-credential-bindings-v1') {
      if (teamCredentialBindings !== undefined) {
        console.error(chalk.red('--session-team-credential-bindings-v1 may only be provided once'));
        process.exit(1);
      }
      const raw = equalsValue ?? readRequiredNext(
        input,
        i,
        flag,
        'canonical Session Team credential bindings JSON',
      );
      if (!equalsValue) i += 1;
      try {
        teamCredentialBindings = SessionTeamCredentialBindingIntentsV1Schema.parse(JSON.parse(raw));
      } catch {
        console.error(chalk.red('Invalid --session-team-credential-bindings-v1 value'));
        process.exit(1);
      }
      continue;
    }

    if (flag === '--session-initial-title-v1') {
      if (initialTitle !== undefined) {
        console.error(chalk.red('--session-initial-title-v1 may only be provided once'));
        process.exit(1);
      }
      const raw = equalsValue ?? input[i + 1];
      if (!equalsValue) i += 1;
      const normalized = normalizeOptionalValue(raw);
      if (!normalized) {
        console.error(chalk.red('Invalid --session-initial-title-v1 value'));
        process.exit(1);
      }
      initialTitle = normalized;
      continue;
    }

    if (flag === '--session-placement-origin-v1') {
      if (placementOrigin !== undefined) {
        console.error(chalk.red('--session-placement-origin-v1 may only be provided once'));
        process.exit(1);
      }
      const raw = equalsValue ?? readRequiredNext(
        input,
        i,
        '--session-placement-origin-v1',
        'canonical Session placement origin JSON',
      );
      if (!equalsValue) i += 1;
      try {
        placementOrigin = MachinePoolSelectionOriginV1Schema.parse(JSON.parse(raw));
      } catch {
        console.error(chalk.red('Invalid --session-placement-origin-v1 value'));
        process.exit(1);
      }
      continue;
    }

    if (flag === '--agent-args-v1') {
      const raw = equalsValue ?? readRequiredNext(input, i, flag, 'Agent argument JSON array');
      if (equalsValue === undefined) i += 1;
      try {
        const args: unknown = JSON.parse(raw);
        if (!Array.isArray(args) || args.some(arg => typeof arg !== 'string')) throw new Error('Expected Agent arguments');
        providerArgs.push(...args);
      } catch {
        console.error(chalk.red('Invalid --agent-args-v1 value'));
        process.exit(1);
      }
      continue;
    }

    if (flag === '--happy-starting-mode') {
      const raw = equalsValue ?? input[i + 1];
      if (!equalsValue && typeof raw === 'string' && !raw.startsWith('-')) i += 1;
      startingMode = equalsValue !== undefined ? normalizeOptionalValue(raw) : normalizeOptionalFlagValue(raw);
      continue;
    }

    if (flag === '--account-settings-version-hint') {
      const raw = equalsValue ?? input[i + 1];
      if (!equalsValue && typeof raw === 'string' && /^-?\d+$/.test(raw.trim())) i += 1;
      continue;
    }

    if (directoryFlags.has(flag) || directoryFlags.has(arg)) {
      const raw = equalsValue ?? input[i + 1];
      if (!equalsValue && typeof raw === 'string' && !raw.startsWith('-')) i += 1;
      directory = (equalsValue !== undefined ? normalizeOptionalValue(raw) : normalizeOptionalFlagValue(raw)) ?? directory;
      continue;
    }

    if (opts.agentSessionFlags?.includes(arg)) {
      agentSessionFlags.push(arg);
      providerArgs.push(arg);
      continue;
    }

    if (arg.startsWith('-') && arg !== '-') {
      if (!nativeOptions) {
        unsupportedOptions.push(flag);
      } else {
        const operandCount = equalsValue === undefined ? nativeOptions.countValues(input, i, !opts.rootPrompt) : 0;
        const operands = input.slice(i + 1, i + 1 + operandCount);
        const refusal = nativeOptions.refusal?.(flag);
        if (refusal) {
          nativeOptionRefusal ??= refusal;
          providerArgs.push(arg, ...operands);
        } else if (nativeOptions.isInitialPromptFlag?.(flag)) {
          if (equalsValue !== undefined) typedWords.push(equalsValue);
          else typedWords.push(...operands);
        } else {
          nativeArgs.push(arg, ...operands);
          providerArgs.push(arg, ...operands);
        }
        i += operandCount;
        continue;
      }
    } else {
      typedWords.push(arg);
    }
    providerArgs.push(arg);
  }

  if (providerConnectionId !== undefined && !modelId) {
    console.error(chalk.red('--provider-connection requires --model'));
    process.exit(1);
  }
  if (providerConnectionId !== undefined && modelSelection) {
    console.error(chalk.red('--provider-connection cannot be combined with --model-selection-v1'));
    process.exit(1);
  }
  if (connectedServicesAuthRaw !== undefined && connectedServicesAuthJsonRaw !== undefined) {
    console.error(chalk.red('Choose only one connected-services auth option.'));
    process.exit(1);
  }
  if (nativeForkSource && resume) {
    console.error(chalk.red('--native-fork-source-v1 cannot be combined with --resume'));
    process.exit(1);
  }
  if (sessionCreationTag && startedBy !== 'daemon') {
    console.error(chalk.red('--session-creation-tag-v1 is only valid for daemon-started runners'));
    process.exit(1);
  }
  if (sessionCreationCorrespondence && startedBy !== 'daemon') {
    console.error(chalk.red('--session-creation-correspondence-v1 is only valid for daemon-started runners'));
    process.exit(1);
  }
  if (initialTitle && startedBy !== 'daemon') {
    console.error(chalk.red('--session-initial-title-v1 is only valid for daemon-started runners'));
    process.exit(1);
  }
  if (placementOrigin && startedBy !== 'daemon') {
    console.error(chalk.red('--session-placement-origin-v1 is only valid for daemon-started runners'));
    process.exit(1);
  }
  if (placementOrigin && existingSessionId) {
    console.error(chalk.red('--session-placement-origin-v1 is only valid for fresh Session creation'));
    process.exit(1);
  }
  if (
    (initialAccessFilePath !== undefined || primaryTeamId !== undefined || teamCredentialBindings !== undefined)
    && (startedBy !== 'daemon' || existingSessionId)
  ) {
    console.error(chalk.red('Initial Session access, Team context, and Team credential binding require fresh daemon startup'));
    process.exit(1);
  }
  if (
    sessionCreationCorrespondence
    && sessionCreationCorrespondence.sessionCreationTag !== sessionCreationTag
  ) {
    console.error(chalk.red('--session-creation-correspondence-v1 requires its matching --session-creation-tag-v1'));
    process.exit(1);
  }
  // The Protocol schema is the single validator for names, references and
  // revisions; the CLI only shapes the flag into it.
  const parsedSecretReferenceOverlay = Object.keys(secretReferenceOverlayBindings).length === 0
    ? undefined
    : SecretReferenceOverlayV1Schema.safeParse({ v: 1, bindings: secretReferenceOverlayBindings });
  if (parsedSecretReferenceOverlay && !parsedSecretReferenceOverlay.success) {
    console.error(chalk.red(
      `Invalid --secret-ref selection: ${parsedSecretReferenceOverlay.error.issues[0]?.message ?? 'unsupported reference'}`,
    ));
    process.exit(1);
  }
  const secretReferenceOverlay = parsedSecretReferenceOverlay?.success
    ? parsedSecretReferenceOverlay.data
    : undefined;
  const positionalText = normalizeOptionalValue(typedWords.join(' '));
  const typedText = opts.rootPrompt
    ? [opts.rootPrompt.text, positionalText].filter(Boolean).join(' ')
    : positionalText;
  return {
    startedBy,
    refreshSettings,
    profileQuery,
    connectedServicesAuthRaw,
    connectedServicesAuthJsonRaw,
    permissionMode,
    permissionModeUpdatedAt,
    sessionModeId,
    sessionModeUpdatedAt,
    modelId: providerConnectionId == null ? modelId?.trim() : modelId,
    providerConnectionId: providerConnectionId ?? undefined,
    modelUpdatedAt,
    modelSelection,
    secretReferenceOverlay,
    existingSessionId,
    resume,
    nativeForkSource,
    sessionCreationTag,
    sessionCreationCorrespondence,
    placementOrigin,
    initialTitle,
    initialAccessFilePath,
    primaryTeamId,
    teamCredentialBindings,
    startingMode,
    directory,
    providerArgs,
    nativeArgs,
    nativeOptionRefusal,
    typedText,
    unsupportedOptions,
    agentSessionFlags,
    helpRequested,
    versionRequested: typeof versionFlag === 'string',
    versionFlag,
  };
}
