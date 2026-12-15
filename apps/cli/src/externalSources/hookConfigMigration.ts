import type { CommandHandler, HookConfig } from './hookConfig';

type HookEntry = { hooks?: unknown; [key: string]: unknown };
type HookConfigRecord = { hooks?: Record<string, unknown[]>; [key: string]: unknown };

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function hookHandlerKey(handler: CommandHandler): string {
  return JSON.stringify([
    handler.type,
    handler.command,
    handler.args ?? null,
    handler.commandWindows ?? null,
    handler.timeout,
    handler.onFailure ?? null,
  ]);
}

export function generatedHookHandlerKeys(generated: HookConfig): Map<string, Set<string>> {
  const byEvent = new Map<string, Set<string>>();
  for (const [event, groups] of Object.entries(generated.hooks)) {
    const keys = new Set<string>();
    for (const group of groups) {
      for (const handler of group.hooks) keys.add(hookHandlerKey(handler));
    }
    byEvent.set(event, keys);
  }
  return byEvent;
}

function readHooksRecord(existing: unknown): HookConfigRecord {
  if (existing === undefined || existing === null) return {};
  if (!isRecord(existing)) throw new Error('Existing hook configuration must be a JSON object.');
  if (existing.hooks !== undefined && !isRecord(existing.hooks)) {
    throw new Error('Existing hook configuration has an invalid hooks field.');
  }
  return cloneJson(existing) as HookConfigRecord;
}

export interface HookConfigMigrationResult {
  config: HookConfigRecord;
  addedCount: number;
  removedCount: number;
  rollbackAvailable: true;
}

/**
 * Merge generated SourcePet hooks into an existing JSON hook configuration
 * without discarding user entries, and without adding duplicates on repeat.
 */
export function mergeHookConfig(existing: unknown, generated: HookConfig): HookConfigMigrationResult {
  const config = readHooksRecord(existing);
  const hooks = isRecord(config.hooks) ? config.hooks as Record<string, unknown[]> : {};
  config.hooks = hooks;
  let addedCount = 0;
  for (const [event, generatedGroups] of Object.entries(generated.hooks)) {
    const entries = Array.isArray(hooks[event]) ? hooks[event] as unknown[] : [];
    const existingKeys = new Set<string>();
    for (const entry of entries) {
      const handlers = isRecord(entry) && Array.isArray(entry.hooks) ? entry.hooks : [];
      for (const handler of handlers) {
        if (isRecord(handler)) existingKeys.add(hookHandlerKey(handler as unknown as CommandHandler));
      }
    }
    for (const group of generatedGroups) {
      const newHandlers = group.hooks.filter((handler) => !existingKeys.has(hookHandlerKey(handler)));
      if (newHandlers.length === 0) continue;
      const originalGroup = entries.find((entry) => isRecord(entry)
        && Array.isArray(entry.hooks)
        && entry.hooks.some((handler) => isRecord(handler) && newHandlers.some((candidate) => (
          hookHandlerKey(candidate) === hookHandlerKey(handler as unknown as CommandHandler)
        ))));
      if (!originalGroup) {
        entries.push({ hooks: newHandlers.map((handler) => cloneJson(handler)) });
        addedCount += newHandlers.length;
      } else {
        for (const candidate of newHandlers) {
          if (existingKeys.has(hookHandlerKey(candidate))) continue;
          (originalGroup as { hooks: unknown[] }).hooks.push(cloneJson(candidate));
          existingKeys.add(hookHandlerKey(candidate));
          addedCount += 1;
        }
      }
      for (const candidate of newHandlers) existingKeys.add(hookHandlerKey(candidate));
    }
    hooks[event] = entries;
  }
  return { config, addedCount, removedCount: 0, rollbackAvailable: true };
}

/**
 * Roll back a merge by removing only exact generated handler entries that are
 * still present. User-added handlers and unrelated configuration are retained.
 */
export function removeGeneratedHookConfig(existing: unknown, generated: HookConfig): HookConfigMigrationResult {
  const config = readHooksRecord(existing);
  const hooks = isRecord(config.hooks) ? config.hooks as Record<string, unknown[]> : {};
  config.hooks = hooks;
  const keysByEvent = generatedHookHandlerKeys(generated);
  let removedCount = 0;
  for (const [event, keys] of keysByEvent) {
    const entries = Array.isArray(hooks[event]) ? hooks[event] : [];
    const nextEntries: unknown[] = [];
    for (const entry of entries) {
      if (!isRecord(entry) || !Array.isArray(entry.hooks)) {
        nextEntries.push(entry);
        continue;
      }
      const keptHandlers = entry.hooks.filter((handler) => {
        if (!isRecord(handler)) return true;
        const remove = keys.has(hookHandlerKey(handler as unknown as CommandHandler));
        if (remove) removedCount += 1;
        return !remove;
      });
      if (keptHandlers.length > 0) nextEntries.push({ ...entry, hooks: keptHandlers });
    }
    if (nextEntries.length === 0) delete hooks[event];
    else hooks[event] = nextEntries;
  }
  return { config, addedCount: 0, removedCount, rollbackAvailable: true };
}

/**
 * Replace matching legacy SourcePet hook handlers (for example an older
 * executable path or data root) with the newly generated hooks while keeping
 * unrelated user handlers intact. The pre-migration snapshot is returned for
 * explicit rollback if the new hook export must be reverted.
 */
export function migrateSourcePetHookConfig(input: Readonly<{
  existing: unknown;
  generated: HookConfig;
  matchLegacyHandler: (handler: CommandHandler) => boolean;
}>): HookConfigMigrationResult & { previousConfig: HookConfigRecord } {
  const before = readHooksRecord(input.existing);
  const config = readHooksRecord(input.existing);
  const hooks = isRecord(config.hooks) ? config.hooks as Record<string, unknown[]> : {};
  config.hooks = hooks;
  let removedCount = 0;
  for (const [event, entries] of Object.entries(hooks)) {
    if (!Array.isArray(entries)) continue;
    const next: unknown[] = [];
    for (const entry of entries) {
      if (!isRecord(entry) || !Array.isArray(entry.hooks)) {
        next.push(entry);
        continue;
      }
      const kept = entry.hooks.filter((handler) => {
        if (!isRecord(handler)) return true;
        const legacy = input.matchLegacyHandler(handler as unknown as CommandHandler);
        if (legacy) removedCount += 1;
        return !legacy;
      });
      if (kept.length > 0) next.push({ ...entry, hooks: kept });
    }
    hooks[event] = next;
  }
  const merged = mergeHookConfig(config, input.generated);
  merged.removedCount = removedCount;
  return { ...merged, previousConfig: before };
}

/**
 * Restore the exact pre-migration snapshot recorded by
 * migrateSourcePetHookConfig, or remove only the generated handlers if no
 * snapshot was retained.
 */
export function rollbackMigratedHookConfig(
  migration: Pick<HookConfigMigrationResult, 'config' | 'removedCount'> & { previousConfig?: HookConfigRecord },
  generated: HookConfig,
): HookConfigRecord {
  if (migration.previousConfig) return cloneJson(migration.previousConfig);
  return removeGeneratedHookConfig(migration.config, generated).config;
}
