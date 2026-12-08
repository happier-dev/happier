import type { AgentTranscriptFileFollowInput, AgentTranscriptFileFollowHandle } from '@happier-dev/plugin-sdk/agents/runtime';
import type { PluginExecutionScopeV1 } from '@happier-dev/protocol';
import { createPluginTranscriptFileFollowService } from './fileFollow';
import {
  createTranscriptFileFollowPathGrantRegistry,
  type MemberTranscriptFilesystemWithNativeHome,
  type TranscriptFileFollowPathGrantRegistry,
} from './fileFollowGrants';

export type AcpProviderJournalFollower = (owner: Readonly<{
  providerSessionId: string;
  signal: AbortSignal;
}>, input: Omit<AgentTranscriptFileFollowInput, 'signal'>) => Promise<AgentTranscriptFileFollowHandle>;

export type AcpProviderJournalReader = (owner: Readonly<{
  providerSessionId: string;
  signal: AbortSignal;
}>, input: Readonly<{
  path: string;
  onLine(line: string): boolean | void;
}>) => Promise<void>;

type AcpProviderJournalMemberParams = Readonly<{
  pluginId: string;
  runtimeId: string;
  scope: PluginExecutionScopeV1;
  fileFollowPathGrants?: TranscriptFileFollowPathGrantRegistry;
  memberFilesystem?: MemberTranscriptFilesystemWithNativeHome;
}>;

export function createAcpProviderJournalFollower(params: AcpProviderJournalMemberParams): AcpProviderJournalFollower {
  const fileFollowPathGrants = params.fileFollowPathGrants ?? createTranscriptFileFollowPathGrantRegistry();
  const follow = createPluginTranscriptFileFollowService({ ...params,
    readScope: () => params.scope, fileFollowPathGrants });
  return async (owner, input) => {
    owner.signal.throwIfAborted();
    if (!owner.providerSessionId.trim()) throw new Error('ACP journal requires a native session identity');
    if (params.memberFilesystem) {
      return await fileFollowPathGrants.grantOwnedFileFollow(
        { pluginId: params.pluginId, runtimeId: params.runtimeId, scope: params.scope },
        params.memberFilesystem,
        { ...input, signal: owner.signal },
      );
    }
    const grant = await fileFollowPathGrants.grant({
      pluginId: params.pluginId, runtimeId: params.runtimeId, scope: params.scope,
      path: input.path, reason: 'providerTranscriptSource',
      evidence: { kind: 'acpProviderSessionJournal', providerSessionId: owner.providerSessionId },
    });
    const revoke = () => { void grant.revoke(); };
    owner.signal.addEventListener('abort', revoke, { once: true });
    try {
      owner.signal.throwIfAborted();
      const handle = await follow.follow({ ...input, signal: owner.signal });
      if (owner.signal.aborted) {
        await handle.close({ finalDrain: false });
        owner.signal.throwIfAborted();
      }
      return Object.freeze({
        id: handle.id,
        drainNow: handle.drainNow,
        async close(options: Parameters<AgentTranscriptFileFollowHandle['close']>[0]) {
          owner.signal.removeEventListener('abort', revoke);
          await Promise.all([grant.revoke(), handle.close(options)]);
        },
      });
    } catch (error) {
      owner.signal.removeEventListener('abort', revoke);
      await grant.revoke();
      throw error;
    }
  };
}

export function createAcpProviderJournalReader(
  params: AcpProviderJournalMemberParams & Readonly<{ memberFilesystem: MemberTranscriptFilesystemWithNativeHome }>,
): AcpProviderJournalReader {
  const fileFollowPathGrants = params.fileFollowPathGrants ?? createTranscriptFileFollowPathGrantRegistry();
  return async (owner, input) => {
    owner.signal.throwIfAborted();
    if (!owner.providerSessionId.trim()) throw new Error('ACP journal requires a native session identity');
    await fileFollowPathGrants.readOwnedFile(
      { pluginId: params.pluginId, runtimeId: params.runtimeId, scope: params.scope },
      params.memberFilesystem,
      { ...input, signal: owner.signal },
    );
  };
}
