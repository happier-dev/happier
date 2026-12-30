import { readPromptLibraryCatalogRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { DESIGN_SYSTEM_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { PromptStackPreparationError, resolvePromptStackSystemAppendBlocksV1 } from '@happier-dev/protocol/prompts/library/resolvePromptStackSystemAppendBlocksV1';
import { prepareSessionBirthMemoryV1 } from '@happier-dev/protocol/sessions/context/sessionContextV1';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import type { RestrictedStartPromptPortsV1 } from '@happier-dev/protocol/sessions/creation/restrictedStartPromptsV1';
import { readPromptLibraryCatalogProjectionInContext } from '@/sync/api/account/apiPromptLibraryCatalog';
import { withUiPromptLibraryArtifactReader } from '@/sync/ops/promptLibrary/promptLibraryArtifactStore';
import type { LazyActionAccountContext } from './actionAccountContext';
import { readUiSessionProjectContext } from './readUiMemoryInheritedContext';

/** The Project's design system in the version its Team chose. */
async function readProjectDesignPrompt(account: LazyActionAccountContext, project: Awaited<ReturnType<typeof readUiSessionProjectContext>>,
  signal?: AbortSignal): Promise<string | null> {
  if (!project.designSystem || !project.sourceId) return null;
  const { ref: { artifactId }, revision: { bodyVersion } } = project.designSystem;
  const artifact = await account.readArtifact(artifactId, { projectSourceId: project.sourceId, revision: { bodyVersion }, signal });
  if (!artifact?.isDecrypted || artifact.rawHeader?.kind !== DESIGN_SYSTEM_ARTIFACT_KIND_V1) return null;
  const { body } = artifact;
  const bytes = body && typeof body !== 'string' ? await account.readArtifactBinary(artifactId, body, signal, artifact) : undefined;
  const { projectDesignPromptText } = await import('@happier-dev/plugins-design/project-prompt');
  return projectDesignPromptText(body, bytes, project.designBreakpoints);
}

/** Only the lead's owner can bring its Memory Docs to the new Session. */
export async function readUiCrewLeadMemory(account: LazyActionAccountContext, metadata: Readonly<Record<string, unknown>> | null,
  signal?: AbortSignal) {
  const memory = await prepareSessionBirthMemoryV1({ metadata, signal, readHeaders: refs => {
    const scopedRefs = refs.map(ref => ({ ...ref, serverId: ref.serverId ?? account.serverId }));
    for (const ref of scopedRefs) {
      if (!areServerProfileIdentifiersEquivalent(account.serverId, ref.serverId)) {
        throw new PromptStackPreparationError('unavailable', ref);
      }
    }
    return withUiPromptLibraryArtifactReader(async reader => {
      const headers = await reader.readArtifactHeaders(scopedRefs);
      return scopedRefs.map((ref, index) => {
        const result = headers[index];
        if (result?.status === 'rejected') throw result.reason;
        return { ref, artifact: result?.value ?? null };
      });
    }, { accountContext: account, signal });
  } });
  account.assertCurrent();
  return memory;
}

/** This person's own prompts, and those of their Project, for a start on another person's Machine, which can't read them. */
export function createUiStartPromptPorts(account: LazyActionAccountContext, signal?: AbortSignal, surface: 'coding' | 'voice' = 'coding'): RestrictedStartPromptPortsV1 {
  return {
    readAccountPrompts: async () => {
      const projection = await readPromptLibraryCatalogProjectionInContext(account, signal);
      account.assertCurrent();
      const read = readPromptLibraryCatalogRecordV1({ ...projection, key: surface });
      if (read.status !== 'ready' || read.record.key !== surface) throw new Error('prompt_library_unavailable');
      return read.record.value.entries;
    },
    readProjectPrompts: async ({ machineId, path }) => {
      const project = await readUiSessionProjectContext(account, { metadata: { machineId, path } }, signal ? { signal } : {});
      const designPrompt = await readProjectDesignPrompt(account, project, signal).catch(() => null);
      signal?.throwIfAborted();
      if (project.designSystem && designPrompt === null) throw new PromptStackPreparationError('unavailable');
      return { entries: project.entries, designPrompt };
    },
    renderPrompts: layers => withUiPromptLibraryArtifactReader(reader => resolvePromptStackSystemAppendBlocksV1({ ...layers, ...reader,
      scope: { serverId: account.serverId, accountId: account.accountId }, signal }), { accountContext: account, signal }),
  };
}
