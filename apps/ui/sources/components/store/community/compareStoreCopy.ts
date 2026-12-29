import { ARTIFACT_GET_ACTION_ID_V1 } from '@happier-dev/protocol/artifacts/artifactActionIdsV1';
import { ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import type { ArtifactRevisionV1 } from '@happier-dev/protocol/artifacts/artifactRevisionV1';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { computeSha256HexDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import { getAcpCatalogSnapshot } from '@/sync/store/settings/acpCatalogSnapshot';
import { readProviderCatalogConnection } from '@/sync/store/settings/providerCatalogSnapshot';
import { PromptDocArtifactHeaderV1Schema, PromptDocBodyV1Schema } from '@happier-dev/protocol/prompts/library/promptDocV2';
import { PromptBundleArtifactHeaderV1Schema } from '@happier-dev/protocol/prompts/library/promptBundleShapeV1';
import { readStoredRoleBodyV1 } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import { REGISTRY_ITEMS_READ_ACTION_ID_V1 } from '@happier-dev/protocol/registries/registryActionIdsV1';
import { REGISTRY_ACTION_OUTPUT_SCHEMAS_V1, materializeStoreItemCopyV1,
  type RegistryItemPointerV1, type StoreAdoptKindV1 } from '@happier-dev/protocol/registries';

import { getResolvedBackendCatalogEntries } from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import { getEnabledAgentIds } from '@/agents/catalog/enabled';
import { describeRoleRunsAs } from '@/components/roles/catalog/rolePresentation';
import { describeRoleEngineChoice, resolveRoleEngineTargetKey } from '@/components/roles/catalog/useRoleEnginePresentation';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { showTextComparison } from '@/components/ui/code/diff/TextComparisonModal';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { requireActionSuccess } from '@/sync/ops/actions/actionResult';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';
import { t } from '@/text';
import { HappyError } from '@/utils/errors/errors';

import { readStoreBundleText } from '../catalog/storePayloadPreview';

type Kind = Exclude<StoreAdoptKindV1, 'asset'>;

function comparisonText(kind: Kind, document: Readonly<{ header: unknown; body: string }>,
  scope: ServerAccountScopeLifetime['scope'], includePromptTitle: boolean): string {
  if (kind === 'promptBundle') {
    const { files, entries } = readStoreBundleText(document);
    const binaryFiles = entries.flatMap(({ path, contentKind, contentBase64 }) => contentKind === 'utf8' ? [] : [
      joinHappierFacts(path, computeSha256HexDigest(decodeBase64(contentBase64)).slice(0, 12)),
    ]);
    const { title } = PromptBundleArtifactHeaderV1Schema.parse(document.header);
    const fileModes = entries.flatMap(({ path, unixMode }) => unixMode == null ? [] : [
      joinHappierFacts(path, unixMode.toString(8).padStart(4, '0')),
    ]);
    return [title, ...files, binaryFiles.join('\n'), fileModes.join('\n')].filter(Boolean).join('\n\n');
  }
  if (kind === 'role') {
    const role = readStoredRoleBodyV1(document.body);
    if (role) {
      const { engine, instructions, runsAs } = role;
      let engineLabel = t('roles.settings.engineFollowsDefault');
      if (engine) {
        const catalog = getAcpCatalogSnapshot(scope)?.catalog;
        const entry = getResolvedBackendCatalogEntries({ enabledAgentIds: getEnabledAgentIds({ backendEnabledByTargetKey: undefined }),
          acpCatalogSnapshot: catalog }).find(candidate => candidate.backendTargetKey === resolveRoleEngineTargetKey(engine.agentTargetKey));
        const { model, effort } = describeRoleEngineChoice(entry?.agentId ?? null, engine, scope);
        const connectionLabel = engine.providerConnectionId
          ? readProviderCatalogConnection(scope, engine.providerConnectionId)?.displayName ?? engine.providerConnectionId : null;
        engineLabel = joinHappierFacts(
          entry?.title ?? joinHappierFacts(t('roles.settings.engineUnavailable'), engine.agentTargetKey),
          model, effort, connectionLabel,
        );
      }
      const switchLabel = (enabled: boolean) => t(enabled ? 'common.enabled' : 'common.disabled');
      return [
        role.name,
        instructions.map(instruction => instruction.kind === 'inline' ? instruction.text : JSON.stringify(instruction, null, 2)).join('\n'),
        [
          joinHappierFacts(t('roles.settings.engineTitle'), engineLabel),
          joinHappierFacts(t('roles.settings.runsAsTitle'), describeRoleRunsAs(runsAs.kind),
            runsAs.kind === 'background_run' ? runsAs.intent : null),
          joinHappierFacts(t('roles.settings.handsOffTitle'), switchLabel(role.workspaceWrites === 'deny')),
          joinHappierFacts(t('roles.settings.secondOpinionTitle'), t(role.secondOpinion === 'off'
            ? 'roles.settings.secondOpinionOff' : 'roles.settings.secondOpinionEncouraged')),
          joinHappierFacts(t('roles.settings.canDelegateToOtherRolesTitle'), switchLabel(role.canDelegateToOtherRoles === true)),
          joinHappierFacts(t('roles.settings.enabledTitle'), switchLabel(role.enabled)),
        ].join('\n'),
        ...(role.automations?.length ? [
          `${t('workflows.triggers.section.title')}\n${JSON.stringify(role.automations, null, 2)}`,
        ] : []),
      ].join('\n\n');
    }
  }
  const body: unknown = JSON.parse(document.body);
  if (kind === 'prompt') {
    const { markdown } = PromptDocBodyV1Schema.parse(body);
    return includePromptTitle ? [PromptDocArtifactHeaderV1Schema.parse(document.header).title, markdown].join('\n\n') : markdown;
  }
  return JSON.stringify(body, null, 2);
}

export async function compareStoreCopy(kind: Kind, source: RegistryItemPointerV1, artifactId: string,
  expectedRevision: ArtifactRevisionV1, recipient: ServerAccountScopeLifetime): Promise<void> {
  const execute = scopedHomeActionExecutor(recipient.scope);
  const context = { surface: 'ui', authority: 'present_user' } as const;
  const [copy, listing] = await Promise.all([
    execute(ARTIFACT_GET_ACTION_ID_V1, { artifactId }, context),
    execute(REGISTRY_ITEMS_READ_ACTION_ID_V1, { kind, ...source }, context),
  ]);
  if (!recipient.isCurrent()) return;
  requireActionSuccess(copy, ARTIFACT_GET_ACTION_ID_V1);
  requireActionSuccess(listing, REGISTRY_ITEMS_READ_ACTION_ID_V1);
  const { artifact } = ArtifactActionOutputSchemasV1[ARTIFACT_GET_ACTION_ID_V1].parse(copy.result);
  const { item } = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1[REGISTRY_ITEMS_READ_ACTION_ID_V1].parse(listing.result);
  if (!artifact || typeof artifact.body !== 'string') throw new HappyError('not_found', false, { code: 'not_found' });
  if (artifact.revision.headerVersion !== expectedRevision.headerVersion || artifact.revision.bodyVersion !== expectedRevision.bodyVersion) {
    throw new HappyError(t('artifacts.browser.conflict.body'), false, { code: 'version_mismatch' });
  }
  const proposed = materializeStoreItemCopyV1({ kind, source }, item, artifactId, recipient.scope);
  if (!proposed || !('body' in proposed) || typeof proposed.body !== 'string') {
    throw new HappyError('listing_unavailable', false, { code: 'listing_unavailable' });
  }
  const includePromptTitle = kind === 'prompt'
    && PromptDocArtifactHeaderV1Schema.parse(artifact.header).title !== PromptDocArtifactHeaderV1Schema.parse(proposed.header).title;
  const oldText = comparisonText(kind, { header: artifact.header, body: artifact.body }, recipient.scope, includePromptTitle);
  const newText = comparisonText(kind, { header: proposed.header, body: proposed.body }, recipient.scope, includePromptTitle);
  await new Promise<void>(resolve => {
    if (!showTextComparison({ oldText, newText, filePath: item.summary.title,
      subtitle: t('workflows.save.storeUpdateAvailableEdited', { version: source.version }),
      labels: { oldLabel: t('capabilities.skillDetail.instructions.yours'), newLabel: t('capabilities.skillDetail.instructions.theirs') },
    }, resolve)) resolve();
  });
}
