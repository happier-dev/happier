export function isReleasedRegistryAgentCommand(command: string | undefined): command is 'goose' {
  return command === 'goose';
}

/** Resolve a released Agent command after current Agent, plugin and Action commands had their normal turn. */
export async function resolveReleasedRegistryAgentCommand(
  command: string | undefined,
  signal?: AbortSignal,
): Promise<
  | { kind: 'launch'; definitionId: string }
  | { kind: 'add'; selector: string }
  | { kind: 'catalog-unavailable'; reason: string }
  | null
> {
  if (!isReleasedRegistryAgentCommand(command)) return null;
  const [
    { BUILT_IN_ACP_REGISTRY_SOURCE_V1 },
    { resolveAcpRegistryRuntimeV1 },
    { readStoredCredentials },
    { createRequesterAgentReads },
    { resolveServerHttpBaseUrl },
  ] = await Promise.all([
    import('@happier-dev/protocol/registries/registrySourcesV1'),
    import('@happier-dev/protocol/acp/catalog/registry/mapAcpRegistryAgentV1'),
    import('@/persistence'),
    import('@/session/creation/requesterAgentReads'),
    import('@/api/client/serverHttpBaseUrl'),
  ]);
  const selector = `${BUILT_IN_ACP_REGISTRY_SOURCE_V1.id}/${command}`;
  const credentials = await readStoredCredentials();
  if (!credentials) return { kind: 'add', selector };
  const catalog = await createRequesterAgentReads({
    credentials, serverHttpBaseUrl: resolveServerHttpBaseUrl(), signal, isCurrent: async () => !signal?.aborted,
  }).readAcpCatalog();
  signal?.throwIfAborted();
  if (catalog.status !== 'ready') {
    return { kind: 'catalog-unavailable', reason: 'reason' in catalog ? catalog.reason : catalog.status };
  }
  const definition = catalog.record.definitions.find(entry => resolveAcpRegistryRuntimeV1(entry).registryRuntime === 'goose');
  return definition ? { kind: 'launch', definitionId: definition.id } : { kind: 'add', selector };
}
