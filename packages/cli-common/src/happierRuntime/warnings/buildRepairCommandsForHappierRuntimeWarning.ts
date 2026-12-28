import type { HappierRuntimeWarning } from '../types.js';

export function buildRepairCommandsForHappierRuntimeWarning(code: HappierRuntimeWarning['code'], cliToolName = 'happier'): string[] {
  if (code === 'DAEMON_STARTED_WITH_DIFFERENT_CLI') {
    return [`${cliToolName} service repair --yes`, `${cliToolName} daemon restart`];
  }
  if (code === 'ORPHAN_DAEMON_SERVICE') {
    return [`${cliToolName} service repair --yes`, `${cliToolName} service list --json`];
  }
  if (
    code === 'DUPLICATE_DEFAULT_FOLLOWING_DAEMON_SERVICE'
    || code === 'CONFLICTING_PINNED_DAEMON_SERVICES_FOR_SERVER'
    || code === 'DEFAULT_AND_PINNED_DAEMON_SERVICE_CONFLICT'
    || code === 'LEGACY_PINNED_DAEMON_SERVICE'
  ) {
    return [`${cliToolName} service repair --dry-run`, `${cliToolName} service list --json`];
  }
  if (code === 'MULTIPLE_HAPPIER_INSTALLATIONS_ON_PATH') {
    return [`${cliToolName} service repair --dry-run`, `${cliToolName} doctor --json`];
  }
  return [];
}
