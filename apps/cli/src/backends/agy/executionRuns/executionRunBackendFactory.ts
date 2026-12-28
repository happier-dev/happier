import { createCatalogDefinedExecutionRunBackendFactory } from '@/agent/acp/catalog/createCatalogDefinedExecutionRunBackendFactory';
import { agyAcpRuntimeSessionModelAdapter } from '../acp/modelControls';

/**
 * Headless `agy` execution-run factory.
 *
 * On `agy 1.6.4`, ACP `default` mode writes workspace files via `write_file`/`edit_file` without
 * emitting `session/request_permission` (even under `--sandbox`), whereas `--sandbox` blocks shell
 * writes at the OS level (`Read-only file system`) and ACP `plan` mode prevents workspace writes
 * while keeping `read_file` and trailing structured JSON output working. Restrictive headless runs
 * (`read_only`, `no_tools`, `plan`) therefore enforce both `plan` mode and `--sandbox` without
 * changing interactive `agy` sessions.
 *
 * Known `no_tools` provider boundary on `agy 1.6.4`: `read_file` runs internally without emitting
 * `session/request_permission`, so `no_tools` guarantees zero workspace writes rather than blocking
 * local reads.
 */
export const executionRunBackendFactory = createCatalogDefinedExecutionRunBackendFactory('agy', {
  ...agyAcpRuntimeSessionModelAdapter,
  resolveCatalogBackendOptions: (_options, defaults) => (
    defaults.permissionMode === 'read-only' || defaults.permissionMode === 'plan'
      ? { ...defaults, permissionMode: 'plan', sandbox: true }
      : defaults
  ),
});
