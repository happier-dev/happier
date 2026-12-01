import type { createDaemonPluginChangeService } from './changeService';

type PrepareChange = Parameters<typeof createDaemonPluginChangeService>[0]['prepare'];

export function prepareInstallationOnly(
  prepare: (request: Parameters<PrepareChange>[0]) => ReturnType<PrepareChange>,
): PrepareChange {
  return (request) => prepare(request);
}
