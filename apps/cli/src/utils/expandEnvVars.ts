import { logger } from '@/ui/logger';

/**
 * Expands ${VAR} references in environment variable values.
 * A sibling entry takes precedence over the source environment. An entry referring
 * to itself reads the source environment, and a circular reference stays unresolved.
 *
 * CONTEXT:
 * Profiles can use ${VAR} syntax to reference daemon's environment:
 * Example: { ANTHROPIC_AUTH_TOKEN: "${Z_AI_AUTH_TOKEN}" }
 *
 * When daemon spawns sessions:
 * - Tmux mode: tmux launches a shell, but shells do not expand ${VAR} placeholders embedded inside env values automatically
 * - Non-tmux mode: Node.js spawn does NOT expand ${VAR} placeholders
 *
 * This utility ensures ${VAR} expansion works in both modes.
 *
 * SECURITY NOTE:
 * This function performs **text substitution only**. It does **not** sanitize or validate the expanded value.
 * Do not use it with untrusted profile definitions. If you use expanded values to construct shell commands,
 * prefer argv-based execution (no shell) or ensure proper quoting/escaping in the caller.
 *
 * @param envVars - Environment variables that may contain ${VAR} references
 * @param sourceEnv - Source environment (usually process.env) to resolve references from
 * @returns New object with all ${VAR} references expanded to actual values
 *
 * @example
 * ```typescript
 * const daemon_env = { Z_AI_AUTH_TOKEN: "sk-real-key" };
 * const profile_vars = { ANTHROPIC_AUTH_TOKEN: "${Z_AI_AUTH_TOKEN}" };
 *
 * const expanded = expandEnvironmentVariables(profile_vars, daemon_env);
 * // Result: { ANTHROPIC_AUTH_TOKEN: "sk-real-key" }
 * ```
 */
export function expandEnvironmentVariables(
    envVars: Record<string, string>,
    sourceEnv: NodeJS.ProcessEnv = process.env,
    options?: {
        warnOnUndefined?: boolean;
        /** Materialized values are copied verbatim, including when a template references one. */
        literalNames?: ReadonlySet<string>;
        /** Captures values actually substituted, without inspecting unused environment entries. */
        onResolvedValue?: (value: string) => void;
        /** Reports destinations with unexpanded references from their templates. */
        onUnresolvedDestination?: (key: string) => void;
    }
): Record<string, string> {
    type ExpandedValue = { value: string; unresolved: boolean };
    const expanded = new Map<string, ExpandedValue>();
    const undefinedVars: string[] = [];
    const assignedEnv: Record<string, ExpandedValue> = {};
    const maxDepth = 5;
    const windows = process.platform === 'win32';
    const envKey = (name: string) => windows ? name.toUpperCase() : name;
    const siblingKeys = windows ? new Map(Object.keys(envVars).map(key => [envKey(key), key])) : undefined;
    let sourceKeys: Map<string, string> | undefined;

    const expanding = new Set<string>();

    function expandEntry(key: string): ExpandedValue {
        const existing = expanded.get(key);
        if (existing) return existing;
        expanding.add(key);
        const result = options?.literalNames?.has(key)
            ? { value: envVars[key], unresolved: false }
            : expandValue(envVars[key], 0, key);
        expanding.delete(key);
        expanded.set(key, result);
        return result;
    }

    function readEnv(varName: string, key: string): ExpandedValue | undefined {
        const identity = envKey(varName);
        if (Object.hasOwn(assignedEnv, identity)) {
            return assignedEnv[identity];
        }
        const sibling = siblingKeys?.get(identity) ?? varName;
        if (identity !== envKey(key) && Object.hasOwn(envVars, sibling)) {
            return expanding.has(sibling) ? undefined : expandEntry(sibling);
        }
        if (windows) {
            // Spread copies of process.env lose Windows' case-insensitive lookup.
            sourceKeys ??= new Map(Object.keys(sourceEnv).map(name => [envKey(name), name]));
        }
        const value = sourceEnv[sourceKeys?.get(identity) ?? varName];
        return value === undefined ? undefined : { value, unresolved: false };
    }

    function findClosingBrace(value: string, startAfterOpeningBrace: number): number | null {
        let nesting = 1;
        for (let i = startAfterOpeningBrace; i < value.length; i++) {
            const ch = value[i];
            if (ch === '$' && value[i + 1] === '{') {
                nesting++;
                i++;
                continue;
            }
            if (ch === '}') {
                nesting--;
                if (nesting === 0) return i;
            }
        }
        return null;
    }

    function splitTopLevelOperator(expr: string): { varName: string; operator: ':-' | ':=' | null; defaultValue?: string } {
        let nesting = 0;
        for (let i = 0; i < expr.length - 1; i++) {
            const ch = expr[i];
            if (ch === '$' && expr[i + 1] === '{') {
                nesting++;
                i++;
                continue;
            }
            if (ch === '}' && nesting > 0) {
                nesting--;
                continue;
            }

            if (nesting === 0 && ch === ':' && (expr[i + 1] === '-' || expr[i + 1] === '=')) {
                const operator = expr[i + 1] === '-' ? ':-' : ':=';
                const varName = expr.substring(0, i);
                const defaultValue = expr.substring(i + 2);
                return { varName, operator, defaultValue };
            }
        }

        return { varName: expr, operator: null };
    }

    function expandValue(value: string, depth: number, key: string): ExpandedValue {
        if (depth > maxDepth) return { value, unresolved: value.includes('${') };

        let cursor = 0;
        let out = '';
        let unresolved = false;

        while (cursor < value.length) {
            const start = value.indexOf('${', cursor);
            if (start === -1) {
                out += value.substring(cursor);
                break;
            }

            out += value.substring(cursor, start);

            const end = findClosingBrace(value, start + 2);
            if (end === null) {
                unresolved = true;
                out += value.substring(start);
                break;
            }

            const expr = value.substring(start + 2, end);
            const { varName, operator, defaultValue } = splitTopLevelOperator(expr);

            const resolved = readEnv(varName, key);
            const resolvedValue = resolved?.value;
            const shouldTreatEmptyAsMissing = defaultValue !== undefined;
            const isMissing = resolvedValue === undefined || (shouldTreatEmptyAsMissing && resolvedValue === '');

            if (!isMissing) {
                options?.onResolvedValue?.(resolvedValue);
                if (process.env.DEBUG) {
                    logger.debug('[EXPAND ENV] Expanded one referenced value from daemon environment');
                }

                if (resolvedValue === '' && !Object.hasOwn(assignedEnv, envKey(varName))) {
                    logger.warn('[EXPAND ENV] Referenced daemon environment value is empty');
                }

                unresolved ||= resolved?.unresolved === true;
                out += resolvedValue;
            } else if (defaultValue !== undefined) {
                if (process.env.DEBUG) {
                    logger.debug('[EXPAND ENV] Used a default for one missing environment reference');
                }

                const expandedDefault = expandValue(defaultValue, depth + 1, key);
                if (operator === ':=') {
                    assignedEnv[envKey(varName)] = expandedDefault;
                }
                unresolved ||= expandedDefault.unresolved;
                out += expandedDefault.value;
            } else {
                unresolved = true;
                undefinedVars.push(varName);
                out += value.substring(start, end + 1);
            }

            cursor = end + 1;
        }

        return { value: out, unresolved };
    }

    for (const key of Object.keys(envVars)) {
        if (expandEntry(key).unresolved) options?.onUnresolvedDestination?.(key);
    }

    // Log warning if any variables couldn't be resolved
    const warnOnUndefined = options?.warnOnUndefined ?? true;
    const uniqueUndefinedVars = Array.from(new Set(undefinedVars));
    if (warnOnUndefined && uniqueUndefinedVars.length > 0) {
        logger.warn(
            `[EXPAND ENV] Profile environment contains ${uniqueUndefinedVars.length} unresolved reference(s)`,
        );
    }

    return Object.fromEntries([...expanded].map(([key, result]) => [key, result.value]));
}
