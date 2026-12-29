import { join } from 'node:path';

import { readOrCreateDeviceLocalSecretStorage } from '@/daemon/deviceLocalSecretStorage';
import { createPluginSecretStore } from '@/plugins/runtime/context/secrets';
import { resolvePluginStorePaths } from '@/plugins/store/paths';

const HOST_NAMESPACE = 'happier.npm.registry.credentials';

export function createNpmRegistryCredentialStore(params?: Readonly<{ happyHomeDir?: string }>): Readonly<{
  set(ref: string, authorizationHeader: string): Promise<void>;
  get(ref: string): Promise<string | null>;
  delete(ref: string): Promise<void>;
  has(ref: string): Promise<boolean>;
  listRefs(): Promise<readonly string[]>;
}> {
  const paths = resolvePluginStorePaths(params);
  let storePromise: Promise<ReturnType<typeof createPluginSecretStore>> | undefined;
  function resolveStore(): Promise<ReturnType<typeof createPluginSecretStore>> {
    return storePromise ??= readOrCreateDeviceLocalSecretStorage({
      path: join(paths.happyHomeDir, 'device-local-secret-key.json'),
    }).then((storage) => createPluginSecretStore({
      pluginId: HOST_NAMESPACE,
      paths,
      secretKey: storage.deriveSecretKey({ purpose: 'npm_registry_credentials' }),
    }));
  }

  async function listRefs(): Promise<readonly string[]> {
    const store = await resolveStore();
    return (await store.list()).map(({ name }) => name);
  }

  return Object.freeze({
    set: async (ref, value) => (await resolveStore()).set(ref, value),
    get: async (ref) => (await resolveStore()).get(ref),
    delete: async (ref) => (await resolveStore()).delete(ref),
    has: async (ref) => (await listRefs()).includes(ref),
    listRefs,
  });
}
