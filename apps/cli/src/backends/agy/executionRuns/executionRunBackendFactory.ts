import { createCatalogDefinedExecutionRunBackendFactory } from '@/agent/acp/catalog/createCatalogDefinedExecutionRunBackendFactory';
import { agyAcpRuntimeSessionModelAdapter } from '../acp/modelControls';

/**
 * Headless `agy` execution-run factory.
 *
 * On `agy 1.6.4`, both ACP `default` and `plan` modes auto-allow workspace `write_file`/`edit_file`
 * without emitting `session/request_permission` (even under `--sandbox`), because `--sandbox`
 * restricts terminal commands only and `plan` mode is a prompt-level workflow instruction rather
 * than a hard permission boundary. Restrictive headless runs (`read_only`, `no_tools`, `plan`)
 * therefore enforce hard server-side `permissions.deny` rules via an ephemeral `--cli_dir_name`
 * `settings.json` overlay plus `--sandbox`, leaving the user's `settings.json` and interactive
 * `agy` sessions untouched.
 */
export const executionRunBackendFactory = createCatalogDefinedExecutionRunBackendFactory('agy', {
  ...agyAcpRuntimeSessionModelAdapter,
  resolveCatalogBackendOptions: (options, defaults) => {
    const rawMode = String(options.permissionMode ?? '').trim().toLowerCase();
    if (rawMode === 'no_tools') {
      return {
        ...defaults,
        permissionMode: 'default',
        sandbox: true,
        executionRunRestriction: 'no_tools' as const,
      };
    }
    if (defaults.permissionMode === 'read-only' || defaults.permissionMode === 'plan') {
      return {
        ...defaults,
        permissionMode: 'plan',
        sandbox: true,
        executionRunRestriction: 'read_only' as const,
      };
    }
    return defaults;
  },
});
