import * as React from 'react';
import type { DeploymentEnvironmentReadDetailV1 } from '@happier-dev/deployments';
import type { DeploymentEnvironmentContentV1 } from '@happier-dev/deployments/contracts/v1';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { t } from '@/text';
import { HappyError } from '@/utils/errors/errors';
import type { DeploymentEnvironmentEditing } from './DeploymentEnvironmentSettingsPanel';
import type { useDeploymentChangePress } from './deploymentActionOutcome';
import { storedComposeDocumentText } from './storedComposeDocumentText';

type StoredDefinition = Extract<DeploymentEnvironmentContentV1['definition'], { kind: 'stored' }>;
export type StoredDefinitionDocument = Readonly<{ document: string; changed: boolean; change: (document: string) => void;
  readDraft: (definition: StoredDefinition) => Readonly<{ document: string; base: StoredDefinition;
    /** Another save changed the text under this edit. Saving is refused until `review` says the person has seen it. */
    savedMeanwhile: boolean; review: () => void }> | null }>;

/** The page owns typing across tab changes. Typed text stays until it is saved or cancelled, also when another save arrives. */
export function useStoredDefinitionDocument(environmentId: string, definition: DeploymentEnvironmentContentV1['definition'] | undefined): StoredDefinitionDocument {
  // People edit the file as they read it: a document stored as JSON opens as YAML (the receipt shows the same text).
  const stored = definition?.kind === 'stored' ? definition.document : null;
  const base = React.useMemo(() => (stored === null ? '' : storedComposeDocumentText(stored)), [stored]);
  const [kept, setDraft] = React.useState<Readonly<{ environmentId: string; base: StoredDefinition; document: string; reviewedRevision?: number }> | null>(null);
  const draft = kept?.environmentId === environmentId && kept.document !== base ? kept : null;
  // Once the saved text is the typed text, the edit is over: a later save by somebody else must not bring it back.
  if (kept?.environmentId === environmentId && stored !== null && draft === null) setDraft(null);
  return { document: draft?.document ?? base, changed: draft !== null,
    readDraft: current => {
      const text = current.document === stored ? base : storedComposeDocumentText(current.document);
      if (draft === null || draft.document === text) return null;
      const savedMeanwhile = storedComposeDocumentText(draft.base.document) !== text;
      return { document: draft.document, savedMeanwhile,
        base: !savedMeanwhile || draft.reviewedRevision === current.contentRevision ? current : draft.base,
        review: () => setDraft(latest => latest && { ...latest, reviewedRevision: current.contentRevision }) };
    },
    change: document => {
      if (definition?.kind === 'stored') setDraft({ ...(draft ?? { environmentId, base: definition }), document });
    } };
}

const savesInFlight = new Map<string, Promise<unknown>>();

/** The one write of an edited document: the editor's Save, and Deploy, which takes the open edit along. */
export async function saveStoredDefinitionDocument(actions: DeploymentEnvironmentEditing['actions'],
  readCurrentEnvironment: () => Promise<DeploymentEnvironmentReadDetailV1>, base: StoredDefinition, document: string) {
  let current = await readCurrentEnvironment();
  // Deploy pressed while Save is still writing: that write moves the revision, so read again once it has ended.
  for (let saving; (saving = savesInFlight.get(current.environment.id));) {
    await saving.catch(() => undefined);
    current = await readCurrentEnvironment();
  }
  const { environment, content } = current;
  const definition = content?.definition;
  if (definition?.kind === 'stored' && storedComposeDocumentText(definition.document) === document) {
    return { ok: true as const, environmentId: environment.id, revision: environment.revision };
  }
  // Release activity can move the Environment revision while the editor still has the same Compose base.
  if (definition?.kind !== 'stored' || definition.contentRevision !== base.contentRevision) {
    throw new HappyError('deployment_conflict', false, { code: 'deployment_conflict' });
  }
  const saving = actions.updateEnvironment(environment, {
    definition: { from: 'compose', document, profiles: definition.profiles, services: definition.services,
      ...(definition.primaryService ? { primaryService: definition.primaryService } : {}),
      ...(definition.publicFiles ? { publicFiles: definition.publicFiles } : {}) },
  });
  savesInFlight.set(environment.id, saving);
  try { return await saving; } finally { savesInFlight.delete(environment.id); }
}

/** Overview reads the current definition; Settings remains the one editor and Move owner. */
/**
 * The Overview's one Definition section (PAGE-ACCEPT-176 R13-D4, lab rdEnv-envOv): one Compose file row, a Compare row
 * when the deployed revision differs (it opens the serving receipt, where the deployed document and the diff live), and
 * what a repository would add as a row of its own, with Move… as its action.
 */
export function StoredDefinitionOverview(props: Readonly<{
  revision: number;
  /** The serving receipt's revision, once known; a different one offers Compare. */
  deployedRevision: number | null;
  editable: boolean;
  onOpen: () => void;
  onCompare: () => void;
  onMove: (() => void) | null;
}>) {
  const deployedDiffers = props.deployedRevision !== null && props.deployedRevision !== props.revision;
  return (
    <ItemGroup testID="project-deployments.environment.definition"
      title={t('projects.deployments.overviewStatus.definitionTitle')}
      description={t('projects.deployments.overviewStatus.definitionStoredDescription', { revision: props.revision })}
      action={<SectionActionButton testID="project-deployments.environment.definition.edit"
        title={t(props.editable ? 'common.edit' : 'common.open')} onPress={props.onOpen} />}>
      <Item title={t('projects.deployments.composeFile')} onPress={props.onOpen} />
      {deployedDiffers ? <Item testID="project-deployments.environment.definition.compare"
        title={t('projects.scripts.definition.compare')}
        subtitle={t('projects.deployments.review.versionStored', { revision: props.deployedRevision! })}
        onPress={props.onCompare} /> : null}
      <Item testID="project-deployments.environment.definition.repositoryRequired"
        title={t('projects.deployments.overviewStatus.definitionRepositoryRequiredTitle')}
        subtitle={t('projects.deployments.overviewStatus.definitionRepositoryRequiredBody')} subtitleLines={0}
        showChevron={false} accessoryLayout="adaptive"
        rightElement={props.onMove ? <SectionActionButton testID="project-deployments.environment.definition.move"
          title={t('projects.deployments.overviewStatus.definitionMoveOpen')} onPress={props.onMove} /> : undefined} />
    </ItemGroup>
  );
}

/** Only Save crosses the incumbent update Action; selectors and sidecar files retain their owner. */
export function StoredDefinitionEditor(props: Readonly<{
  definition: StoredDefinition;
  document: StoredDefinitionDocument;
  save: (() => ReturnType<typeof saveStoredDefinitionDocument>) | null;
  change: ReturnType<typeof useDeploymentChangePress>;
}>) {
  const { definition, save, change } = props;
  const { document, changed } = props.document;
  const readable = React.useMemo(() => storedComposeDocumentText(definition.document), [definition.document]);
  const savedMeanwhile = props.document.readDraft(definition)?.savedMeanwhile === true;
  return <ItemGroup testID="project-deployments.definition"
    // Section names the concept; the row names the file, so "Compose file" is said once (lab stored/overview).
    title={t('projects.deployments.overviewStatus.definitionTitle')}
    description={t('projects.deployments.overviewStatus.definitionStoredDescription', { revision: definition.contentRevision })}
    action={save ? <SectionActionButton testID="project-deployments.definition.save" title={t('common.save')}
      loading={change.running} disabled={change.running || !changed || document.trim().length === 0}
      onPress={() => change.press(save)} /> : undefined}>
    <Item title={t('projects.deployments.composeFile')} accessoryLayout="stacked" showChevron={false}
      rightElement={<FieldTextInput testID="project-deployments.definition.document"
        accessibilityLabel={t('projects.deployments.composeFile')} value={document} onChangeText={props.document.change}
        editable={save !== null && !change.running} multiline growWithText monospace
        autoCapitalize="none" autoComplete="off" />} />
    {savedMeanwhile ? <Item testID="project-deployments.definition.savedMeanwhile"
      title={t('projects.deployments.overviewStatus.definitionSavedMeanwhileTitle')}
      subtitle={t('projects.deployments.overviewStatus.definitionSavedMeanwhileBody')} subtitleLines={0}
      accessoryLayout="stacked" showChevron={false}
      rightElement={<FieldTextInput testID="project-deployments.definition.savedMeanwhile.document"
        accessibilityLabel={t('projects.deployments.overviewStatus.definitionSavedMeanwhileTitle')} value={readable} onChangeText={() => {}}
        editable={false} multiline growWithText monospace />} /> : null}
    {save && changed ? <Item title={t('common.cancel')} testID="project-deployments.definition.cancel"
      disabled={change.running} onPress={() => props.document.change(readable)} /> : null}
  </ItemGroup>;
}
