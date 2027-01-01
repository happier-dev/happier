import { WorkflowActionOutputSchemasV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { STORE_ADOPT_ACTION_ID_V1, WORKFLOW_STORE_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ArtifactRevisionV1Schema, type ArtifactRevisionV1 } from '@happier-dev/protocol/artifacts/artifactRevisionV1';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { readPortableCrewV1 } from '@happier-dev/protocol/artifacts/portableCrewV1';
import { CrewStoreCopyV1Schema } from '@happier-dev/protocol/sessions/crews/crewArtifactV1';
import { REGISTRY_ITEMS_READ_ACTION_ID_V1 } from '@happier-dev/protocol/registries/registryActionIdsV1';
import { REGISTRY_ACTION_OUTPUT_SCHEMAS_V1, StoreAdoptResultV1Schema, materializeStoreItemCopyV1,
  type RegistryItemPointerV1, type StoreAdoptKindV1 } from '@happier-dev/protocol/registries';

import { preparePortableCrewDraft } from '@/components/settings/crews/preparePortableCrewDraft';
import { launchPluginSurfaceAction } from '@/components/plugins/surfaces/launchPluginSurfaceAction';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { recordCommunityIndexUse, type StorePublishDestination } from '@/sync/api/communityIndex/apiCommunityIndexPublisher';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';
import { requireActionSuccess } from '@/sync/ops/actions/actionResult';
import { HappyError } from '@/utils/errors/errors';
import { Modal } from '@/modal';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

export async function adoptStoreWorkflow(source: RegistryItemPointerV1, recipient: ServerAccountScopeLifetime): Promise<string> {
  const id = WORKFLOW_STORE_ACTION_IDS_V1.adopt;
  const result = await scopedHomeActionExecutor(recipient.scope)(id, { source }, { surface: 'ui', authority: 'present_user' });
  requireActionSuccess(result, id);
  return WorkflowActionOutputSchemasV1[id].parse(result.result).definitionId;
}

export async function adoptStoreDesign(
  kind: 'designTemplate' | 'designSystem',
  source: RegistryItemPointerV1,
  recipient: ServerAccountScopeLifetime,
): Promise<string> {
  const { DESIGN_PLUGIN_ID, DESIGN_ACTION_IDS } = await import('@happier-dev/plugins-design/action-ids');
  const { outcome } = await launchPluginSurfaceAction({
    action: { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.storeAdopt },
    input: { kind, source },
    actionAccountLifetime: recipient,
    hostAction: { execute: scopedHomeActionExecutor(recipient.scope), context: { surface: 'ui', authority: 'present_user' } },
    clientAction: {},
    isCurrent: () => recipient.isCurrent(),
  });
  if (!outcome.ok) throw new HappyError(outcome.message ?? outcome.reason, outcome.retryable ?? false,
    { code: outcome.code, details: outcome.details, failureCause: outcome.failureCause });
  const result = outcome.result;
  if (result === null || typeof result !== 'object' || !('artifactId' in result) || typeof result.artifactId !== 'string') {
    throw new HappyError('The Design copy was not confirmed.', false, { code: 'invalid_action_result' });
  }
  return result.artifactId;
}

export function adoptStoreWave2Artifact(
  kind: Exclude<StoreAdoptKindV1, 'asset'>,
  source: RegistryItemPointerV1,
  recipient: ServerAccountScopeLifetime,
): Promise<string> {
  return adoptStoreItem(kind, source, recipient);
}

export function adoptStoreAssetPack(source: RegistryItemPointerV1, recipient: ServerAccountScopeLifetime): Promise<string> {
  return adoptStoreItem('asset', source, recipient);
}

/** Bring the copy the person already has to this version. Their own changes are lost only when they choose that. */
export async function updateStoreCopy(
  kind: Exclude<StoreAdoptKindV1, 'asset'>,
  source: RegistryItemPointerV1,
  artifactId: string,
  recipient: ServerAccountScopeLifetime,
  listingTitle: string,
): Promise<string | null> {
  let expectedRevision: ArtifactRevisionV1;
  try {
    return await adoptStoreItem(kind, source, recipient, { replaceArtifactId: artifactId });
  } catch (error) {
    if (!(error instanceof HappyError) || error.code !== 'store_copy_changed') throw error;
    const revision = ArtifactRevisionV1Schema.safeParse(readRecord(error.details).revision);
    if (!revision.success) throw error;
    expectedRevision = revision.data;
  }
  let replace: Parameters<typeof adoptStoreItem>[3] | null = null;
  let compare: boolean;
  do {
    compare = false;
    await Modal.alertAsync(t('workflows.save.storeUpdateAvailableEdited', { version: source.version }), t('workflows.save.storeUpdateReplaceEdits'), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('workflows.save.compare'), onPress: () => { compare = true; } },
      { text: t('capabilities.store.community.listing.addSeparateCopy'), onPress: () => {
        replace = { copyTitle: t('roles.settings.duplicateName', { name: listingTitle }) };
      } },
      { text: t('common.update'), style: 'destructive', onPress: () => {
        replace = { replaceArtifactId: artifactId, discardChanges: true, expectedRevision };
      } },
    ]);
    if (compare && recipient.isCurrent()) {
      const { compareStoreCopy } = await import('./compareStoreCopy');
      await compareStoreCopy(kind, source, artifactId, expectedRevision, recipient);
    }
  } while (compare && recipient.isCurrent());
  return replace && recipient.isCurrent() ? adoptStoreItem(kind, source, recipient, replace) : null;
}

async function adoptStoreItem(
  kind: StoreAdoptKindV1,
  source: RegistryItemPointerV1,
  recipient: ServerAccountScopeLifetime,
  replace: Readonly<{ replaceArtifactId?: string; discardChanges?: true; expectedRevision?: ArtifactRevisionV1; copyTitle?: string }> = {},
): Promise<string> {
  const response = await scopedHomeActionExecutor(recipient.scope)(STORE_ADOPT_ACTION_ID_V1, { kind, source, ...replace },
    { surface: 'ui', authority: 'present_user' });
  const result = !response.ok && response.errorCode === 'version_mismatch'
    ? { ...response, error: t('artifacts.browser.conflict.body') }
    : response;
  requireActionSuccess(result, STORE_ADOPT_ACTION_ID_V1);
  return StoreAdoptResultV1Schema.parse(result.result).artifactId;
}

/** A Crew opens as a draft: this reads the pinned listing and prepares the person's copy without saving it. */
export async function prepareStoreCrewDraft(
  source: RegistryItemPointerV1, recipient: ServerAccountScopeLifetime, destination?: StorePublishDestination,
  onRecorded?: () => void,
) {
  const id = REGISTRY_ITEMS_READ_ACTION_ID_V1;
  const result = await scopedHomeActionExecutor(recipient.scope)(id, { kind: 'crew', ...source },
    { surface: 'ui', authority: 'present_user' });
  requireActionSuccess(result, id);
  const { item } = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1[id].parse(result.result);
  const account = await captureLazyActionAccountContext(recipient.scope.serverId, undefined, undefined, recipient.scope);
  const artifactId = await account.allocateLibraryArtifactId().finally(() => account.dispose());
  const prepared = materializeStoreItemCopyV1({ kind: 'crew', source }, item, artifactId, recipient.scope);
  if (!prepared) throw new HappyError('The pinned Store item is unavailable.', false, { code: 'listing_unavailable' });
  const copy = readPortableCrewV1('body' in prepared ? JSON.parse(prepared.body) : null);
  if (!copy) throw new Error('invalid_payload');
  const draft = await preparePortableCrewDraft(copy, recipient.scope, { artifactId, storeCopy: {
    ...CrewStoreCopyV1Schema.parse(prepared.header.storeCopy), title: item.summary.title,
    ...(item.summary.publisher ? { publisherName: item.summary.publisher.name } : {}),
  } });
  if (!destination) return draft;
  const save: typeof draft.save = async crew => {
    const result = await draft.save(crew);
    if (result.ok) recordStoreUse(destination, source, onRecorded);
    return result;
  };
  return { ...draft, save };
}

export function recordStoreUse(
  destination: StorePublishDestination | undefined, source: RegistryItemPointerV1, onRecorded?: () => void,
): void {
  if (destination) {
    fireAndForget(recordCommunityIndexUse(destination, source.itemId).then(result => {
      if (result.ok) onRecorded?.();
    }), { tag: 'store.use' });
  }
}
