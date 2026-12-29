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
        /** Reports unresolved authored references, including those carried through sibling values. */
        onUnresolvedReferences?: (key: string, names: readonly string[]) => void;
    }
): Record<string, string> {
    const undefinedVars: string[] = [];
    type Expansion = { value: string; unresolved?: readonly string[] };
    const entries = new Map<string, Expansion>();
    const assignedEnv = new Map<string, Expansion>();
    const maxDepth = 5;
    const windows = process.platform === 'win32';
    const envKey = (name: string) => windows ? name.toUpperCase() : name;
    const siblingKeys = windows ? new Map(Object.keys(envVars).map(key => [envKey(key), key])) : undefined;
    let sourceKeys: Map<string, string> | undefined;

    const expanding = new Set<string>();

    function expandEntry(key: string): Expansion {
        const previous = entries.get(key);
        if (previous) return previous;

        expanding.add(key);
        const entry = options?.literalNames?.has(key)
            ? { value: envVars[key] }
            : expandValue(envVars[key], 0, key);
        expanding.delete(key);
        entries.set(key, entry);
        return entry;
    }

    function readEnv(varName: string, key: string): Expansion | undefined {
        const identity = envKey(varName);
        const assigned = assignedEnv.get(identity);
        if (assigned) return assigned;

        const sibling = siblingKeys?.get(identity) ?? varName;
        if (identity !== envKey(key) && Object.hasOwn(envVars, sibling)) {
            return expanding.has(sibling) ? undefined : expandEntry(sibling);
        }
        // Spread copies of process.env lose Windows' case-insensitive lookup.
        if (windows) sourceKeys ??= new Map(Object.keys(sourceEnv).map(name => [envKey(name), name]));
        const value = sourceEnv[sourceKeys?.get(identity) ?? varName];
        return value === undefined ? undefined : { value };
    }

    function findClosingBrace(value: string, startAfterOpeningBrace: number, balanceLiteralBraces: boolean): number | null {
        const openings = ['expansion'];
        let quoted = false;
        for (let i = startAfterOpeningBrace; i < value.length; i++) {
            const ch = value[i];
            if (quoted) {
                if (ch === '\\') i++;
                else if (ch === '"') quoted = false;
                continue;
            }

            if (ch === '"' && openings.at(-1) === 'literal') {
                quoted = true;
            } else if (ch === '$' && value[i + 1] === '{') {
                openings.push('expansion');
                i++;
            } else if (ch === '{' && balanceLiteralBraces) {
                openings.push('literal');
            } else if (ch === '}') {
                openings.pop();
                if (openings.length === 0) return i;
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

    function expandValue(value: string, depth: number, key: string): Expansion {
        if (depth > maxDepth) return value.includes('${') ? { value, unresolved: ['unknown'] } : { value };

        let cursor = 0;
        let out = '';
        let unresolved: string[] | undefined;
        function append(expansion: Expansion): void {
            out += expansion.value;
            if (expansion.unresolved) (unresolved ??= []).push(...expansion.unresolved);
        }

        while (cursor < value.length) {
            const start = value.indexOf('${', cursor);
            if (start === -1) {
                out += value.substring(cursor);
                break;
            }

            out += value.substring(cursor, start);

            // Prefer a balanced object fallback, while accepting existing literal opening braces.
            const end = findClosingBrace(value, start + 2, true) ?? findClosingBrace(value, start + 2, false);
            if (end === null) {
                append({ value: value.substring(start), unresolved: ['unknown'] });
                break;
            }

            const expr = value.substring(start + 2, end);
            const { varName, operator, defaultValue } = splitTopLevelOperator(expr);

            const resolved = readEnv(varName, key);
            if (resolved && (defaultValue === undefined || resolved.value !== '')) {
                options?.onResolvedValue?.(resolved.value);
                if (process.env.DEBUG) {
                    logger.debug('[EXPAND ENV] Expanded one referenced value from daemon environment');
                }

                if (resolved.value === '' && !assignedEnv.has(envKey(varName))) {
                    logger.warn('[EXPAND ENV] Referenced daemon environment value is empty');
                }

                append(resolved);
            } else if (defaultValue !== undefined) {
                if (process.env.DEBUG) {
                    logger.debug('[EXPAND ENV] Used a default for one missing environment reference');
                }

                const expandedDefault = expandValue(defaultValue, depth + 1, key);
                if (operator === ':=') {
                    assignedEnv.set(envKey(varName), expandedDefault);
                }
                append(expandedDefault);
            } else {
                undefinedVars.push(varName);
                append({ value: value.substring(start, end + 1), unresolved: [varName || 'unknown'] });
            }

            cursor = end + 1;
        }

        return { value: out, unresolved };
    }

    for (const key of Object.keys(envVars)) {
        const { unresolved } = expandEntry(key);
        if (unresolved) options?.onUnresolvedReferences?.(key, unresolved);
    }

    // Log warning if any variables couldn't be resolved
    const warnOnUndefined = options?.warnOnUndefined ?? true;
    const uniqueUndefinedVars = Array.from(new Set(undefinedVars));
    if (warnOnUndefined && uniqueUndefinedVars.length > 0) {
        logger.warn(
            `[EXPAND ENV] Profile environment contains ${uniqueUndefinedVars.length} unresolved reference(s)`,
        );
    }

    return Object.fromEntries([...entries].map(([key, entry]) => [key, entry.value]));
}
