export function isJsonObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null
    && typeof value === 'object'
    && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype
      || Object.getPrototypeOf(value) === null);
}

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
  trustStatus: string;
}>;

function isListedString(value: unknown, allowEmpty = false): value is string {
  return typeof value === 'string' && (allowEmpty || value.length > 0) && !value.includes('\u0000');
}

function isOptionalListedString(value: unknown): boolean {
  return value == null || isListedString(value, true);
}

function parseListedHook(value: unknown): CodexListedHook | null {
  if (!isJsonObject(value)
    || !isListedString(value.key)
    || !isListedString(value.eventName)
    || !isListedString(value.handlerType)
    || !isListedString(value.sourcePath)
    || !isListedString(value.source)
    || !isListedString(value.trustStatus)
    || typeof value.isManaged !== 'boolean'
    || typeof value.enabled !== 'boolean'
    || typeof value.timeoutSec !== 'number'
    || !Number.isSafeInteger(value.timeoutSec)
    || value.timeoutSec < 0
    || !isOptionalListedString(value.matcher)
    || !isOptionalListedString(value.command)) {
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
    trustStatus: value.trustStatus,
  };
}

/**
 * Both callers request one hook inventory. Project the fields they use and
 * keep valid rows when a foreign hook can't be decoded.
 */
export function parseHooksListResponse(value: unknown): readonly CodexListedHook[] | null {
  if (!isJsonObject(value) || !Array.isArray(value.data) || value.data.length > 1) return null;
  const [inventory] = value.data;
  if (value.data.length === 0) return [];
  if (!isJsonObject(inventory) || !Array.isArray(inventory.hooks)) return null;

  const hooks: CodexListedHook[] = [];
  for (const hook of inventory.hooks) {
    const parsed = parseListedHook(hook);
    if (parsed) hooks.push(parsed);
  }
  return hooks;
}
