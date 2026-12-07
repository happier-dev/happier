/**
 * ACP Backend Factory Helper
 *
 * Provides a simplified factory function for creating ACP-based agent backends.
 * Use this when you need to create a generic ACP backend without agent-specific
 * configuration (timeouts, filtering, etc.).
 *
 * For agent-specific backends, use catalog/plugin-owned ACP backend definitions
 * that include their provider-specific transport handlers.
 *
 * @module createAcpBackend
 */

import { AcpBackend, type AcpBackendOptions } from './AcpBackend';

/**
 * Options for creating an ACP backend: exactly the backend's own options, so the
 * factory can never silently drop a field a caller sets.
 */
export type CreateAcpBackendOptions = AcpBackendOptions;

/**
 * Create a generic ACP backend.
 *
 * This is a low-level factory for creating ACP backends. For most use cases,
 * prefer the agent-specific factories that include proper transport handlers:
 *
 * ```typescript
 * import { createAcpBackend } from '@/agent/acp';
 * const backend = createAcpBackend({
 *   agentName: 'gemini',
 *   cwd: '/path/to/project',
 *   command: 'gemini',
 *   args: ['--experimental-acp'],
 * });
 * ```
 *
 * @param options - Configuration options
 * @returns AcpBackend instance
 */
export function createAcpBackend(options: CreateAcpBackendOptions): AcpBackend {
  return new AcpBackend(options);
}
