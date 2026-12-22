import { readFile, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import type { AgentCatalogEntry } from '@/agent/catalog/types';
import { resolveConnectedServiceNativeHomeRoot } from '@/daemon/connectedServices/stateSharing/applyConnectedServiceStateSharingDescriptor';
import { resolveHomeDirFromEnvironment } from '@/utils/path/expandHomeDirPath';

export type AgentNativeHomeReadService = Readonly<{
  root: string;
  readFiles(fileIds: readonly string[]): Promise<Readonly<Record<string, Uint8Array>>>;
}>;

export async function resolveNativeAgentSessionNativeHomeService(params: Readonly<{
  agent: Readonly<{ catalogEntry?: Pick<AgentCatalogEntry, 'getConnectedServiceStateSharingDescriptor'> | null }>;
  sourceEnvironment: Readonly<Record<string, string>>;
}>): Promise<AgentNativeHomeReadService | null> {
  const descriptor = await params.agent.catalogEntry?.getConnectedServiceStateSharingDescriptor?.().catch(() => null);
  if (descriptor?.providerSupportStatus !== 'supported' || !descriptor.nativeHome) return null;
  // The source override belongs to state sharing. Read credentials from the home the Agent launches with.
  const { sourceEnvironmentKey: _sourceEnvironmentKey, ...launchHome } = descriptor.nativeHome;
  return createAgentNativeHomeReadService({
    root: resolveConnectedServiceNativeHomeRoot({
      nativeHome: launchHome,
      sourceEnvironment: params.sourceEnvironment,
      homeDir: resolveHomeDirFromEnvironment(params.sourceEnvironment),
    }),
    declaredFileIds: descriptor.authIsolation.secretEntries,
  });
}

function resolveDeclaredPath(root: string, fileId: string): string {
  const resolvedRoot = resolve(root);
  const path = resolve(join(resolvedRoot, fileId));
  const relativePath = relative(resolvedRoot, path);
  if (
    !fileId
    || fileId.includes('\\')
    || relativePath.length === 0
    || relativePath.startsWith('..')
    || isAbsolute(relativePath)
  ) {
    throw new Error('connected_service_native_home_credential_path_unsafe');
  }
  return path;
}

export function createAgentNativeHomeReadService(input: Readonly<{
  root: string;
  declaredFileIds: readonly string[];
}>): AgentNativeHomeReadService | null {
  if (input.declaredFileIds.length === 0) return null;
  const declaredFileIdSet = new Set(input.declaredFileIds);
  return Object.freeze({
    root: input.root,
    async readFiles(fileIds) {
      const files: Record<string, Uint8Array> = Object.create(null);
      let canonicalRoot: string;
      try {
        canonicalRoot = await realpath(input.root);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return Object.freeze(files);
        throw error;
      }
      for (const fileId of fileIds) {
        if (!declaredFileIdSet.has(fileId)) {
          throw new Error('connected_service_native_home_credential_file_undeclared');
        }
      }
      const entries = await Promise.all(fileIds.map(async fileId => {
        try {
          const canonicalPath = await realpath(resolveDeclaredPath(input.root, fileId));
          const relativePath = relative(canonicalRoot, canonicalPath);
          if (
            relativePath.length === 0
            || relativePath.startsWith('..')
            || isAbsolute(relativePath)
          ) {
            throw new Error('connected_service_native_home_credential_path_unsafe');
          }
          return [fileId, new Uint8Array(await readFile(canonicalPath))] as const;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
          return null;
        }
      }));
      for (const entry of entries) {
        if (entry) files[entry[0]] = entry[1];
      }
      return Object.freeze(files);
    },
  });
}
