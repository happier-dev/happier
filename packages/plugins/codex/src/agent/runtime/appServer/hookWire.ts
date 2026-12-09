export function isJsonObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null
    && typeof value === 'object'
    && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype
      || Object.getPrototypeOf(value) === null);
}

const HOOK_EVENT_NAMES = new Set([
  'preToolUse',
  'permissionRequest',
  'postToolUse',
  'preCompact',
  'postCompact',
  'sessionStart',
  'sessionEnd',
  'userPromptSubmit',
  'subagentStart',
  'subagentStop',
  'stop',
]);
const HOOK_HANDLER_TYPES = new Set(['command', 'prompt', 'agent']);
const HOOK_SOURCES = new Set([
  'system',
  'user',
  'project',
  'mdm',
  'sessionFlags',
  'plugin',
  'cloudRequirements',
  'cloudManagedConfig',
  'legacyManagedConfigFile',
  'legacyManagedConfigMdm',
  'unknown',
]);
const HOOK_TRUST_STATUSES = new Set([
  'managed',
  'untrusted',
  'trusted',
  'modified',
]);

type CodexHookTrustStatus = 'managed' | 'untrusted' | 'trusted' | 'modified';
export type CodexListedHook = Readonly<{
  key: string;
  eventName: string;
  handlerType: string;
  matcher: string | null;
  command: string | null;
  timeoutSec: number;
  sourcePath: string;
  source: string;
  isManaged: boolean;
  enabled: boolean;
  trustStatus: CodexHookTrustStatus;
}>;

function isExactRecord(
  value: unknown,
  requiredKeys: readonly string[],
  optionalKeys: readonly string[] = [],
): value is Readonly<Record<string, unknown>> {
  if (!isJsonObject(value)) return false;
  const keys = Object.keys(value);
  const allowed = new Set([...requiredKeys, ...optionalKeys]);
  return requiredKeys.every((key) => keys.includes(key))
    && keys.every((key) => allowed.has(key));
}

function isListedString(value: unknown): value is string;
function isListedString(
  value: unknown,
  options: Readonly<{ nullable?: false; allowEmpty?: boolean }>,
): value is string;
function isListedString(
  value: unknown,
  options: Readonly<{ nullable: true; allowEmpty?: boolean }>,
): value is string | null;
function isListedString(
  value: unknown,
  options: Readonly<{ nullable?: boolean; allowEmpty?: boolean }> = {},
): value is string | null {
  if (options.nullable && value === null) return true;
  return typeof value === 'string'
    && (options.allowEmpty === true || value.length > 0)
    && !value.includes('\u0000');
}

function isNonnegativeSafeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function isListedStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value)
    && value.every((item) => isListedString(item, { allowEmpty: true }));
}

function parseListedHook(value: unknown): CodexListedHook | null {
  if (!isExactRecord(
    value,
    [
      'key',
      'eventName',
      'handlerType',
      'isManaged',
      'sourcePath',
      'source',
      'displayOrder',
      'enabled',
      'currentHash',
      'trustStatus',
      'timeoutSec',
    ],
    [
      'matcher',
      'command',
      'statusMessage',
      'pluginId',
      'additionalContextLimit',
      'async',
      'environmentId',
    ],
  )) {
    return null;
  }
  if (!isListedString(value.key)
    || !isListedString(value.eventName)
    || !HOOK_EVENT_NAMES.has(value.eventName)
    || !isListedString(value.handlerType)
    || !HOOK_HANDLER_TYPES.has(value.handlerType)
    || typeof value.isManaged !== 'boolean'
    || !isListedString(value.sourcePath)
    || !isListedString(value.source)
    || !HOOK_SOURCES.has(value.source)
    || !Number.isSafeInteger(value.displayOrder)
    || typeof value.enabled !== 'boolean'
    || !isListedString(value.currentHash)
    || !isListedString(value.trustStatus)
    || !HOOK_TRUST_STATUSES.has(value.trustStatus)
    || !isNonnegativeSafeInteger(value.timeoutSec)
    || (value.matcher !== undefined
      && !isListedString(value.matcher, { nullable: true, allowEmpty: true }))
    || (value.command !== undefined
      && !isListedString(value.command, { nullable: true, allowEmpty: true }))
    || (value.statusMessage !== undefined
      && !isListedString(
        value.statusMessage,
        { nullable: true, allowEmpty: true },
      ))
    || (value.pluginId !== undefined
      && !isListedString(value.pluginId, { nullable: true, allowEmpty: true }))
    || (value.additionalContextLimit !== undefined
      && value.additionalContextLimit !== null
      && !isNonnegativeSafeInteger(value.additionalContextLimit))) {
    return null;
  }
  return {
    key: value.key,
    eventName: value.eventName,
    handlerType: value.handlerType,
    matcher: typeof value.matcher === 'string' ? value.matcher : null,
    command: typeof value.command === 'string' ? value.command : null,
    timeoutSec: value.timeoutSec,
    sourcePath: value.sourcePath,
    source: value.source,
    isManaged: value.isManaged,
    enabled: value.enabled,
    trustStatus: value.trustStatus as CodexHookTrustStatus,
  };
}

/**
 * Parses the local Codex app-server's own hooks/list reply by known fields only. Its size is the
 * user's real hook inventory; readiness is decided by exact custody of Happier's hooks, not by
 * how many foreign hooks, warnings or long commands sit beside them.
 */
export function parseHooksListResponse(value: unknown): readonly CodexListedHook[] | null {
  if (!isExactRecord(value, ['data'])
    || !Array.isArray(value.data)
    || value.data.length > 1) {
    return null;
  }

  const hooks: CodexListedHook[] = [];
  for (const entry of value.data) {
    if (!isExactRecord(entry, ['cwd', 'hooks', 'warnings', 'errors'])
      || !isListedString(entry.cwd, { allowEmpty: true })
      || !Array.isArray(entry.hooks)
      || !isListedStringArray(entry.warnings)
      || !Array.isArray(entry.errors)) {
      return null;
    }
    for (const error of entry.errors) {
      if (!isExactRecord(error, ['message', 'path'])
        || !isListedString(error.message, { allowEmpty: true })
        || !isListedString(error.path, { allowEmpty: true })) {
        return null;
      }
    }
    for (const hook of entry.hooks) {
      const parsed = parseListedHook(hook);
      if (!parsed) return null;
      hooks.push(parsed);
    }
  }
  return hooks;
}
