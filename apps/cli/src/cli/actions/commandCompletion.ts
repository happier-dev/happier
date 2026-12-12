import {
  findCompiledActionCliCommand,
  listCompiledActionCliCommands,
} from './compiledCommands';
import { actionCliCommandPattern, resolveActionCliCommandPathCompletionCandidates } from './commandPatterns';
import type { ActionCliField } from './fieldCompiler';
import type { CompiledActionCliCommand } from './compileSingleCommand';
import {
  ACTION_CLI_HELP_FLAGS,
  ACTION_CLI_JSON_OUTPUT_FLAG,
  ACTION_CLI_SERVER_ID_FLAG,
  ACTION_CLI_WHOLE_INPUT_FLAG,
  actionCliCommandInputArgv,
  parseActionCliInput,
  resolveActionCliFieldState,
  stripCliOwnedFlags,
  type ActionCliParseTarget,
} from './parseCommandInput';

export type ActionCliCompletionContext = Readonly<{
  /** Already typed words, excluding the partial one being completed. */
  committed: readonly string[];
  prefix: string;
  commands?: readonly CompiledActionCliCommand[];
}>;

export type ActionCliDynamicOptionsRequest = Readonly<{
  /** Built-in or plugin-qualified Action id. */
  actionId: string;
  fieldPath: string;
  optionsSourceId: string;
  draftInput: Readonly<Record<string, unknown>>;
  query: string;
  /** Committed Action argv, including CLI-owned routing flags. */
  committedArgv: readonly string[];
  /** Whether `--server-id` is transport syntax for this exact command. */
  acceptsServerId: boolean;
}>;

export type ActionCliDynamicOptionsResolver = (
  request: ActionCliDynamicOptionsRequest,
) => Promise<readonly string[]>;

type ActionCliOwnedFlagPolicy = Readonly<{
  booleanFlags?: readonly string[];
  valueFlags?: readonly string[];
}>;

function fieldForValuePosition(
  command: ActionCliParseTarget,
  committed: readonly string[],
): ActionCliField | null {
  const previous = committed.at(-1);
  if (typeof previous !== 'string' || !previous.startsWith('--')) return null;
  return command.fields.find((field) => (
    field.kind !== 'boolean'
    && field.kind !== 'json'
    && (field.flag === previous || field.aliases.includes(previous))
  )) ?? null;
}

function inlineValueCompletion(
  command: ActionCliParseTarget,
  prefix: string,
): Readonly<{ field: ActionCliField; query: string; decorate: (value: string) => string }> | null {
  const equalsAt = prefix.indexOf('=');
  if (equalsAt < 0) return null;
  const spelling = prefix.slice(0, equalsAt);
  const field = command.fields.find((candidate) => (
    candidate.kind !== 'boolean'
    && candidate.kind !== 'json'
    && (candidate.flag === spelling || candidate.aliases.includes(spelling))
  ));
  if (!field) return null;
  const query = prefix.slice(equalsAt + 1);
  return { field, query, decorate: (value) => `${spelling}=${value}` };
}

function fieldValueCompletion(
  field: ActionCliField,
  rawQuery: string,
  outerDecorate: (value: string) => string,
): Readonly<{ query: string; decorate: (value: string) => string }> {
  const separator = field.listSeparator === 'comma'
    ? ','
    : field.listSeparator === 'newline'
      ? '\n'
      : null;
  const separatorAt = separator === null ? -1 : rawQuery.lastIndexOf(separator);
  const separatorLength = separator?.length ?? 0;
  const completedPrefix = separatorAt < 0 ? '' : rawQuery.slice(0, separatorAt + separatorLength);
  return Object.freeze({
    query: separatorAt < 0 ? rawQuery : rawQuery.slice(separatorAt + separatorLength),
    decorate: (value: string) => outerDecorate(`${completedPrefix}${value}`),
  });
}

function acceptedSpellings(field: ActionCliField): readonly string[] {
  const flag = field.flag;
  if (field.kind === 'boolean') {
    return [flag, ...field.aliases, `--no-${flag.slice(2)}`];
  }
  return field.kind === 'json'
    ? [`${flag}-json`, ...field.aliases]
    : [flag, ...field.aliases, `${flag}-json`];
}

type FieldSpellingIndex = Readonly<{
  spellingsByField: ReadonlyMap<ActionCliField, readonly string[]>;
  fieldBySpelling: ReadonlyMap<string, ActionCliField>;
}>;

const cachedFieldSpellingIndexes = new WeakMap<readonly ActionCliField[], FieldSpellingIndex>();

function buildFieldSpellingIndex(fields: readonly ActionCliField[]): FieldSpellingIndex {
  const cached = cachedFieldSpellingIndexes.get(fields);
  if (cached !== undefined) return cached;
  const spellingsByField = new Map<ActionCliField, readonly string[]>();
  const fieldBySpelling = new Map<string, ActionCliField>();
  for (const field of fields) {
    const spellings = acceptedSpellings(field);
    spellingsByField.set(field, spellings);
    for (const spelling of spellings) {
      if (!fieldBySpelling.has(spelling)) fieldBySpelling.set(spelling, field);
    }
  }
  const index: FieldSpellingIndex = { spellingsByField, fieldBySpelling };
  cachedFieldSpellingIndexes.set(fields, index);
  return index;
}

type PatternCompletionEntry = Readonly<{
  visibility: CompiledActionCliCommand['visibility'];
  pattern: readonly (string | ActionCliField)[];
}>;

const cachedPatternCompletionEntries = new WeakMap<
  readonly CompiledActionCliCommand[],
  readonly PatternCompletionEntry[]
>();

function getPatternCompletionEntries(
  commands: readonly CompiledActionCliCommand[],
): readonly PatternCompletionEntry[] {
  let cached = cachedPatternCompletionEntries.get(commands);
  if (cached === undefined) {
    const entries = new Array<PatternCompletionEntry>(commands.length);
    for (let i = 0; i < commands.length; i += 1) {
      const command = commands[i]!;
      entries[i] = { visibility: command.visibility, pattern: actionCliCommandPattern(command) };
    }
    cached = entries;
    cachedPatternCompletionEntries.set(commands, cached);
  }
  return cached;
}

function collectUsedFlagsAndFieldStates(
  command: ActionCliParseTarget,
  committed: readonly string[],
  draftInput: Readonly<Record<string, unknown>>,
): Readonly<{
  used: ReadonlySet<string>;
  spellingsByField: ReadonlyMap<ActionCliField, readonly string[]>;
  fieldStates: ReadonlyMap<ActionCliField, ReturnType<typeof resolveActionCliFieldState>>;
}> {
  const { spellingsByField, fieldBySpelling } = buildFieldSpellingIndex(command.fields);
  const used = new Set<string>();
  const committedFlagNames = new Set<string>();
  for (const token of committed) {
    if (!token.startsWith('--')) continue;
    const equalsAt = token.indexOf('=');
    const name = equalsAt >= 0 ? token.slice(0, equalsAt) : token;
    committedFlagNames.add(name);
    const field = fieldBySpelling.get(name);
    // A repeated list flag stays available only when the list came from its
    // repeatable scalar spelling. The field-JSON spelling is a complete source
    // and cannot be combined with another spelling at execution.
    if (field && (field.kind !== 'string_list' || name === `${field.flag}-json`)) {
      for (const spelling of spellingsByField.get(field)!) used.add(spelling);
    }
  }
  // A field already supplied positionally or by whole-input JSON is a source
  // the parser will refuse to combine with its flag, so its flag is not offered.
  // Only a list collected through its own repeatable spelling stays open.
  const fieldStates = new Map<ActionCliField, ReturnType<typeof resolveActionCliFieldState>>();
  for (const field of command.fields) {
    const state = resolveActionCliFieldState(field, draftInput);
    fieldStates.set(field, state);
    const hitMaxSelections = field.maxSelections !== null && state.selectionCount >= field.maxSelections;
    const blockedByPresent = state.present && !(
      field.kind === 'string_list'
      && (committedFlagNames.has(field.flag) || field.aliases.some((spelling) => committedFlagNames.has(spelling)))
    );
    if (blockedByPresent || hitMaxSelections) {
      for (const spelling of spellingsByField.get(field)!) used.add(spelling);
    }
  }
  return { used, spellingsByField, fieldStates };
}

function readDraftInput(
  target: ActionCliParseTarget,
  committed: readonly string[],
): Readonly<Record<string, unknown>> {
  const parsed = parseActionCliInput(target, committed, { validateHints: false });
  return parsed.ok
    ? Object.freeze({ ...(parsed.canonicalBase ?? {}), ...parsed.callerOverlay })
    : Object.freeze({});
}

function hasCliOwnedFlagsToStrip(policy: ActionCliOwnedFlagPolicy | undefined): boolean {
  return Boolean((policy?.booleanFlags?.length ?? 0) > 0 || (policy?.valueFlags?.length ?? 0) > 0);
}

function collectStaticActionCliInputCompletion(params: Readonly<{
  target: ActionCliParseTarget;
  committed: readonly string[];
  prefix: string;
}>): Readonly<{
  candidates: Set<string>;
  terminated: boolean;
  inline: ReturnType<typeof inlineValueCompletion>;
  valueField: ActionCliField | null;
  draftInput: Readonly<Record<string, unknown>> | null;
  valueFieldState: ReturnType<typeof resolveActionCliFieldState> | null;
}> {
  const candidates = new Set<string>();
  if (params.committed.includes('--')) {
    return { candidates, terminated: true, inline: null, valueField: null, draftInput: null, valueFieldState: null };
  }

  const inline = inlineValueCompletion(params.target, params.prefix);
  const valueField = inline?.field ?? fieldForValuePosition(params.target, params.committed);
  const draftInput = readDraftInput(
    params.target,
    inline || !valueField ? params.committed : params.committed.slice(0, -1),
  );
  if (valueField) {
    const state = resolveActionCliFieldState(valueField, draftInput);
    if (!state.visible || state.disabled || (
      valueField.maxSelections !== null && state.selectionCount >= valueField.maxSelections
    )) {
      return { candidates, terminated: false, inline, valueField, draftInput, valueFieldState: state };
    }
    const completion = fieldValueCompletion(
      valueField,
      inline?.query ?? params.prefix,
      inline?.decorate ?? ((value) => value),
    );
    for (const choice of valueField.choices ?? []) {
      if (choice.startsWith(completion.query)) candidates.add(completion.decorate(choice));
    }
    return { candidates, terminated: false, inline, valueField, draftInput, valueFieldState: state };
  }

  if (params.prefix === '' || params.prefix.startsWith('-')) {
    const { used, spellingsByField, fieldStates } = collectUsedFlagsAndFieldStates(
      params.target,
      params.committed,
      draftInput,
    );
    for (const field of params.target.fields) {
      const state = fieldStates.get(field)!;
      if (!state.visible || state.disabled) continue;
      for (const flag of spellingsByField.get(field)!) {
        if (!used.has(flag) && flag.startsWith(params.prefix)) candidates.add(flag);
      }
    }
    for (const flag of [ACTION_CLI_WHOLE_INPUT_FLAG, ACTION_CLI_JSON_OUTPUT_FLAG, ACTION_CLI_HELP_FLAGS[0]]) {
      if (!used.has(flag) && flag.startsWith(params.prefix)) candidates.add(flag);
    }
  }
  return { candidates, terminated: false, inline, valueField: null, draftInput, valueFieldState: null };
}

async function appendDynamicActionCliInputCompletion(params: Readonly<{
  target: ActionCliParseTarget;
  actionId: string;
  committed: readonly string[];
  prefix: string;
  resolveDynamicOptions: ActionCliDynamicOptionsResolver;
  cliOwnedFlags?: ActionCliOwnedFlagPolicy;
  staticState: ReturnType<typeof collectStaticActionCliInputCompletion>;
  candidates: Set<string>;
}>): Promise<void> {
  const { staticState, candidates } = params;
  if (staticState.terminated) return;
  const field = staticState.valueField;
  if (!field?.optionsSourceId) return;
  const inline = staticState.inline;
  let draftInput: Readonly<Record<string, unknown>>;
  let fieldState: ReturnType<typeof resolveActionCliFieldState>;
  if (!hasCliOwnedFlagsToStrip(params.cliOwnedFlags) && staticState.draftInput !== null && staticState.valueFieldState !== null) {
    draftInput = staticState.draftInput;
    fieldState = staticState.valueFieldState;
  } else {
    const draftTokens = stripCliOwnedFlags(
      inline ? params.committed : params.committed.slice(0, -1),
      params.cliOwnedFlags ?? {},
    );
    draftInput = readDraftInput(params.target, draftTokens);
    fieldState = resolveActionCliFieldState(field, draftInput);
  }
  if (!fieldState.visible || fieldState.disabled || (
    field.maxSelections !== null && fieldState.selectionCount >= field.maxSelections
  )) return;
  const completion = fieldValueCompletion(
    field,
    inline?.query ?? params.prefix,
    inline?.decorate ?? ((value) => value),
  );
  for (const value of await params.resolveDynamicOptions({
    actionId: params.actionId,
    fieldPath: field.path,
    optionsSourceId: field.optionsSourceId,
    draftInput,
    query: completion.query,
    committedArgv: params.committed,
    acceptsServerId: Boolean(params.cliOwnedFlags?.valueFlags?.includes(ACTION_CLI_SERVER_ID_FLAG)),
  })) {
    if (value.startsWith(completion.query)) candidates.add(completion.decorate(value));
  }
}

/**
 * Completion for the Action-input part of either a bundled friendly command or
 * a contributed command. `committed` starts after the command path. Keeping
 * this path-agnostic lets both callers share flag/alias/enum semantics without
 * creating another command registry.
 */
export function resolveActionCliInputCompletionCandidates(params: Readonly<{
  target: ActionCliParseTarget;
  committed: readonly string[];
  prefix: string;
}>): readonly string[] {
  const { candidates } = collectStaticActionCliInputCompletion(params);
  return Object.freeze([...candidates].sort());
}

/**
 * Dynamic extension of the path-agnostic Action-input completion owner. Both a
 * compiled built-in command and a contributed plugin command supply their
 * already-qualified Action id and the same compiled field target; this helper
 * alone derives the options request and draft input.
 */
export async function resolveActionCliInputCompletionCandidatesWithDynamicOptions(params: Readonly<{
  target: ActionCliParseTarget;
  actionId: string;
  committed: readonly string[];
  prefix: string;
  resolveDynamicOptions: ActionCliDynamicOptionsResolver;
  cliOwnedFlags?: ActionCliOwnedFlagPolicy;
}>): Promise<readonly string[]> {
  const staticState = collectStaticActionCliInputCompletion(params);
  await appendDynamicActionCliInputCompletion({
    ...params,
    staticState,
    candidates: staticState.candidates,
  });
  return Object.freeze([...staticState.candidates].sort());
}

function collectCompiledActionCliCompletion(context: ActionCliCompletionContext): Readonly<{
  candidates: Set<string>;
  exact: CompiledActionCliCommand | null;
  inputWords: readonly string[] | null;
  staticState: ReturnType<typeof collectStaticActionCliInputCompletion> | null;
}> {
  const commands = context.commands ?? listCompiledActionCliCommands();
  const candidates = new Set<string>();

  for (const candidate of resolveActionCliCommandPathCompletionCandidates({
    ...context,
    commands: getPatternCompletionEntries(commands),
  })) {
    candidates.add(candidate);
  }

  const exact = findCompiledActionCliCommand(context.committed, commands);
  let inputWords: readonly string[] | null = null;
  let staticState: ReturnType<typeof collectStaticActionCliInputCompletion> | null = null;
  if (exact && exact.path.length <= context.committed.length) {
    inputWords = actionCliCommandInputArgv(exact, context.committed);
    staticState = collectStaticActionCliInputCompletion({
      target: exact,
      committed: inputWords,
      prefix: context.prefix,
    });
    for (const candidate of staticState.candidates) {
      candidates.add(candidate);
    }
    // Transport flags are options, not values. Suppress them while completing
    // the value of an Action field just as the shared input helper suppresses
    // every ordinary flag in that position.
    if (!staticState.terminated && !fieldForValuePosition(exact, inputWords)) {
      for (const flag of exact.transportMachineIdFlags) {
        if (flag.startsWith(context.prefix)) candidates.add(flag);
      }
      for (const flag of exact.transportProjectTargetFlags) {
        if (flag.startsWith(context.prefix)) candidates.add(flag);
      }
      if (exact.acceptsServerId && ACTION_CLI_SERVER_ID_FLAG.startsWith(context.prefix)) {
        candidates.add(ACTION_CLI_SERVER_ID_FLAG);
      }
    }
  }
  return { candidates, exact, inputWords, staticState };
}

/**
 * Completion for compiled Action commands: next path segment, then the flags and
 * static choices of the exact command. Static enum values need no credentials;
 * the async entry below composes dynamic `optionsSourceId` values through an
 * injected canonical Action resolver without teaching this compiler the source.
 */
export function resolveCompiledActionCliCompletionCandidates(
  context: ActionCliCompletionContext,
): readonly string[] {
  const { candidates } = collectCompiledActionCliCompletion(context);
  return Object.freeze([...candidates].sort());
}

/**
 * Async extension for the real completion entry point. The compiler continues
 * to own argv interpretation while the injected resolver calls the canonical
 * `action.options.resolve` Action; no option-source registry is recreated here.
 * Failure policy stays with the caller, which can preserve static completion.
 */
export async function resolveCompiledActionCliCompletionCandidatesWithDynamicOptions(
  context: ActionCliCompletionContext & Readonly<{
    resolveDynamicOptions: ActionCliDynamicOptionsResolver;
  }>,
): Promise<readonly string[]> {
  const { candidates, exact, inputWords, staticState } = collectCompiledActionCliCompletion(context);
  if (context.committed.includes('--') || !exact) {
    return Object.freeze([...candidates].sort());
  }
  const effectiveInputWords = inputWords ?? actionCliCommandInputArgv(exact, context.committed);
  const effectiveStaticState = staticState ?? collectStaticActionCliInputCompletion({
    target: exact,
    committed: effectiveInputWords,
    prefix: context.prefix,
  });
  await appendDynamicActionCliInputCompletion({
    target: exact,
    actionId: exact.actionId,
    committed: effectiveInputWords,
    prefix: context.prefix,
    resolveDynamicOptions: context.resolveDynamicOptions,
    cliOwnedFlags: {
      valueFlags: [
        ...exact.transportMachineIdFlags,
        ...exact.transportProjectTargetFlags,
        ...(exact.acceptsServerId ? [ACTION_CLI_SERVER_ID_FLAG] : []),
      ],
    },
    staticState: effectiveStaticState,
    candidates,
  });
  return Object.freeze([...candidates].sort());
}
