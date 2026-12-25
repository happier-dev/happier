import { readPromptLibraryCatalogRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { resolvePromptStackSystemAppendBlocksV1 } from '@happier-dev/protocol/prompts/library/resolvePromptStackSystemAppendBlocksV1';
import type { RestrictedStartPromptPortsV1 } from '@happier-dev/protocol/sessions/creation/restrictedStartPromptsV1';
import { readPromptLibraryCatalogProjectionInContext } from '@/sync/api/account/apiPromptLibraryCatalog';
import { withUiPromptLibraryArtifactReader } from '@/sync/ops/promptLibrary/promptLibraryArtifactStore';
import type { LazyActionAccountContext } from './actionAccountContext';

/** This person's own prompts for a start on another person's Machine, which can't read them. */
export function createUiStartPromptPorts(account: LazyActionAccountContext, signal?: AbortSignal): RestrictedStartPromptPortsV1 {
  return {
    readAccountPrompts: async () => {
      const projection = await readPromptLibraryCatalogProjectionInContext(account, signal);
      account.assertCurrent();
      const read = readPromptLibraryCatalogRecordV1({ ...projection, key: 'coding' });
      if (read.status !== 'ready' || read.record.key !== 'coding') throw new Error('prompt_library_unavailable');
      return read.record.value.entries;
    },
    renderPrompts: layers => withUiPromptLibraryArtifactReader(reader => resolvePromptStackSystemAppendBlocksV1({ ...layers, ...reader,
      scope: { serverId: account.serverId, accountId: account.accountId }, signal }), { accountContext: account, signal }),
  };
}
