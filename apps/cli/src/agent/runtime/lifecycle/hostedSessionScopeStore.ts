import { AsyncLocalStorage } from 'node:async_hooks';
import type { HostedSessionScope } from './hostedSessionScope';

/**
 * The single AsyncLocalStorage instance backing `hostedSessionScope.ts`.
 * Kept free of runtime configuration imports so cold CLI helpers can read the
 * ambient Session environment and cwd without loading Zod or transfer configs.
 */
export const hostedSessionScope = new AsyncLocalStorage<HostedSessionScope>();

export function readHostedSessionScope(): HostedSessionScope | undefined {
  return hostedSessionScope.getStore();
}

/** The current Session's process environment; `process.env` outside a Session. */
export function sessionProcessEnvironment(): NodeJS.ProcessEnv {
  return hostedSessionScope.getStore()?.environment ?? process.env;
}

/** The current Session's working directory; the process cwd outside a Session. */
export function sessionWorkingDirectory(): string {
  return hostedSessionScope.getStore()?.workingDirectory ?? process.cwd();
}
