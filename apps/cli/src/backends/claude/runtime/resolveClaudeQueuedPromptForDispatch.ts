import {
  prepareProviderPromptForDispatch,
  type ProviderPromptDispatchSession,
} from '@/agent/runtime/prompt/resolveProviderPromptForDispatch';
import type { ReplaySeedSettlementResultV1 } from '@/agent/runtime/replaySeed/replaySeedV1';
import { resolveTrustedSessionAttachmentFilePaths } from '@/session/attachments/resolveTrustedSessionAttachmentLocalImagePaths';
import type { EnhancedMode } from '@/backends/claude/loop';
import { parseSpecialCommand } from '@happier-dev/protocol';
import { parseCheckpointsCommand, parseRewindCommand } from '@/backends/claude/remote/agentSdk/claudeAgentSdkSlashCommands';

type ClaudeQueuedPrompt = Readonly<{
  sessionClient: ProviderPromptDispatchSession;
  sessionDirectory: string;
  batch: Readonly<{
    message: string;
    providerPromptMeta?: unknown;
    mode: Pick<EnhancedMode, 'localId' | 'replaySeedAllowed'>;
  }>;
}>;

type ResolvedClaudeQueuedPrompt = Readonly<{
  message: string;
  didBootstrap: boolean;
  seedApplied: boolean;
  /** Call only after Claude accepted this prompt; see the replay-seed owner. */
  settleReplaySeedOnProviderAcceptance: () => Promise<ReplaySeedSettlementResultV1>;
}>;

export async function resolveClaudeQueuedPromptForDispatch(
  params: ClaudeQueuedPrompt & Readonly<{ didBootstrap: boolean }>,
): Promise<ResolvedClaudeQueuedPrompt> {
  const finalize = await prepareClaudeQueuedPromptForDispatch(params);
  return await finalize(params.didBootstrap);
}

/** Claude's single adapter from a raw queued message to the exact provider prompt. */
export async function prepareClaudeQueuedPromptForDispatch(
  params: ClaudeQueuedPrompt,
): Promise<(didBootstrap: boolean) => Promise<ResolvedClaudeQueuedPrompt>> {
  // Local handlers consume the raw command grammar, not model-facing context.
  // Reuse their parsers; /compact and other provider commands still finalize normally.
  const localCommand = parseSpecialCommand(params.batch.message).type === 'clear'
    || parseCheckpointsCommand(params.batch.message) !== null
    || parseRewindCommand(params.batch.message) !== null;
  const uploads = localCommand ? [] : [...await resolveTrustedSessionAttachmentFilePaths({
    cwd: params.sessionDirectory,
    metadata: params.batch.providerPromptMeta,
  })];
  // Claude's terminal converts standalone image paths into native image payloads on paste,
  // removing those lines from the text echoed by UserPromptSubmit. Keep file-read hints in prose.
  const providerContext = uploads.length > 0
    ? ['Use these absolute paths to read the uploaded files:', ...uploads.map((path) => `- ${JSON.stringify(path)}`)].join('\n')
    : undefined;

  const finalize = await prepareProviderPromptForDispatch({
    session: params.sessionClient,
    userText: params.batch.message,
    meta: localCommand ? undefined : params.batch.providerPromptMeta,
    allowSeed: !localCommand && params.batch.mode.replaySeedAllowed !== false,
    localId: params.batch.mode.localId ?? null,
    providerContext,
  });

  return async (didBootstrap) => {
    const resolution = await finalize({ nowMs: Date.now(), refreshMetadataBeforeRead: !didBootstrap });
    return {
      message: resolution.providerPrompt,
      didBootstrap: true,
      seedApplied: resolution.seedApplied,
      settleReplaySeedOnProviderAcceptance: resolution.settleReplaySeedOnProviderAcceptance,
    };
  };
}
