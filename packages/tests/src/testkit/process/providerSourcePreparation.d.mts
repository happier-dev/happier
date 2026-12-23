export function shouldUseCliSourceEntrypoint(env: NodeJS.ProcessEnv): boolean;
export function shouldSkipServerSharedDepsBuild(env: NodeJS.ProcessEnv): boolean;
export function resolveCoreSlowSourceModeDefaults(env: NodeJS.ProcessEnv): Record<string, string>;
export function resolveServerSourceModeDefaults(env: NodeJS.ProcessEnv): Record<string, string>;
export function shouldUseServerSourceEntrypoint(env: NodeJS.ProcessEnv): boolean;
