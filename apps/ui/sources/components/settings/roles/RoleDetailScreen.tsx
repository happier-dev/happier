import * as React from 'react';
import { useCollectionDraftTitle } from '@/components/ui/lists/collection/CollectionDraftTitle';
import { useNavigation, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { readRoleInlineInstructionsV1, replaceRoleInlineInstructionsV1, roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { RoleArtifactV1Schema, resolveRoleRunsAsKindV1 } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import { ActionApprovalRequestCreatedResultSchema, isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { RoleInstructionsOverrideV1 } from '@happier-dev/protocol/prompts/roles/rolesV1';
import type {
  RoleArtifactV1,
  RoleEngineV1,
  RoleRunsAsV1,
} from '@happier-dev/protocol/prompts/roles/roleArtifactV1';

import {
  useRoleCatalogEntry,
  useRoleCatalogPromptPreview,
} from '@/components/roles/catalog/useRoleCatalog';
import { useRoleEnginePresentation } from '@/components/roles/catalog/useRoleEnginePresentation';
import { useCrewCollection, useScopedCrewActions } from '@/components/settings/crews/useCrewCollection';
import { describeCrewUsage } from '@/components/settings/crews/crewRowPresentation';
import { useRoleSessionCount } from '@/components/roles/catalog/useRoleSessionCount';
import { useRoleMark } from '@/components/roles/catalog/useRoleMark';
import { describeRoleRunsAs, describeRoleSource } from '@/components/roles/catalog/rolePresentation';
import { resolvedRoleToArtifact, roleDisplayName } from '@/sync/domains/roles/roleCatalog';
import { HAPPIER_PAGE_METRICS, HappierFieldTextBox, HappierPressable, joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { MarkdownView } from '@/components/markdown/MarkdownView';
import { resolveFieldBoxColors } from '@/components/ui/forms/fieldBox';
import { showDocumentShareSheet } from '@/components/sharing/documents/showDocumentShareSheet';
import { resolvePressTriggerAnchor } from '@/components/ui/popover/resolvePointerMenuAnchor';
import { CodeBlockView } from '@/components/ui/code/blocks/CodeBlockView';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { CommitOnBlurField } from '@/components/ui/forms/CommitOnBlurField';
import { useCommitOnBlurDraft, type RegisterCommitOnBlurDraft } from '@/components/ui/forms/useCommitOnBlurDraft';
import { useCommitOnBlurDrafts } from '@/components/ui/forms/useCommitOnBlurDrafts';
import { useMemoryOffline } from '@/components/memory/useMemoryOffline';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { Switch } from '@/components/ui/forms/Switch';
import {
  PageHeader,
  type PageHeaderMetaFact,
} from '@/components/ui/layout/PageHeader';
import { PageHeaderMarkSlot } from '@/components/ui/layout/PageHeaderMarkSlot';
import {
  PageHeaderMenu,
  type PageHeaderMenuAction,
  type PageHeaderMenuIntent,
} from '@/components/ui/layout/PageHeaderEntityParts';
import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { Item } from '@/components/ui/lists/Item';
import { ReusableAutomationsSection } from '@/components/workflows/triggers/ReusableAutomationsSection';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Modal } from '@/modal';
import { canCopyRole, readCreatedRoleId, reportRoleSaveResult, showRoleCopyTo } from './copyRole';
import { ArtifactCreateOwnerField } from '@/components/artifacts/owner/ArtifactCreateOwnerField';
import type { ArtifactTeamOwner } from '@/components/artifacts/owner/useArtifactOwnerChoices';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import type { RoleCatalogEntry } from '@/sync/domains/roles/roleCatalog';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { serverAccountScopeKeySuffix, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { presentArtifactGone } from '@/components/artifacts/presentLockedArtifact';
import { useLockedReference } from '@/hooks/projects/useProjectCrewReferences';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import type { TeamAddress } from '@/sync/domains/teams/teamAddress';
import { teamSharedKindPath } from '@/components/settings/teams/teamsRoutes';
import { roleActions } from '@/sync/ops/roles/roleActions';
import { isRoleRemovable } from './roleRemoval';
import { t } from '@/text';
import { collectRoleTeamReferencesV1 } from '@happier-dev/protocol/artifacts/teamArtifactReferenceV1';
import { prepareTeamArtifactDraft } from '@/components/artifacts/owner/prepareTeamArtifactDraft';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { useUnsavedDraftNavigationGuard } from '@/utils/navigation/useUnsavedDraftNavigationGuard';
import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { RoleEngineField } from '@/components/roles/engine/RoleEngineField';
import { readRoleInstructionsMarkdown } from './roleInstructionsMarkdown';
import {
  ROLES_COLLECTION_ROOT,
  recordRoleCollectionVisit,
  roleRoute,
} from './roleCollectionRoutes';

export type RoleDetailTarget =
  | Readonly<{ kind: 'role'; roleId: string }>
  | Readonly<{ kind: 'draft'; fromTeam?: TeamAddress | null }>;

/** A user role's fields a page edits, or the override fields of a built-in, plugin or shared role. */
type RolePatch = Partial<
  Pick<
    RoleArtifactV1,
    | 'name'
    | 'instructions'
    | 'automations'
    | 'engine'
    | 'runsAs'
    | 'workspaceWrites'
    | 'secondOpinion'
    | 'canDelegateToOtherRoles'
    | 'enabled'
  >
>;


function leave(
  router: ReturnType<typeof useRouter>,
  href: string,
  tag: string,
) {
  const result = runGuardedNavigation(() => router.replace(href as never));
  if (result !== true) fireAndForget(result, { tag });
}

/**
 * "Send a copy instead": the role as its portable `role.v1` document — the same body its Artifact
 * holds — handed to the platform's file save or share sheet. No grant is made.
 */
async function sendRoleCopy(role: RoleArtifactV1, scope: ServerAccountScope): Promise<void> {
  try {
    const result = await executePortableExport('artifact.export', { portable: { kind: 'role', document: role } },
      { surface: 'ui', authority: 'present_user', serverId: scope.serverId, expectedAccountId: scope.accountId });
    if (!result.ok && isActionApprovalDeclinedErrorCode(result.errorCode)) return;
    if (result.ok && ActionApprovalRequestCreatedResultSchema.safeParse(result.result).success) return;
    if (!result.ok) throw new Error(result.error);
  } catch {
    Modal.alert(t('roles.settings.sendCopyFailed'));
  }
}

const executePortableExport = createFrontDoorActionExecute();

/**
 * One role in Settings › Roles: its identity, instructions and runtime settings.
 * Built-in, plugin and view-only shared roles save the reader's changes in the prompt-library
 * role-overrides row (Reset removes the override); editable user/shared roles save to their Artifact
 * under its revision.
 */
export const RoleDetailScreen = React.memo(function RoleDetailScreen(
  props: Readonly<{ target: RoleDetailTarget }>,
) {
  const roleId = props.target.kind === 'role' ? props.target.roleId : null;
  const catalog = useRoleCatalogEntry(roleId);
  const scope = useActiveServerAccountScope();
  const locked = useLockedReference(scope, catalog.status === 'ready' && !catalog.entry ? roleId : null);
  if (props.target.kind === 'draft') return <ScopedRoleDraft fromTeam={props.target.fromTeam} />;
  const entry = catalog.entry;
  if (locked) {
    return (
      <ItemList>
        <PageHeader title={t('artifacts.teamReferences.kinds.role')} alwaysShowTitle />
        <SurfaceStateCard
          testID="settings.roles.detail.locked"
          kind="warning"
          size="page"
          title={locked.title}
          reason={locked.body}
          action={{ label: t('common.retry'), onPress: catalog.refresh }}
        />
      </ItemList>
    );
  }
  if (!entry) {
    // A role is only called missing once the Home has said it isn't waiting for its key.
    const status = locked === undefined ? 'loading' : catalog.status;
    return (
      <ItemList>
        <PageHeader title={status === 'ready' ? t('artifacts.teamReferences.kinds.role') : t('roles.rail.label')} alwaysShowTitle />
        <SurfaceStateCard
          testID="settings.roles.detail.unavailable"
          kind={
            status === 'failed'
              ? 'error'
              : status === 'loading'
                ? 'loading'
                : 'empty'
          }
          {...(status === 'ready' ? { iconName: 'flag' as const } : {})}
          title={
            status === 'failed'
              ? t('roles.settings.loadFailed')
              : status === 'loading'
                ? t('common.loading')
                : presentArtifactGone().title
          }
          reason={
            status === 'ready'
              ? presentArtifactGone().body
              : undefined
          }
          action={
            status === 'failed'
              ? { label: t('common.retry'), onPress: catalog.refresh }
              : undefined
          }
        />
      </ItemList>
    );
  }
  return <RoleDetail key={JSON.stringify([scope && serverAccountScopeKeySuffix(scope), entry.roleId])} entry={entry} scope={scope} />;
});

const RoleDetail = React.memo(function RoleDetail(
  props: Readonly<{ entry: RoleCatalogEntry; scope: ServerAccountScope | null }>,
) {
  const { entry } = props;
  const { originalRole, role } = entry;
  const router = useRouter();
  const presentEngine = useRoleEnginePresentation();
  const engine = presentEngine(role.engine);
  const roleMark = useRoleMark();
  const sessionCount = useRoleSessionCount(entry.roleId);
  // Your own roles and roles shared with you to edit save to their Artifact; everything else is an override.
  const ownRole =
    (entry.source === 'user' || entry.source === 'shared') &&
    !entry.viewOnly &&
    entry.revision !== undefined;
  const roleForEdits = ownRole ? originalRole : role;
  const instructionsText = readRoleInlineInstructionsV1(roleForEdits.instructions);
  // The crews that start somebody with it: deleting the role leaves them without one.
  const crewActions = useScopedCrewActions(undefined, ownRole);
  const crews = useCrewCollection(crewActions.api, ownRole && crewActions.ready);
  const crewUsage = describeCrewUsage(crews.items, mark => mark.roleId === entry.roleId);

  React.useEffect(() => {
    recordRoleCollectionVisit(entry.roleId);
  }, [entry.roleId]);

  const commit = React.useCallback(
    async (patch: RolePatch) => {
      if (ownRole && entry.revision) {
        return reportRoleSaveResult(
          await roleActions.update(
            entry.roleId,
            { ...originalRole, ...patch },
            entry.revision,
          ),
        );
      }
      const { instructions, name: _name, enabled: _enabled, ...fields } = patch;
      const next: RoleInstructionsOverrideV1 = {
        ...(entry.override ?? { roleId: entry.roleId }),
        ...fields,
        ...(instructions !== undefined
          ? { instructionsOverride: instructions }
          : {}),
        roleId: entry.roleId,
      };
      return reportRoleSaveResult(await roleActions.setOverride(next), false);
    },
    [entry.override, entry.revision, entry.roleId, originalRole, ownRole],
  );

  const { offline, since, notice } = useMemoryOffline(props.scope?.serverId ?? '');
  const drafts = useCommitOnBlurDrafts(!offline);
  const title = useCommitOnBlurDraft({
    value: role.name, offline, registerDraft: ownRole ? drafts.registerDraft : undefined,
    normalize: text => text.trim() || role.name,
    onCommit: (name, startedFrom) => startedFrom === role.name ? commit({ name })
      : reportRoleSaveResult({ ok: false, error: 'version_mismatch', errorCode: 'version_mismatch' }),
  });
  const isDirtyRef = React.useRef(false);
  const prepareGuard = useEventCallback(async () => { isDirtyRef.current = !(await drafts.save(true)); });
  const { allowSavedNavigation } = useUnsavedDraftNavigationGuard({
    navigation: useNavigation(), isDirty: isDirtyRef.current, isDirtyRef, prepareGuard,
    readDirtyOnUnload: drafts.readDirty, tag: 'RoleDetail.beforeRemove',
  });

  // A user/shared role's id is its Artifact id; the sheet owns grant permissions. Share is the
  // header's visible action (lab `settings-R`); the rare operations stay in ⋯.
  const share = React.useMemo(
    () => (entry.source === 'user' || entry.source === 'shared') && entry.roleId
      ? (event?: unknown) => {
          const scope = getActiveServerAccountScope();
          if (!scope) return;
          showDocumentShareSheet({
            anchor: resolvePressTriggerAnchor(event),
            kind: 'role.v1',
            artifactId: entry.roleId,
            name: role.name,
            subtitle: joinHappierFacts(
              engine.pending ? null : engine.label ?? t('roles.rail.defaultEngine'),
              describeRoleRunsAs(role.runsAs.kind),
            ),
            linkPath: roleRoute(entry.roleId),
            onSendCopy: () => {
              void sendRoleCopy(originalRole, scope);
            },
          });
        }
      : null,
    [engine.label, entry.roleId, entry.source, originalRole, role],
  );
  const resetToDefault = React.useCallback(async () => {
    await reportRoleSaveResult(await roleActions.resetOverride(entry.roleId), false);
  }, [entry.roleId]);

  const menuActions = React.useMemo(
    (): readonly PageHeaderMenuAction[] => [
      // Any role can start one of the reader's own: the copy is theirs to change and share.
      {
        id: 'duplicate',
        title: t('roles.settings.duplicate'),
        testID: 'settings.roles.detail.duplicate',
        onSelect: async () => {
          const result = await roleActions.create({
            ...resolvedRoleToArtifact(role),
            name: t('roles.settings.duplicateName', { name: roleDisplayName(role) }),
          });
          if (!(await reportRoleSaveResult(result)) || !result.ok) return;
          const createdRoleId = readCreatedRoleId(result.result);
          if (createdRoleId) leave(router, roleRoute(createdRoleId), 'RoleDetail.duplicated');
        },
      },
      ...(canCopyRole(entry) ? [{
        id: 'copyTo',
        title: t('artifacts.browser.actions.copyTo'),
        testID: 'settings.roles.detail.copyTo',
        opensChooser: true,
        onSelect: (intent?: PageHeaderMenuIntent) => {
          const scope = getActiveServerAccountScope();
          if (scope) showRoleCopyTo({ entry, scope, anchor: intent?.anchor,
            onCopied: id => leave(router, roleRoute(id), 'RoleDetail.copied') });
        },
      }] : []),
      ...(isRoleRemovable(entry)
        ? [
            {
              id: 'delete',
              title: t('roles.settings.deleteRole'),
              destructive: true,
              testID: 'settings.roles.detail.delete',
              onSelect: async () => {
                if (!entry.revision) return;
                if (
                  await reportRoleSaveResult(
                    await roleActions.remove(entry.roleId, entry.revision),
                  )
                ) {
                  allowSavedNavigation();
                  leave(router, ROLES_COLLECTION_ROOT, 'RoleDetail.deleted');
                }
              },
            },
          ]
        : []),
    ],
    [allowSavedNavigation, entry, role, router],
  );

  const meta: PageHeaderMetaFact[] = [
    { key: 'source', text: describeRoleSource(entry) },
    ...(sessionCount > 0
      ? [{ key: 'usedBy', text: t('roles.settings.usedBySessions', { count: sessionCount }) }]
      : []),
    ...(crewUsage ? [{ key: 'usedByCrews', text: crewUsage }] : []),
    ...(entry.viewOnly
      ? [{ key: 'readOnly', text: t('roles.settings.readOnly') }]
      : []),
    ...(entry.migratedFromV0_2
      ? [{ key: 'migrated', text: t('roles.settings.migrated') }]
      : []),
  ];

  return (
    <ItemList testID={`settings.roles.detail.${entry.roleId}`}>
      <PageHeader
        title={ownRole ? title.draft : roleDisplayName(role)}
        titleEditor={ownRole && !offline ? {
          value: title.draft,
          placeholder: t('roles.settings.newRoleName'),
          accessibilityLabel: t('roles.settings.nameTitle'),
          testID: 'settings.roles.detail.title',
          onChangeText: title.onChangeText,
          onCommit: title.onBlur,
        } : undefined}
        meta={meta}
        leading={<PageHeaderMarkSlot>{roleMark(role, 28, entry.roleId)}</PageHeaderMarkSlot>}
        actions={
          <View style={styles.headerActions}>
            {share ? (
              <SectionActionButton
                testID="settings.roles.detail.share"
                title={t('roles.settings.share')}
                icon="users"
                onPress={share}
              />
            ) : null}
            <PageHeaderMenu
              actions={menuActions}
              testID="settings.roles.detail.menu"
            />
          </View>
        }
        alwaysShowTitle
      />
      {notice ? <SurfaceFreshnessLine testID="settings.roles.detail.offline" glyph="cloud-slash" asOf={since}
        reason={t(notice)} /> : null}
      <ItemGroup
        title={t('roles.settings.instructionsTitle')}
        description={
          entry.viewOnly
            ? t('roles.settings.readOnlyNote')
            : t('roles.settings.instructionsDescription')
        }
        // The field is the section's own surface: no sheet around a bordered box.
        surface="none"
        action={
          entry.override ? (
            <View style={styles.instructionsState}>
              <Text style={styles.instructionsStateText}>{t('roles.settings.edited')}</Text>
              <Text style={styles.instructionsStateSeparator}>·</Text>
              <HappierPressable
                testID="settings.roles.detail.instructions.reset"
                accessibilityRole="button"
                accessibilityLabel={t('roles.settings.resetToDefault')}
                onPress={resetToDefault}
              >
                <Text style={styles.instructionsStateLink}>{t('roles.settings.resetToDefault')}</Text>
              </HappierPressable>
            </View>
          ) : entry.source === 'built_in' ? (
            <Text testID="settings.roles.detail.instructions.platformDefault" style={styles.instructionsStateQuiet}>
              {t('roles.settings.platformDefault')}
            </Text>
          ) : undefined
        }
      >
        <RoleInstructionsField
          value={instructionsText}
          offline={offline}
          registerDraft={drafts.registerDraft}
          onCommit={(text, startedFrom) => {
            if (ownRole && startedFrom !== instructionsText) {
              return reportRoleSaveResult({ ok: false, error: 'version_mismatch', errorCode: 'version_mismatch' });
            }
            return commit({ instructions: replaceRoleInlineInstructionsV1(roleForEdits.instructions, text) });
          }}
        />
      </ItemGroup>
      <ItemGroup title={t('roles.settings.howItRunsTitle')}>
        <Item
          testID="settings.roles.detail.engine"
          title={t('roles.settings.engineTitle')}
          subtitle={
            engine.unavailable && role.engine
              ? t('roles.settings.engineUnavailable')
              : role.engine
                ? t('roles.settings.engineDescription')
                : entry.migratedFromV0_2
                  ? t('roles.settings.engineChooseMigrated')
                  : t('roles.settings.engineFollowsDefault')
          }
          accessoryLayout="adaptive"
          showChevron={false}
          rightElement={
            <RoleEngineField
              testID="settings.roles.detail.engine.field"
              engine={roleForEdits.engine}
              label={engine.label}
              leading={engine.icon}
              pending={engine.pending}
              onChange={(next: RoleEngineV1) => {
                void commit({ engine: next });
              }}
            />
          }
        />
        {entry.roleId === 'orchestrator' ? (
          // An orchestrator is the session it is switched on in: there is no runs-as to choose.
          <Item
            testID="settings.roles.detail.runsAs"
            title={t('roles.settings.runsAsTitle')}
            subtitle={t('roles.settings.runsAsOrchestratorDescription')}
            detail={t('roles.settings.runsAsThisSession')}
            detailTestID="settings.roles.detail.runsAs.thisSession"
            showChevron={false}
          />
        ) : <SegmentedChoiceItem<'session' | 'background_run'>
          testIDPrefix="settings.roles.detail.runsAs"
          title={t('roles.settings.runsAsTitle')}
          value={role.runsAs.kind}
          options={[
            {
              id: 'session',
              label: describeRoleRunsAs('session'),
              description: t('roles.settings.runsAsSessionDescription'),
            },
            {
              id: 'background_run',
              label: describeRoleRunsAs('background_run'),
              description: t('roles.settings.runsAsBackgroundDescription'),
            },
          ]}
          onChange={(kind) => {
            const runsAs: RoleRunsAsV1 =
              resolveRoleRunsAsKindV1(kind, roleForEdits.runsAs);
            void commit({ runsAs });
          }}
        />}
        <Item
          testID="settings.roles.detail.handsOff"
          title={t('roles.settings.handsOffTitle')}
          subtitle={t('roles.settings.handsOffDescription')}
          showChevron={false}
          rightElement={
            <Switch
              value={role.workspaceWrites === 'deny'}
              onValueChange={(on) => {
                void commit({ workspaceWrites: on ? 'deny' : 'allow' });
              }}
            />
          }
        />
        <SegmentedChoiceItem<'off' | 'encouraged'>
          testIDPrefix="settings.roles.detail.secondOpinion"
          title={t('roles.settings.secondOpinionTitle')}
          subtitle={t('roles.settings.secondOpinionDescription')}
          value={role.secondOpinion}
          options={[
            { id: 'off', label: t('roles.settings.secondOpinionOff') },
            {
              id: 'encouraged',
              label: t('roles.settings.secondOpinionEncouraged'),
            },
          ]}
          onChange={(secondOpinion) => {
            void commit({ secondOpinion });
          }}
        />
        <Item
          testID="settings.roles.detail.canDelegateToOtherRoles"
          title={t('roles.settings.canDelegateToOtherRolesTitle')}
          subtitle={t('roles.settings.canDelegateToOtherRolesDescription')}
          showChevron={false}
          rightElement={
            <Switch
              value={role.canDelegateToOtherRoles === true}
              onValueChange={(canDelegateToOtherRoles) => {
                void commit({ canDelegateToOtherRoles });
              }}
            />
          }
        />
        {ownRole ? (
          <Item
            testID="settings.roles.detail.enabled"
            title={t('roles.settings.enabledTitle')}
            subtitle={t('roles.settings.enabledDescription')}
            showChevron={false}
            rightElement={
              <Switch
                value={role.enabled}
                onValueChange={(enabled) => {
                  void commit({ enabled });
                }}
              />
            }
          />
        ) : null}
      </ItemGroup>
      {role.runsAs.kind === 'session' ? (
        <ReusableAutomationsSection
          testID="settings.roles.detail.automations"
          automations={roleForEdits.automations}
          onChange={async (automations) => {
            if (!(await commit({ automations }))) return false;
          }}
        />
      ) : null}
      <ItemGroup title={t('roles.settings.advancedTitle')}>
        <RolePreviewDisclosure entry={entry} />
      </ItemGroup>
    </ItemList>
  );
});

/** Keep one selectable preview mounted while the resolved trait changes its catalog demand. */
function RolePreview(props: Readonly<{ entry: RoleCatalogEntry }>) {
  const block = useRoleCatalogPromptPreview(props.entry.role);
  return <RolePreviewBlock block={block} />;
}

/**
 * "What agents read": rare, read-only detail, so it opens in place under Advanced. The block (and,
 * for a delegating role, the cross-role facts it names) is resolved only while it is open.
 */
function RolePreviewDisclosure(props: Readonly<{ entry: RoleCatalogEntry }>) {
  const [expanded, setExpanded] = React.useState(false);
  return (
    <ExpandableItem
      testID="settings.roles.detail.preview.disclosure"
      expanded={expanded}
      onExpandedChange={setExpanded}
      header={({ headerProps }) => (
        <Item
          {...(headerProps as Readonly<Record<string, unknown>>)}
          testID="settings.roles.detail.preview"
          title={t('roles.settings.previewTitle')}
          subtitle={t('roles.settings.previewDescription')}
        />
      )}
    >
      {expanded ? <RolePreview entry={props.entry} /> : null}
    </ExpandableItem>
  );
}

/** The whole block, read-only and selectable, in the canonical code block (it grows with the block). */
function RolePreviewBlock(props: Readonly<{ block: string }>) {
  return (
    <View testID="settings.roles.detail.preview.block" style={styles.previewBody}>
      <CodeBlockView code={props.block} wrap showCopyButton />
    </View>
  );
}


/**
 * A role's instructions: read as a list, one rule per line (lab `settings-R`), and edited in place by
 * pressing them. The stored text is exactly what the field holds; only the reading is structured.
 */
function RoleInstructionsField(
  props: Readonly<{
    value: string; offline: boolean; registerDraft: RegisterCommitOnBlurDraft;
    onCommit: (value: string, startedFrom: string) => Promise<boolean>;
  }>,
) {
  const { theme } = useUnistyles();
  const [editing, setEditing] = React.useState(false);
  const markdown = React.useMemo(() => readRoleInstructionsMarkdown(props.value), [props.value]);
  const startEditing = React.useCallback(() => setEditing(true), []);
  const stopEditing = React.useCallback(() => setEditing(false), []);
  if (editing || props.value.trim().length === 0) {
    return (
      <CommitOnBlurField
        testID="settings.roles.detail.instructions"
        value={props.value}
        multiline
        // Nothing written yet has no reading to rest as, so it shows as the box to write in.
        presentation={props.value.trim().length === 0 ? 'field' : 'document'}
        minLines={4}
        autoFocus={editing && !props.offline}
        editable={!props.offline}
        offline={props.offline}
        registerDraft={props.registerDraft}
        accessibilityLabel={t('roles.settings.instructionsTitle')}
        onCommit={props.onCommit}
        onDraftChange={startEditing}
        onBlurred={stopEditing}
      />
    );
  }
  return (
    <Pressable
      testID="settings.roles.detail.instructions.read"
      accessibilityRole="button"
      accessibilityLabel={t('roles.settings.instructionsTitle')}
      accessibilityHint={t('common.edit')}
      disabled={props.offline}
      onPress={startEditing}
    >
      <HappierFieldTextBox
        presentation="document"
        multiline
        colors={resolveFieldBoxColors(theme, 'idle', 'document')}
      >
        {/* The field box centres what it holds; the reading fills its width, left-aligned. */}
        <View style={styles.instructionsRead}>
          <MarkdownView markdown={markdown} textStyle={styles.instructionsBody} />
        </View>
      </HappierFieldTextBox>
    </Pressable>
  );
}

function ScopedRoleDraft({ fromTeam }: Readonly<{ fromTeam?: TeamAddress | null }>) {
  const activeScope = useActiveServerAccountScope();
  const { binding } = useServerCredentialAccountScopeBinding(fromTeam?.serverId);
  const scope = fromTeam ? binding?.scope ?? null : activeScope;
  const scopeKey = scope ? serverAccountScopeKeySuffix(scope) : 'unavailable';
  return <RoleDraft key={JSON.stringify([scopeKey, fromTeam?.serverId, fromTeam?.teamId])} scope={scope} fromTeam={fromTeam} />;
}

const RoleDraft = React.memo(function RoleDraft({ scope, fromTeam }: Readonly<{
  scope: ServerAccountScope | null;
  fromTeam?: TeamAddress | null;
}>) {
  const roleDraftTitle = useCollectionDraftTitle();
  const router = useRouter();
  const action = useMountedActionExecution(scope);
  const [name, setName] = React.useState('');
  const [instructions, setInstructions] = React.useState('');
  const [owner, setOwner] = React.useState<ArtifactTeamOwner | undefined>(fromTeam ? { kind: 'team', teamId: fromTeam.teamId } : undefined);
  const collectionPath = fromTeam ? teamSharedKindPath(fromTeam, 'roles') : ROLES_COLLECTION_ROOT;
  const [saving, setSaving] = React.useState(false);
  React.useEffect(
    () => () => {
      roleDraftTitle.publish('');
    },
    [roleDraftTitle],
  );
  const create = async () => {
    setSaving(true);
    const body = await prepareTeamArtifactDraft<RoleArtifactV1>({
      body: {
        name: name.trim() || t('roles.settings.newRoleName'),
        instructions: roleInstructionsFromTextV1(instructions),
        runsAs: { kind: 'session' },
        workspaceWrites: 'allow',
        secondOpinion: 'off',
        enabled: true,
      },
      owner, scope, collect: collectRoleTeamReferencesV1, parse: value => RoleArtifactV1Schema.parse(value),
      isCurrent: action.isCurrent, signal: action.getSignal(),
    });
    const result = body ? await roleActions.create(body, action.execute, owner) : null;
    setSaving(false);
    if (!result) return;
    if (!(await reportRoleSaveResult(result)) || !result.ok) return;
    const createdRoleId = readCreatedRoleId(result.result);
    leave(router, !fromTeam && createdRoleId ? roleRoute(createdRoleId) : collectionPath, 'RoleDraft.created');
  };
  return (
    <ItemList testID="settings.roles.draft">
      <PageHeader
        title={name.trim() || t('roles.settings.newRoleName')}
        alwaysShowTitle
        meta={[{ key: 'draft', text: t('crews.notSavedYet') }]}
        primaryAction={{
          title: t('common.create'),
          onPress: create,
          loading: saving,
          disabled: Boolean(fromTeam) && !action.ready,
          testID: 'settings.roles.draft.create',
        }}
        cancelAction={{
          title: t('common.cancel'),
          onPress: () =>
            leave(router, collectionPath, 'RoleDraft.cancel'),
        }}
      />
      <ItemGroup title={t('roles.settings.nameTitle')} surface="none">
        <FieldTextInput
          testID="settings.roles.draft.name"
          value={name}
          onChangeText={(next) => {
            setName(next);
            roleDraftTitle.publish(next);
          }}
          accessibilityLabel={t('roles.settings.nameTitle')}
          placeholder={t('roles.settings.newRoleName')}
          autoFocus
        />
      </ItemGroup>
      <ArtifactCreateOwnerField testID="settings.roles.draft.owner" serverId={fromTeam?.serverId ?? scope?.serverId ?? null}
        owner={owner} onChange={setOwner} disabled={saving} />
      <ItemGroup
        title={t('roles.settings.instructionsTitle')}
        description={t('roles.settings.instructionsDescription')}
        surface="none"
      >
        <FieldTextInput
          testID="settings.roles.draft.instructions"
          value={instructions}
          onChangeText={setInstructions}
          accessibilityLabel={t('roles.settings.instructionsTitle')}
          multiline
          minLines={4}
        />
      </ItemGroup>
    </ItemList>
  );
});

const styles = StyleSheet.create((theme) => ({
  // The block sits on the row inset, under its header, inside the Advanced sheet.
  previewBody: {
    paddingHorizontal: HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx,
    paddingBottom: HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx,
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s4,
  },
  instructionsRead: {
    alignSelf: 'stretch',
    // The press target is a <button> on web, which centres its text; the reading is left-aligned.
    textAlign: 'left',
  },
  instructionsBody: {
    ...Typography.variant('body'),
    color: theme.colors.text.primary,
    textAlign: 'left',
  },
  instructionsState: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s6,
  },
  instructionsStateText: {
    ...Typography.variant('meta'),
    color: theme.colors.text.secondary,
  },
  instructionsStateSeparator: {
    ...Typography.variant('meta'),
    color: theme.colors.text.tertiary,
  },
  instructionsStateLink: {
    ...Typography.variant('meta'),
    ...Typography.default('semiBold'),
    color: theme.colors.text.primary,
  },
  instructionsStateQuiet: {
    ...Typography.variant('meta'),
    color: theme.colors.text.tertiary,
  },
}));
