import { readFile, realpath, stat } from 'node:fs/promises';
import { RegistryFetchErrorV1, type RegistryFetchContextV1 } from '@happier-dev/protocol/registries';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import type { PluginReloadController } from '@/plugins/runtime/reload/controller';
import { resolvePortablePluginRelativePath } from '@/plugins/manifest/portableRelativePath';
import { isCanonicalAbsolutePathInsideRoot } from '@/utils/path/expandHomeDirPath';

/** Read inert content from the existing admitted source; never import an author module. */
export function createCliRegistryPackageContentV1(input: Readonly<{
  pluginRuntime?: PluginReloadController; signal?: AbortSignal;
}> = {}): NonNullable<RegistryFetchContextV1['packageContent']> {
  const controller = input.pluginRuntime ?? pluginReloadController;
  return { async read(source) {
    input.signal?.throwIfAborted();
    let lease = controller.tryAcquireRuntimeRegistry();
    if (!lease) throw new RegistryFetchErrorV1({ state: 'invalid_source' });
    try {
      const reference = source.packageContent;
      const findMatchingDeclaration = (registry: NonNullable<typeof lease>['registry']) => {
        const contributes = registry.contributes;
        if (contributes.occurrenceIdsByPluginId?.[reference.pluginId] !== reference.occurrenceId) {
          return null;
        }
        const declaration = contributes.registrySources?.find(entry => entry.pluginId === reference.pluginId
          && entry.definition.id === source.origin.localId);
        if (!declaration
          || declaration.pluginVersion !== reference.pluginVersion
          || !('packageContent' in declaration.definition)
          || declaration.definition.packageContent.path !== reference.path) {
          return null;
        }
        return declaration;
      };
      const assertCurrent = async (expectedRootPath?: string) => {
        input.signal?.throwIfAborted();
        if (!controller.isRuntimeRegistryCurrent(lease!.registry)) {
          const nextLease = controller.tryAcquireRuntimeRegistry();
          if (!nextLease) throw new RegistryFetchErrorV1({ state: 'invalid_source' });
          const previousLease = lease!;
          lease = nextLease;
          await previousLease.release();
          input.signal?.throwIfAborted();
          if (!controller.isRuntimeRegistryCurrent(lease.registry)) {
            throw new RegistryFetchErrorV1({ state: 'invalid_source' });
          }
        }
        const declaration = findMatchingDeclaration(lease!.registry);
        if (!declaration || (expectedRootPath !== undefined && declaration.pluginRootPath !== expectedRootPath)) {
          throw new RegistryFetchErrorV1({ state: 'invalid_source' });
        }
        return declaration;
      };
      const declaration = await assertCurrent();
      const root = await realpath(declaration.pluginRootPath);
      const resolved = resolvePortablePluginRelativePath({ rootPath: root, value: reference.path, label: 'registry package content' });
      if (!resolved.ok) throw new RegistryFetchErrorV1({ state: 'invalid_source' });
      const path = await realpath(resolved.path);
      if (!isCanonicalAbsolutePathInsideRoot(root, path) || !(await stat(path)).isFile()) {
        throw new RegistryFetchErrorV1({ state: 'invalid_source' });
      }
      const text = await readFile(path, 'utf8');
      await assertCurrent(declaration.pluginRootPath);
      return { text, fetchedAt: Date.now() };
    } catch (error) {
      input.signal?.throwIfAborted();
      if (error instanceof RegistryFetchErrorV1) throw error;
      if (error && typeof error === 'object' && 'code' in error
        && ['ENOENT', 'ENOTDIR', 'EACCES', 'ELOOP'].includes(String(error.code))) {
        throw new RegistryFetchErrorV1({ state: 'invalid_source' });
      }
      throw error;
    } finally { await lease?.release(); }
  } };
}
