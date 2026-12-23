/** Settings the Server declares that a daemon also reads, or that are ordinary names in a person's own environment. */
export declare const DAEMON_SHARED_SERVER_ENV_NAMES: readonly string[];
/** True for a setting that belongs to the Server alone. */
export declare function isServerOnlyEnvName(name: string): boolean;
/** The environment for a daemon, or for any CLI command that can start one: without the Server's own settings. */
export declare function omitServerOnlyEnv(env: Readonly<Record<string, string | undefined>>): Record<string, string | undefined>;
