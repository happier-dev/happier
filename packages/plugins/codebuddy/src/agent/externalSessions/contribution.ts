import { stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { mapWithConcurrency } from '@happier-dev/plugin-sdk/async';
import { isPluginError } from '@happier-dev/plugin-sdk';
import type { AgentExternalSessionsContribution, AgentExternalSessionsInvocationBounds, AgentExternalSessionsResult } from '@happier-dev/plugin-sdk/sessions/external';
import { createAgentExternalSessionsProducerOverflowFailure, getAgentExternalSessionsInvocationFailure, isAgentExternalSessionsResultWithinByteBudget } from '@happier-dev/plugin-sdk/sessions/external';
import { listCodeBuddyCandidates } from './candidates.js';
import { CodeBuddySourceError, discoverCodeBuddyFiles, isRecord, resolveCodeBuddyFile, resolveCodeBuddySource } from './source.js';
import { pageCodeBuddyTranscript, readAfterCodeBuddyTranscript, readCodeBuddyMetadata } from './transcript.js';

function isMissingCodeBuddyLog(error: unknown): boolean {
  return (error instanceof CodeBuddySourceError && error.code === 'source_unavailable')
    || (isRecord(error) && error.code === 'ENOENT');
}

export function createCodeBuddyExternalSessionsContribution(env: NodeJS.ProcessEnv = process.env): AgentExternalSessionsContribution {
  async function guarded<T>(invocation: AgentExternalSessionsInvocationBounds, operation: () => Promise<T>): Promise<AgentExternalSessionsResult<T>> {
    try {
      const value = await operation();
      const result = getAgentExternalSessionsInvocationFailure(invocation) ?? { ok: true as const, value };
      return isAgentExternalSessionsResultWithinByteBudget(result, invocation.maxSerializedBytes) ? result
        : createAgentExternalSessionsProducerOverflowFailure('CodeBuddy result does not fit the supplied result allowance.');
    } catch (error) {
      const failure = getAgentExternalSessionsInvocationFailure(invocation); if (failure) return failure;
      if (isPluginError(error) && error.code === 'JSONL_RECORD_TOO_LARGE') return { ok: false, code: error.code, message: error.message, retryable: error.retryable };
      if (error instanceof CodeBuddySourceError) return { ok: false, code: error.code === 'source_unavailable' ? 'unavailable' : error.code === 'source_discontinuity' ? 'source_invalid' : error.code, message: error.message };
      if (error instanceof Error && error.name === 'AbortError') return { ok: false, code: 'cancelled' };
      return { ok: false, code: 'agent_error', message: 'CodeBuddy native history read failed.', retryable: true };
    }
  }
  const identity: AgentExternalSessionsContribution['resolveLinkIdentity'] = async request => {
    const failure = getAgentExternalSessionsInvocationFailure(request); if (failure) return failure;
    return guarded(request, async () => {
      const resolved = await resolveCodeBuddySource(request.source, env);
      const file = await resolveCodeBuddyFile(resolved.root, { ...resolved.source, ...(typeof request.linkData?.sessionFile === 'string' ? { sessionFile: request.linkData.sessionFile } : {}) }, request.remoteSessionId, request.signal);
      return { source: { ...resolved.source, sessionFile: file }, remoteSessionId: request.remoteSessionId, linkData: { sessionFile: file } };
    });
  };
  return {
    resolveSource: async request => {
      const failure = getAgentExternalSessionsInvocationFailure(request); if (failure) return failure;
      return guarded(request, async () => {
        const resolved = await resolveCodeBuddySource(request.source, env);
        if (request.includeAccountingSource === false) return { source: resolved.source };
        const inventory = await discoverCodeBuddyFiles(resolved.root, request.signal);
        return { source: resolved.source, accountingSource: { rootPath: resolved.homeDir, rootField: 'homeDir', resourceKey: `codebuddy:${resolved.root}`, changeObservation: 'watch_file_changes' as const,
          watchFileChanges: { files: [...inventory.files], topologyDirectories: [...inventory.topologyDirectories] } } };
      });
    },
    listCandidates: async request => {
      // Scan deadlines yield partial pages; hard invocation cancellation remains final.
      if (request.signal.aborted) return getAgentExternalSessionsInvocationFailure(request)!;
      return guarded(request, () => listCodeBuddyCandidates(request, env));
    },
    localHistory: {
      storage: 'files',
      describeLogs: request => guarded(request, async () => {
        const resolved = await resolveCodeBuddySource(request.source, env).catch((error: unknown) => {
          if (isMissingCodeBuddyLog(error)) return null;
          throw error;
        });
        const hints = request.candidates.map(candidate => candidate.linkData?.sessionFile ?? candidate.paths?.[0]);
        const filesById = new Map<string, string[]>();
        if (resolved && hints.some(hint => typeof hint !== 'string')) {
          const inventory = await discoverCodeBuddyFiles(resolved.root, request.signal);
          for (const file of inventory.files) {
            const id = basename(file, '.jsonl');
            const matches = filesById.get(id) ?? [];
            matches.push(file);
            filesById.set(id, matches);
          }
        }
        const logs = await mapWithConcurrency(request.candidates, 16, async (candidate, index) => {
          const { remoteSessionId } = candidate;
          const missing = { remoteSessionId, exists: false, paths: null, sizeBytes: null, subagentTranscripts: null, mtimeMs: null };
          if (!resolved) return missing;
          const matches = filesById.get(remoteSessionId);
          const hint = hints[index];
          const sessionFile = typeof hint === 'string' ? hint : matches?.[0];
          if (!sessionFile) return missing;
          if (matches && matches.length > 1) throw new CodeBuddySourceError('source_invalid', 'Ambiguous CodeBuddy session identity.');
          try {
            const file = await resolveCodeBuddyFile(resolved.root, { ...resolved.source, sessionFile }, remoteSessionId, request.signal);
            const info = await stat(file);
            if (!info.isFile()) return missing;
            return { remoteSessionId, exists: true, paths: [file], sizeBytes: info.size,
              subagentTranscripts: null, mtimeMs: Math.max(0, Math.trunc(info.mtimeMs)) };
          } catch (error) {
            if (isMissingCodeBuddyLog(error)) return missing;
            throw error;
          }
        }, { signal: request.signal });
        return { logs };
      }),
    },
    hydrateCandidates: request => guarded(request, async () => {
      if (!request.candidates.some(candidate => candidate.logFacts)) return { candidates: request.candidates };
      const resolved = await resolveCodeBuddySource(request.source, env).catch((error: unknown) => {
        if (isMissingCodeBuddyLog(error)) return null;
        throw error;
      });
      if (!resolved) return { candidates: request.candidates };
      const candidates = await mapWithConcurrency(request.candidates, 16, async candidate => {
        const sessionFile = candidate.logFacts?.primaryPath;
        if (!sessionFile) return candidate;
        try {
          const file = await resolveCodeBuddyFile(resolved.root, { ...resolved.source, sessionFile }, candidate.remoteSessionId, request.signal);
          return { ...candidate, ...await readCodeBuddyMetadata(file, request.signal) };
        } catch (error) {
          if (isMissingCodeBuddyLog(error)) return candidate;
          throw error;
        }
      }, { signal: request.signal });
      return { candidates };
    }),
    resolveLinkIdentity: identity,
    resolveLinkedIdentity: identity,
    pageTranscript: async request => {
      const failure = getAgentExternalSessionsInvocationFailure(request); if (failure) return failure;
      return guarded(request, async () => {
        if (request.direction !== 'older') throw new CodeBuddySourceError('invalid_request', 'CodeBuddy transcript pages use older direction.');
        const resolved = await resolveCodeBuddySource(request.source, env);
        const file = await resolveCodeBuddyFile(resolved.root, resolved.source, request.remoteSessionId, request.signal);
        const page = await pageCodeBuddyTranscript({ ...request, file });
        return { items: page.items, nextCursor: page.nextCursor, tailCursor: page.tailCursor, hasMore: page.nextCursor !== null,
          ...(page.partial ? { truncated: true } : {}),
          ...(page.sourceDiagnostics || page.partial ? { diagnostics: [
            ...(page.sourceDiagnostics ?? []),
            ...(page.partial ? [{ code: 'unsupported_native_record', severity: 'required' as const, count: 1, positions: [] }] : []),
          ] } : {}) };
      });
    },
    readAfterTranscript: async request => {
      const failure = getAgentExternalSessionsInvocationFailure(request); if (failure) return failure;
      return guarded(request, async () => {
        const resolved = await resolveCodeBuddySource(request.source, env);
        try {
          const file = await resolveCodeBuddyFile(resolved.root, resolved.source, request.remoteSessionId, request.signal);
          return await readAfterCodeBuddyTranscript({ ...request, file });
        } catch (error) {
          if (error instanceof CodeBuddySourceError && error.code === 'source_unavailable') return { outcome: 'source_unavailable' as const };
          throw error;
        }
      });
    },
  };
}
export const codeBuddyExternalSessionsContribution: AgentExternalSessionsContribution = createCodeBuddyExternalSessionsContribution();
