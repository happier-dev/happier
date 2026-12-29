import type {
  AgentProviderCliAttachDeclarationV1,
  AttachSessionMetadata,
} from '@happier-dev/plugin-sdk/agents/runtime';

export function piTerminalPresentation(path: string, args: readonly string[]) {
  return {
    kind: 'provider_attach' as const,
    metadata: { path, runtimeDescriptorV1: { v: 1 as const, agentId: 'pi', agent: { piTerminalArgs: JSON.stringify(args) } } },
  };
}

export const piTerminalAttach: AgentProviderCliAttachDeclarationV1 = {
  resolveTarget({ metadata }: { metadata: AttachSessionMetadata }) {
    const descriptor = metadata.runtimeDescriptorV1;
    const args = descriptor?.agent.piTerminalArgs;
    return typeof args === 'string'
      ? { ok: true, value: { args } }
      : { ok: false, reason: 'Pi’s native terminal is available from the active session.' };
  },
  createArgs(target) {
    const args: unknown = JSON.parse(target.args);
    return Array.isArray(args) && args.every((value): value is string => typeof value === 'string') ? args : [];
  },
  resolveReachability() {
    return null;
  },
};
