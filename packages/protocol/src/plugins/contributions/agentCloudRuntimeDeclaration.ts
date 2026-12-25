export function declaresCloudRuntimeBesideAcp(runtime: unknown): runtime is Readonly<{ kind: 'acp'; cloud: true }> {
  return typeof runtime === 'object' && runtime !== null
    && 'kind' in runtime && runtime.kind === 'acp' && 'cloud' in runtime && runtime.cloud === true;
}
