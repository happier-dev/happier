import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { PromptDocArtifactHeaderV1Schema, PromptDocBodyV1Schema, PromptDocRevisionV1Schema, type PromptDocRevisionV1, type PromptDocCreateActionInputV1 } from '@happier-dev/protocol/prompts/library/promptDocV2';
import { ArtifactOrganizationMutationFailureV1, ArtifactOrganizationMutationFailureDetailsV1Schema, readArtifactOrganizationV1 } from '@happier-dev/protocol/prompts/library/promptFolderActionsV1';

import type { ArtifactOrganizationHeaderV1 } from '@happier-dev/protocol/artifacts/artifactOrganizationV1';
import type { ArtifactOwnerV1 } from '@happier-dev/protocol/artifacts/artifactOwnerV1';
import { withUiPromptLibraryArtifactStore } from './promptLibraryArtifactStore';
import type { MountedAuthoringActionExecute } from '@/sync/ops/actions/sessionAuthoringActions';
import { createActionExecuteFailureError, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ArtifactFolderCreateActionInputV1 } from '@happier-dev/protocol/prompts/library/promptFolderActionSchemasV1';

function readPromptDocActionOutput(result: ActionExecuteResult): unknown {
  if (!result.ok) {
    if (result.errorCode === 'artifact_organization_failed') {
      const details = ArtifactOrganizationMutationFailureDetailsV1Schema.safeParse(result.details);
      if (details.success) throw new ArtifactOrganizationMutationFailureV1(details.data);
    }
    throw createActionExecuteFailureError(result);
  }
  return result.result;
}

export async function createPromptDoc(
  params: PromptDocCreateActionInputV1 & Readonly<{
    serverId?: string | null;
    expectedAccountId?: string;
    signal?: AbortSignal;
    executeAction?: MountedAuthoringActionExecute;
  }>,
): Promise<string> {
  const { serverId, expectedAccountId, signal, executeAction, ...request } = params;
  const result = executeAction ? await executeAction('prompt_doc.create', request, { signal })
    : await (await import('@/sync/ops/actions/defaultActionExecutor')).createDefaultActionExecutor().execute('prompt_doc.create', request,
    { surface: 'ui', serverId: serverId ?? undefined, expectedAccountId, signal });
  const output = readPromptDocActionOutput(result);
  if (!output || typeof output !== 'object' || !('ok' in output) || output.ok !== true
    || !('artifactId' in output) || typeof output.artifactId !== 'string') {
    throw Object.assign(new Error('action_not_completed'), { code: 'action_not_completed', result });
  }
  return output.artifactId;
}

export async function updatePromptDoc(
  params: Readonly<{
    artifactId: string;
    title: string;
    markdown: string;
    folderId?: string | null;
    tags?: readonly string[];
    createFolder?: ArtifactFolderCreateActionInputV1;
    expectedRevision?: PromptDocRevisionV1;
    serverId?: string | null;
    expectedAccountId?: string;
    signal?: AbortSignal;
    executeAction?: MountedAuthoringActionExecute;
  }>,
): Promise<PromptDocRevisionV1> {
  const artifactId = String(params.artifactId ?? '').trim();
  if (!artifactId) throw new Error('invalid_artifact_id');
  const { serverId, expectedAccountId, signal, executeAction, ...request } = params;
  const result = executeAction ? await executeAction('prompt_doc.update', { ...request, artifactId }, { signal })
    : await (await import('@/sync/ops/actions/defaultActionExecutor')).createDefaultActionExecutor().execute(
      'prompt_doc.update', { ...request, artifactId }, { surface: 'ui', serverId: serverId ?? undefined, expectedAccountId, signal },
    );
  const output = readPromptDocActionOutput(result);
  const revision = output && typeof output === 'object' && 'revision' in output
    ? answerReader(PromptDocRevisionV1Schema).safeParse(output.revision) : null;
  if (!revision?.success) throw new Error('prompt_doc_update_receipt_unavailable');
  return revision.data;
}

export async function duplicatePromptDoc(artifactId: string, options?: Readonly<{
  owner?: ArtifactOwnerV1; serverId?: string | null; expectedAccountId?: string; signal?: AbortSignal; executeAction?: MountedAuthoringActionExecute;
}>): Promise<string> {
  const { executeBeforeDefaultActionCapture } = await import('@/sync/ops/actions/defaultActionExecutor');
  return executeBeforeDefaultActionCapture('prompt_doc.create', {}, {
    surface: 'ui', serverId: options?.serverId ?? undefined, expectedAccountId: options?.expectedAccountId,
    signal: options?.signal,
  }, result => {
    readPromptDocActionOutput(result);
    throw new Error('prompt_doc_duplicate_receipt_unavailable');
  }, () => withUiPromptLibraryArtifactStore(async (store, account) => {
    const existing = await store.read(artifactId, { signal: options?.signal });
    if (existing?.header?.kind !== 'prompt_doc.v2')
      throw new Error('prompt_doc_invalid_kind');
    if (typeof existing.body !== 'string')
      throw new Error('prompt_doc_missing_body');
    const bodyRaw = existing.body;
    const parsed = PromptDocBodyV1Schema.safeParse(JSON.parse(bodyRaw));
    if (!parsed.success) throw new Error('prompt_doc_invalid_body');

    const header = PromptDocArtifactHeaderV1Schema.parse(existing.header);
    let organization: ArtifactOrganizationHeaderV1 = {};
    if (options?.owner?.kind !== 'team') {
      if (!store.organization) throw new Error('artifact_organization_unavailable');
      const read = await readArtifactOrganizationV1({ port: store.organization, artifactId, signal: options?.signal });
      if (read.status !== 'ready') throw Object.assign(new Error(read.reason), { code: read.reason });
      organization = { folderId: read.header.folderId ?? null, tags: read.header.tags ?? [] };
    }

    return await createPromptDoc({
      title: `${header.title || 'Prompt'} Copy`,
      markdown: parsed.data.markdown,
      ...organization,
      ...(options?.owner ? { owner: options.owner } : {}),
      serverId: account.serverId,
      expectedAccountId: account.accountId,
      signal: options?.signal,
      executeAction: options?.executeAction ?? (async (actionId, request, execution) => {
        const { executeDefaultActionInCapturedAccount } = await import('@/sync/ops/actions/defaultActionExecutor');
        return executeDefaultActionInCapturedAccount(account, actionId, request, {
          surface: 'ui', serverId: account.serverId, expectedAccountId: account.accountId, signal: execution?.signal,
        });
      }),
    });
  }, options));
}
