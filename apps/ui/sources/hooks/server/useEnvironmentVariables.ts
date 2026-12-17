import { useState, useEffect, useMemo } from 'react';
import { SECRET_ENVIRONMENT_VARIABLE_NAME_PATTERN } from '@happier-dev/protocol/profiles/environmentVariables';
import { machineBash, machinePreviewEnv, type EnvPreviewSecretsPolicy, type PreviewEnvValue } from '@/sync/ops';
import {
    buildEnvironmentVariableShellFallbackCommand,
    parseEnvironmentVariableShellFallbackOutput,
} from './environmentVariableShellFallback';

// Re-export pure utility functions from envVarUtils for backwards compatibility
export { resolveEnvVarSubstitution, extractEnvVarReferences } from './envVarUtils';

interface EnvironmentVariables {
    [varName: string]: string | null; // null = variable not set in daemon environment
}

interface UseEnvironmentVariablesResult {
    variables: EnvironmentVariables;
    meta: Record<string, PreviewEnvValue>;
    policy: EnvPreviewSecretsPolicy | null;
    isPreviewEnvSupported: boolean;
    isLoading: boolean;
}

const emptyPreview: UseEnvironmentVariablesResult = {
    variables: Object.freeze({}), meta: Object.freeze({}), policy: null, isPreviewEnvSupported: false, isLoading: false,
};
const pendingPreview = { ...emptyPreview, isLoading: true };

interface UseEnvironmentVariablesOptions {
    /**
     * When provided, the daemon will compute an effective spawn environment:
     * effective = { ...daemon.process.env, ...expand(extraEnv) }
     * This makes previews exactly match what sessions will receive.
     */
    extraEnv?: Record<string, string>;
    /**
     * Marks variables as sensitive (at minimum). The daemon may also treat vars as sensitive
     * based on name heuristics (TOKEN/KEY/etc).
     */
    sensitiveKeys?: string[];
    /**
     * Optional routing metadata for server-scoped RPC calls.
     */
    serverId?: string | null;
}

/**
 * Queries environment variable values from the daemon's process environment.
 *
 * IMPORTANT: This queries the daemon's ACTUAL environment (where CLI runs),
 * NOT a new shell session. This ensures ${VAR} substitutions in profiles
 * resolve to the values the daemon was launched with.
 *
 * Performance: Batches multiple variables into a single machineBash() call
 * to minimize network round-trips.
 *
 * @param machineId - Machine to query (null = skip query, return empty result)
 * @param varNames - Array of variable names to fetch (e.g., ['Z_AI_MODEL', 'DEEPSEEK_BASE_URL'])
 * @returns Environment variable values and loading state
 *
 * @example
 * const { variables, isLoading } = useEnvironmentVariables(
 *     machineId,
 *     ['Z_AI_MODEL', 'Z_AI_BASE_URL']
 * );
 * const model = variables['Z_AI_MODEL']; // 'GLM-4.6' or null if not set
 */
export function useEnvironmentVariables(
    machineId: string | null,
    varNames: string[],
    options?: UseEnvironmentVariablesOptions
): UseEnvironmentVariablesResult {
    // Validate before building the key so invalid names cannot alias a batch of valid names.
    const validVarNames = useMemo(() => varNames.filter(name => /^[A-Z_][A-Z0-9_]*$/.test(name)), [varNames]);
    const sortedVarNames = useMemo(() => [...validVarNames].sort().join(','), [validVarNames]);
    const extraEnvKey = useMemo(() => {
        const entries = Object.entries(options?.extraEnv ?? {}).sort(([a], [b]) => a.localeCompare(b));
        return JSON.stringify(entries);
    }, [options?.extraEnv]);
    const sensitiveKeysKey = useMemo(() => {
        const entries = [...(options?.sensitiveKeys ?? [])].sort((a, b) => a.localeCompare(b));
        return JSON.stringify(entries);
    }, [options?.sensitiveKeys]);

    // Match publication to the same inputs that trigger the RPC. A consumer can render
    // under a different Home or Machine before the previous effect has been cleaned up.
    const request = useMemo(() => machineId && sortedVarNames ? {
        machineId, serverId: options?.serverId, keys: validVarNames,
        extraEnv: options?.extraEnv, sensitiveKeys: options?.sensitiveKeys,
    } : null, [extraEnvKey, machineId, options?.serverId, sensitiveKeysKey, sortedVarNames]);
    const [published, setPublished] = useState<{
        request: NonNullable<typeof request>;
        result: UseEnvironmentVariablesResult;
    } | null>(null);

    useEffect(() => {
        if (!request) {
            setPublished(null);
            return;
        }
        let cancelled = false;
        const controller = new AbortController();
        const { machineId, serverId, keys: validVarNames, extraEnv, sensitiveKeys } = request;

        const fetchVars = async () => {
            const results: EnvironmentVariables = {};
            const metaResults: Record<string, PreviewEnvValue> = {};
            const publish = (policy: EnvPreviewSecretsPolicy | null) => {
                if (cancelled) return;
                setPublished({ request, result: {
                    variables: results, meta: metaResults, policy,
                    isPreviewEnvSupported: policy !== null, isLoading: false,
                } });
            };

            // Prefer daemon-native env preview if supported (more accurate + supports secret policy).
            const preview = await machinePreviewEnv(machineId, {
                keys: validVarNames,
                extraEnv,
                sensitiveKeys,
            }, {
                serverId,
                signal: controller.signal,
            });

            if (cancelled) return;

            if (preview.supported) {
                const response = preview.response;
                validVarNames.forEach((name) => {
                    const entry = response.values[name];
                    if (entry) {
                        metaResults[name] = entry;
                        results[name] = entry.value;
                    } else {
                        // Defensive fallback: treat as unset.
                        metaResults[name] = {
                            value: null,
                            isSet: false,
                            isSensitive: false,
                            isForcedSensitive: false,
                            sensitivitySource: 'none',
                            display: 'unset',
                        };
                        results[name] = null;
                    }
                });

                publish(response.policy);
                return;
            }

            // A refusal cannot authorize a different probe or establish presence.
            // Only older daemons retain the existing hidden-secret convention.
            const legacy = preview.supported === false;
            const sensitiveKeysSet = new Set(sensitiveKeys ?? []);
            const safeVarNames: string[] = [];
            validVarNames.forEach((name) => {
                const isForcedSensitive = SECRET_ENVIRONMENT_VARIABLE_NAME_PATTERN.test(name);
                const isSensitive = isForcedSensitive || sensitiveKeysSet.has(name);
                if (legacy && !isSensitive) {
                    safeVarNames.push(name);
                    return;
                }
                metaResults[name] = {
                    value: null,
                    isSet: legacy,
                    isSensitive,
                    isForcedSensitive,
                    sensitivitySource: isForcedSensitive ? 'forced' : isSensitive ? 'hinted' : 'none',
                    display: 'hidden',
                };
                results[name] = null;
            });

            // Query variables in a single machineBash() call.
            //
            // IMPORTANT: This runs inside the daemon process environment on the machine, because the
            // RPC handler executes commands using Node's `exec()` without overriding `env`.
            // That means this matches what `${VAR}` expansion uses when spawning sessions on the daemon
            // (see happy-cli: expandEnvironmentVariables(..., process.env)).
            //
            // Use a shell-only null-delimited protocol so the fallback remains binary-safe and can still
            // preserve multiline values while distinguishing unset from empty-string variables.
            try {
                if (safeVarNames.length === 0) {
                    publish(null);
                    return;
                }

                const command = buildEnvironmentVariableShellFallbackCommand(safeVarNames);
                const result = await machineBash(machineId, command, '/', { serverId, signal: controller.signal });

                if (cancelled) return;

                if (result.success && result.exitCode === 0) {
                    const stdout = result.stdout;

                    const parsed = parseEnvironmentVariableShellFallbackOutput(stdout);
                    safeVarNames.forEach((name) => {
                        results[name] = Object.prototype.hasOwnProperty.call(parsed, name) ? parsed[name] : null;
                    });

                    // Ensure all requested variables have entries (even if missing from output)
                    safeVarNames.forEach(name => {
                        if (!(name in results)) {
                            results[name] = null;
                        }
                    });
                } else {
                    // Bash command failed - mark all variables as not set
                    safeVarNames.forEach(name => {
                        results[name] = null;
                    });
                }
            } catch (err) {
                if (cancelled) return;

                // RPC error (network, encryption, etc.) - mark all as not set
                safeVarNames.forEach(name => {
                    results[name] = null;
                });
            }

            if (!cancelled) {
                safeVarNames.forEach((name) => {
                    const value = results[name];
                    metaResults[name] = {
                        value,
                        isSet: value !== null,
                        isSensitive: false,
                        isForcedSensitive: false,
                        sensitivitySource: 'none',
                        display: value === null ? 'unset' : 'full',
                    };
                });
                publish(null);
            }
        };

        fetchVars();

        // Cleanup: prevent state updates after unmount
        return () => {
            cancelled = true;
            controller.abort();
        };
    }, [request]);

    if (!request) return emptyPreview;
    return published?.request === request ? published.result : pendingPreview;
}
