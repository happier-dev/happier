import { configuration } from '@/configuration';
import { createCustomAcpAdmittedRuntimeFixture } from '@/plugins/testkit/customAcp';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';

/** Real source activation through the canonical SDK fixture; not packaged-byte evidence. */
export function createCustomAcpAdmissionRuntimeFixture(otherPluginIds: readonly string[] = []) {
  return createCustomAcpAdmittedRuntimeFixture({
    happyHomeDir: configuration.happyHomeDir,
    controller: pluginReloadController,
    runtimeOptions: { pluginIds: otherPluginIds, accountStorageDependencies: { readCredentials: async () => null } },
  });
}
