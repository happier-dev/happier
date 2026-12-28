import * as React from 'react';
import { ArtifactNotFound } from '@/components/artifacts/ArtifactNotFound';
import { homeShareLinkPath } from '@/components/artifacts/homeShareLinkPath';
import { showArtifactCopyDestinationSheet } from '@/components/artifacts/owner/ArtifactCopyDestinationSheet';
import { readArtifactAccessCapabilities } from '@/sync/domains/artifacts/artifactAccessCapabilities';
import { useStore } from 'zustand';
import { useClipboardWrite } from '@/hooks/ui/useClipboardWrite';
import {
  isReadOnlySkillProvenanceV1,
  readSkillFrontmatterV1,
  type SkillProvenanceV1,
} from '@happier-dev/protocol/prompts/library/skills/skillLibraryItemV1';

import { useNavigation, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { teamSharedKindPath } from '@/components/settings/teams/teamsRoutes';
import { useAuthoringDraftExitGuard } from '@/utils/navigation/useAuthoringDraftExitGuard';
import { useUnsavedChangesBeforeRemoveGuard } from '@/utils/navigation/useUnsavedChangesBeforeRemoveGuard';
import { safeRouterBack } from '@/utils/navigation/safeRouterBack';
import { promptUnsavedChangesAlert } from '@/utils/ui/promptUnsavedChangesAlert';
import { CapabilityBlockingBanner } from '@/components/capabilities/detail/CapabilityBlockingBanner';
import { CapabilityDetailHeader } from '@/components/capabilities/detail/CapabilityDetailHeader';
import {
  CapabilityMachineTruth,
  type CapabilityMachineTruthRow,
} from '@/components/capabilities/detail/CapabilityMachineTruth';
import { AgentNameRun } from '@/components/capabilities/identity/AgentNameRun';
import {
  pickMostBlockingCapabilityStatus,
  type CapabilityStatus,
} from '@/components/capabilities/status/capabilityStatusPresentation';
import {
  WhereItsOnControl,
} from '@/components/capabilities/where/WhereItsOnControl';
import { useFoundSkills } from '@/sync/domains/skills/useFoundSkills';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import type { PageHeaderMenuAction } from '@/components/ui/layout/PageHeaderEntityParts';
import { PageLeaveActions } from '@/components/ui/layout/PageLeaveActions';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { ItemLoadStateRows, type ItemLoadState } from '@/components/ui/lists/ItemLoadStateRows';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Modal } from '@/modal';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/ui/text/Text';
import { showDocumentShareSheet } from '@/components/sharing/documents/showDocumentShareSheet';
import { PROMPT_BUNDLE_ARTIFACT_KIND_V2 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { Icon } from '@/components/ui/icons/Icon';
import { Typography } from '@/constants/Typography';
import {
  projectReachOnMachines,
  useReachProjection,
} from '@/sync/domains/capabilities/reach/useReachProjection';
import { useReachRules } from '@/sync/domains/capabilities/reach/useReachRules';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import type { TeamAddress } from '@/sync/domains/teams/teamAddress';
import { t } from '@/text';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';

import {
  SKILLS_COLLECTION_ROUTE,
  skillHref,
  skillSource,
  skillDisplayDescription,
} from '../skillsCollectionModel';
import { skillStatus } from '../status/skillStatus';
import { SkillDetailsDisclosure } from './SkillDetailsDisclosure';
import { SkillFilesSection, readSkillFileText } from './SkillFilesSection';
import {
  SkillInstructionsSection,
  type SkillTextEditorHandle,
} from './SkillInstructionsSection';
import { SkillSourceSection } from './SkillSourceSection';
import { useSkillSourceNames } from '../useSkillSourceNames';
import { skillTextFile } from './skillFileContent';
import {
  useSkillDetail,
  type SkillDetailModel,
} from './useSkillDetail';
import { readSkillActionRefusal } from '../skillActionResult';
import type { WhereItsOnNames } from '@/components/capabilities/where/whereItsOnPresentation';
import { summarizeMachines } from './skillMachineSummary';
import {
  useSkillMachineTruth,
  type SkillMachineTruth,
} from './useSkillMachineTruth';
import { useSkillPlaces } from '../useSkillPlaces';
import { useAppShellPluginUiDeclarationProjection } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { describeSkillActionFailure, describeSkillInstallIncomplete, retrySkillInstallRules, type SkillInstallAcknowledgment } from '../add/skillInstall';
import { useSkillDraft } from '../add/useSkillDraft';
import { SkillWriteInput } from '../add/SkillWriteInput';
import { useSkillMakers } from '../useSkillMakers';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';

const SKILL_DAY_FORMAT_OPTIONS: Intl.DateTimeFormatOptions = Object.freeze({
  month: 'short',
  day: 'numeric',
});

const SKILL_TIME_FORMAT_OPTIONS: Intl.DateTimeFormatOptions = Object.freeze({
  hour: 'numeric',
  minute: '2-digit',
});


const LOADING: ItemLoadState = Object.freeze({ kind: 'loading' });

function formatDay(ms: number): string {
  return formatWithCachedDateTimeFormatter(ms, undefined, SKILL_DAY_FORMAT_OPTIONS);
}
function formatTime(ms: number): string {
  return formatWithCachedDateTimeFormatter(ms, undefined, SKILL_TIME_FORMAT_OPTIONS);
}
function lastKnown(ms: number | null): string | undefined {
  if (!ms) return undefined;
  const sameDay = new Date(ms).toDateString() === new Date().toDateString();
  return t('capabilities.skillDetail.machines.lastKnown', {
    time: sameDay ? formatTime(ms) : formatDay(ms),
  });
}


/**
 * A skill (sd D order, all P5 parts): who it is, the one thing blocking it, Where it's on, its
 * Instructions (edited in place, saved on pause), its Files, its Source and updates, what each machine's
 * Agents get, the Details, and the way out. `skillId: null` is the new-skill draft (`/settings/skills/new`):
 * the same grammar, edited before it exists, added once with "Add to library".
 */
export const SkillDetailScreen = React.memo(function SkillDetailScreen(
  props: Readonly<{ skillId: string | null; fromTeam?: TeamAddress | null }>,
) {
  return props.skillId === null ? (
    <SkillDraft fromTeam={props.fromTeam} />
  ) : (
    <SavedSkill key={props.skillId} skillId={props.skillId} />
  );
});

/** Why a plugin's skill cannot be edited here. A built-in one says it once, in its Source row. */
function hostOwnedNote(provenance: SkillProvenanceV1): string | undefined {
  return provenance.kind === 'plugin' ? t('capabilities.skillDetail.instructions.readOnlyPlugin') : undefined;
}

function SavedSkill(props: Readonly<{ skillId: string; creationNotice?: React.ReactNode }>) {
  const { skillId } = props;
  const writeClipboard = useClipboardWrite(useAccountSettingsScope());
  const pluginUiProjection = useAppShellPluginUiDeclarationProjection();
  const sourceNameFor = useSkillSourceNames();
  const router = useRouter();
  const navigation = useNavigation();
  const detail = useSkillDetail(skillId);
  const { adopt, readLatest, setHold, update } = detail;
  const places = useSkillPlaces();
  const onlineMachines = React.useMemo(() => places.placeMachines.filter((machine) => machine.online), [places.placeMachines]);
  const { scans, scan } = useFoundSkills(React.useMemo(() => onlineMachines.map((machine) => machine.machineId), [onlineMachines]));
  const refreshInstalledPaths = React.useCallback(() => {
    for (const machine of onlineMachines) void scan(machine.machineId);
  }, [onlineMachines, scan]);
  const installedPaths = React.useMemo(
    () => Object.fromEntries(scans.map(({ machineId, result }) => [
      machineId,
      (result?.items ?? []).filter((item) => item.managedSkillId === skillId).map((item) => item.path),
    ])),
    [scans, skillId],
  );
  const scanningMachines = React.useMemo(
    () => new Set(scans.filter((entry) => entry.scanning).map((entry) => entry.machineId)),
    [scans],
  );
  const reach = useReachRules('skill', skillId);
  const projection = useReachProjection('skill', skillId);
  const rulesKey = React.useMemo(
    () => JSON.stringify(reach.rules),
    [reach.rules],
  );
  const truth = useSkillMachineTruth({
    skillId,
    machines: places.machines,
    projection,
    rulesKey,
    execute: detail.execute,
    ready: detail.ready,
  });
  const { read, listItem } = detail;
  const makerItems = React.useMemo(() => read ? [read] : listItem ? [listItem] : [], [read, listItem]);
  const makerFor = useSkillMakers(makerItems, detail.library.scope);
  const maker = makerItems[0] ? makerFor(makerItems[0]) : undefined;
  const creatorHref = maker?.openSessionId && detail.library.scope ? buildScopedSessionRouteHref({
    sessionId: maker.openSessionId, serverId: detail.library.scope.serverId,
  }) : null;
  const provenance = read?.provenance ?? listItem?.provenance;
  const registrySourceName = provenance ? sourceNameFor({ provenance }) : undefined;
  // Built-in and plugin Skills are host-owned: list, read and copy only.
  const hostOwned = provenance ? isReadOnlySkillProvenanceV1(provenance) : false;
  const access = readArtifactAccessCapabilities(read);
  const canEdit = !hostOwned && access.canEdit;
  const canShare = read !== null && read !== undefined && !hostOwned && access.canShare;
  const canRemove = !hostOwned && (read?.owner?.kind !== 'team' || access.canManage);
  const instructionsEditor = React.useRef<SkillTextEditorHandle | null>(null);
  const openInstructionsEditor = React.useRef<(() => void) | null>(null);
  const openInstructions = React.useCallback(() => openInstructionsEditor.current?.(), []);
  const fileEditor = React.useRef<SkillTextEditorHandle | null>(null);
  const [openEditors, setOpenEditors] = React.useState({ instructions: false, file: false });
  const attachInstructions = React.useCallback((editor: SkillTextEditorHandle | null) => {
    instructionsEditor.current = editor;
    setOpenEditors(current => ({ ...current, instructions: editor !== null }));
  }, []);
  const attachFile = React.useCallback((editor: SkillTextEditorHandle | null) => {
    fileEditor.current = editor;
    setOpenEditors(current => ({ ...current, file: editor !== null }));
  }, []);
  const dirtyRef = React.useRef(false);
  const instructionsDirty = React.useRef(false);
  const fileDirty = React.useRef(false);
  const holdInstructions = React.useCallback((dirty: boolean) => {
    instructionsDirty.current = dirty;
    dirtyRef.current = dirty || fileDirty.current;
    setHold(dirtyRef.current);
  }, [setHold]);
  const holdFile = React.useCallback((dirty: boolean) => {
    fileDirty.current = dirty;
    dirtyRef.current = dirty || instructionsDirty.current;
    setHold(dirtyRef.current);
  }, [setHold]);

  const ignoreRef = React.useRef(false);
  const readDirty = React.useCallback(() =>
    Boolean(instructionsEditor.current?.readDirty() || fileEditor.current?.readDirty()), []);
  const settleEditors = React.useCallback(async () => {
    do {
      const results = await Promise.all([instructionsEditor.current?.settle(), fileEditor.current?.settle()]);
      if (results.includes(false)) return false;
    } while ((instructionsEditor.current && instructionsDirty.current) || (fileEditor.current && fileDirty.current));
    return true;
  }, []);
  const prepareGuard = React.useCallback(async () => {
    dirtyRef.current = !(await settleEditors());
  }, [settleEditors]);
  const requestDecision = React.useCallback(() => promptUnsavedChangesAlert(
    (title, message, buttons) => Modal.alert(title, message, buttons), {
      title: t('common.discardChanges'),
      message: t('common.unsavedChangesWarning'),
      discardText: t('common.discard'),
      saveText: t('common.save'),
      keepEditingText: t('common.keepEditing'),
    }), []);
  const discard = React.useCallback(() => { ignoreRef.current = true; }, []);
  const continueNavigation = React.useCallback((action: unknown) => {
    const dispatch = (navigation as Readonly<{ dispatch?: (action: unknown) => void }>).dispatch;
    if (action && typeof dispatch === 'function') dispatch(action);
    else safeRouterBack({ router, fallbackHref: SKILLS_COLLECTION_ROUTE });
  }, [navigation, router]);
  useUnsavedChangesBeforeRemoveGuard({
    enabled: canEdit && Boolean(read),
    isDirty: false,
    isDirtyRef: dirtyRef,
    ignoreRef,
    prepareGuard,
    readDirtyOnUnload: readDirty,
    interceptWhenClean: openEditors.instructions || openEditors.file,
    onSave: settleEditors,
    onDiscard: discard,
    requestDecision,
    onContinue: continueNavigation,
    tag: 'SavedSkill.beforeRemove',
  });

  const [removing, setRemoving] = React.useState(false);
  const [copy, setCopy] = React.useState<Readonly<{ sourceId: string; receipt: SkillInstallAcknowledgment }> | null>(null);
  const pendingCopy = copy?.sourceId === skillId ? copy.receipt : null;
  const [copying, setCopying] = React.useState(false);
  const [repairingCopy, setRepairingCopy] = React.useState(false);

  // Never a raw id: until the library answers, the title stays empty (its space is kept).
  const name = read?.name ?? listItem?.name ?? '';
  // A folded YAML description keeps its source newlines; the header reads it as one sentence.
  const purpose = (
    (listItem && skillDisplayDescription(listItem)) ??
    (read ? readSkillFrontmatterV1(read.skillMd).description : undefined)
  )?.replace(/\s+/g, ' ').trim();
  const facts = React.useMemo(
    () => ({
      ...(provenance
        ? { source: skillSource({ provenance }, places.names.machineName, pluginUiProjection?.installedPackagesById, registrySourceName) }
        : {}),
      ...(read || listItem ? { trust: (read ?? listItem)!.trust } : {}),
      ...(read || listItem
        ? { cost: { tokensWhenUsed: (read ?? listItem)!.cost.bodyTokens } }
        : {}),
    }),
    [listItem, places.names.machineName, pluginUiProjection?.installedPackagesById, provenance, read, registrySourceName],
  );
  const statuses = React.useMemo(
    (): readonly CapabilityStatus[] =>
      listItem
        ? skillStatus(listItem, {
            nowMs: Date.now(),
            usageObservedSince: detail.library.usageObservedSince,
          })
        : [],
    [detail.library.usageObservedSince, listItem],
  );
  // "Off" is said once, by Where it's on; the title carries only what that section does not.
  const headerStatus = pickMostBlockingCapabilityStatus(statuses.filter((status) => status.kind !== 'off'), 'header');

  const menuItems = React.useMemo((): readonly PageHeaderMenuAction[] => {
    const items: PageHeaderMenuAction[] = [
      ...(canShare ? [{
        id: 'share',
        testID: 'skill.detail.share',
        title: t('artifacts.browser.actions.share'),
        opensChooser: true,
        onSelect: (intent: Parameters<PageHeaderMenuAction['onSelect']>[0]) => showDocumentShareSheet({
          artifactId: skillId, kind: PROMPT_BUNDLE_ARTIFACT_KIND_V2, kindLabel: t('capabilities.store.kindWord.skill'), name,
          linkPath: detail.library.scope ? homeShareLinkPath(skillHref(skillId), detail.library.scope.serverId) : skillHref(skillId),
          ...(detail.library.scope ? { scope: detail.library.scope } : {}), ...(intent?.anchor ? { anchor: intent.anchor } : {}),
        }),
      }] : []),
      {
        id: 'duplicate',
        testID: 'skill.detail.duplicate',
        title: hostOwned
          ? t('capabilities.skillDetail.menu.makeCopy')
          : t('artifacts.browser.actions.copyTo'),
        disabled: pendingCopy !== null,
        loading: copying,
        onSelect: () => {
          if (copying || pendingCopy) return;
          async function copyChosen(...args: Parameters<typeof detail.duplicate>) {
            setCopying(true);
            try {
              const receipt = await detail.duplicate(...args);
              if (!receipt) { Modal.alert(t('common.error'), t('errors.unknownError')); return false; }
              if (receipt.incomplete.length > 0) setCopy({ sourceId: skillId, receipt });
              else router.push(skillHref(receipt.skillIds[0]!) as never);
              return true;
            } catch (error) {
              Modal.alert(t('common.error'), describeSkillActionFailure(error));
              return false;
            } finally { setCopying(false); }
          }
          if (hostOwned) return copyChosen().then(() => undefined);
          if (!detail.library.scope) return;
          showArtifactCopyDestinationSheet({ scope: detail.library.scope, copy: (owner, action) => copyChosen(owner, action.execute) });
        },
      },
    ];
    const folders = detail.folders.value?.folders ?? [];
    if (canEdit && detail.folders.status === 'ready') {
      const current = listItem?.folderId ?? null;
      items.push({
        id: 'move',
        testID: 'skill.detail.move',
        title: t('capabilities.skillDetail.menu.moveToFolder'),
        onSelect: () => undefined,
        children: [
          null,
          ...[...folders].sort((a, b) => a.name.localeCompare(b.name)),
        ].map((folder): PageHeaderMenuAction => ({
          id: `move:${folder?.id ?? 'none'}`,
          testID: `skill.detail.move:${folder?.id ?? 'none'}`,
          title: folder?.name ?? t('capabilities.skillDetail.menu.noFolder'),
          checked: (folder?.id ?? null) === current,
          onSelect: async () => {
            if (!(await detail.moveToFolder(folder?.id ?? null)))
              Modal.alert(t('common.error'), t('errors.unknownError'));
          },
        })),
      });
    }
    items.push({
      id: 'exportZip',
      testID: 'skill.detail.exportZip',
      title: t('capabilities.skillDetail.menu.exportZip'),
      onSelect: async () => {
        try {
          if (!(await detail.exportZip()))
            Modal.alert(t('common.error'), t('errors.unknownError'));
        } catch {
          Modal.alert(t('common.error'), t('errors.unknownError'));
        }
      },
    });
    const link =
      provenance?.kind === 'link'
        ? provenance.url
        : provenance?.kind === 'registry'
          ? provenance.registry.sourceUrl
          : provenance?.kind === 'wellKnown'
            ? provenance.indexUrl
            : null;
    if (link)
      items.push({
        id: 'copyLink',
        testID: 'skill.detail.copyLink',
        title: t('capabilities.skillDetail.menu.copyLink'),
        onSelect: async () => {
          await writeClipboard(link);
        },
      });
    return items;
  }, [canEdit, canShare, copying, detail, hostOwned, listItem?.folderId, name, pendingCopy, provenance, router, skillId, writeClipboard]);

  const repairCopy = async () => {
    if (!pendingCopy || repairingCopy) return;
    setRepairingCopy(true);
    try {
      const receipt = await retrySkillInstallRules(detail.execute, pendingCopy);
      setCopy({ sourceId: skillId, receipt });
      if (receipt.incomplete.length === 0) {
        setCopy(null);
        router.push(skillHref(receipt.skillIds[0]!) as never);
      }
    } finally { setRepairingCopy(false); }
  };

  const remove = React.useCallback(async () => {
    setRemoving(true);
    try {
      // A save on its way ends first, so it can't meet the deletion. A refused one holds nothing back.
      await settleEditors();
      const removed = await detail.remove();
      if (removed === true) {
        ignoreRef.current = true;
        router.replace(SKILLS_COLLECTION_ROUTE as never);
      }
    } catch (error) {
      Modal.alert(t('common.error'), resolveActionExecutionErrorMessage(error, t('errors.operationFailed')));
    } finally {
      setRemoving(false);
    }
  }, [detail, router, settleEditors]);

  const unavailable =
    detail.status === 'unavailable' || detail.library.status === 'unavailable';
  const readTheirs = React.useCallback(async () => {
    const latest = await readLatest();
    return latest ? { text: latest.skillMd, read: latest, adopt: () => adopt(latest) } : null;
  }, [adopt, readLatest]);
  const readFileTheirs = React.useCallback(async (path: string) => {
    const latest = await readLatest(path);
    const text = readSkillFileText(latest?.file);
    return latest && text !== null ? { text, read: latest, adopt: () => adopt(latest) } : null;
  }, [adopt, readLatest]);
  const saveInstructions = React.useCallback(
    (text: string, reviewed?: NonNullable<typeof read>) => {
      const unixMode = (reviewed ?? read)?.files.find(
        (file) => file.path === 'SKILL.md',
      )?.unixMode;
      return update({
        files: [
          { kind: 'upsert', file: skillTextFile('SKILL.md', text, unixMode) },
        ],
      }, reviewed);
    },
    [read?.files, update],
  );
  const readFile = React.useCallback(
    async (path: string) => {
      const latest = await readLatest(path);
      return { text: readSkillFileText(latest?.file) };
    },
    [readLatest],
  );

  if (detail.locked) {
    return (
      <ItemList>
        <PageHeader testID="skill.detail.header" title={t('capabilities.store.kindWord.skill')} />
        <SurfaceStateCard
          testID="skill.detail.locked"
          kind="warning"
          size="page"
          title={detail.locked.title}
          reason={detail.locked.body}
          action={{ label: t('common.retry'), onPress: detail.retry }}
        />
      </ItemList>
    );
  }

  if (detail.status === 'not_found' && !read) {
    return (
      <ItemList>
        <PageHeader testID="skill.detail.header" title={t('capabilities.store.kindWord.skill')} />
        <ArtifactNotFound
          testID="skill.detail.notFound"
          ownPage={false}
          action={{ label: t('common.back'), onPress: () => router.replace(SKILLS_COLLECTION_ROUTE) }}
        />
      </ItemList>
    );
  }

  return (
    <ItemList keyboardShouldPersistTaps="handled">
      <CapabilityDetailHeader
        testID="skill.detail.header"
        title={name}
        purpose={purpose}
        facts={facts}
        status={headerStatus}
        // Nothing to act on until the library has answered for this skill.
        menuItems={read || listItem ? menuItems : undefined}
      />
      {props.creationNotice}
      {pendingCopy ? (
        <SurfaceStateCard testID="skill.detail.partial" kind="error" size="line"
          title={describeSkillInstallIncomplete(pendingCopy)}
          action={{ label: t('capabilities.skillAdd.partial.tryAgain'), onPress: repairCopy, busy: repairingCopy }} />
      ) : null}
      {unavailable ? (
        <CapabilityBlockingBanner
          testID="skill.detail.banner"
          status={{
            kind: 'error',
            fix: { kind: 'try_again', onPress: detail.retry },
          }}
          title={t('capabilities.skillDetail.banner.couldntLoadTitle')}
          body={t('capabilities.skillDetail.banner.couldntLoadBody')}
        />
      ) : null}
      <WhereItsOnControl
        testID="skill.detail.where"
        kind="skill"
        presentation="section"
        rules={reach.rules}
        defaultEnabled={reach.resolveReach([], { machineId: '', machinePlatform: null, directory: null, projectKey: null, agentId: null }).enabled}
        status={reach.status}
        valueAvailable={reach.valueAvailable}
        projection={reach.status === 'ready' ? projection : null}
        places={{
          agentIds: places.agentIds,
          machines: places.placeMachines,
          projects: places.projects,
        }}
        agentTakes={places.agentTakes}
        onChange={reach.change}
        onUndo={async () => {
          await reach.undoLast();
        }}
      />
      {read ? (
        <>
          <SkillInstructionsSection
            testID="skill.detail.instructions"
            skillId={skillId}
            skillMd={read.skillMd}
            readOnly={!canEdit ? { note: hostOwned ? hostOwnedNote(read.provenance) : t('crews.viewOnly') } : false}
            onSave={saveInstructions}
            onDirtyChange={holdInstructions}
            readTheirs={readTheirs}
            settlementRef={attachInstructions}
            openEditorRef={openInstructionsEditor}
          />
          <SkillFilesSection
            testID="skill.detail.files"
            read={read}
            readOnly={!canEdit}
            update={detail.update}
            readFile={readFile}
            readTheirs={readFileTheirs}
            openInstructions={openInstructions}
            onDirtyChange={holdFile}
            settlementRef={attachFile}
          />
          <SkillSourceSection
            testID="skill.detail.source"
            read={read}
            pluginSource={facts.source?.kind === 'plugin' ? facts.source : undefined}
            registrySourceName={registrySourceName}
            maker={maker}
            onOpenCreator={creatorHref ? () => router.push(creatorHref) : undefined}
            updatePolicy={listItem?.updatePolicy ?? 'manual'}
            machineName={places.names.machineName}
            checkNow={() => {
              void detail.checkNow();
            }}
            checking={detail.checking}
            checkedAt={detail.checkedAt}
            checkFailed={detail.checkFailed}
            checkFailureReason={detail.checkFailureReason}
            onViewUpdate={() =>
              router.push(`${SKILLS_COLLECTION_ROUTE}/updates` as never)
            }
            update={detail.update}
          />
        </>
      ) : !unavailable ? (
        // The sections a skill always has hold their place while it opens, so the page does not grow later.
        <>
          <ItemGroup title={t('capabilities.skillDetail.instructions.title')}>
            <ItemLoadStateRows
              testID="skill.detail.loading"
              state={LOADING}
              rows={3}
              lines={1}
              accessibilityLabel={t('capabilities.skillDetail.files.loading')}
            />
          </ItemGroup>
          <ItemGroup title={t('capabilities.skillDetail.files.title')}>
            <ItemLoadStateRows state={LOADING} rows={1} lines={1} />
          </ItemGroup>
          <ItemGroup title={t('capabilities.skillDetail.source.title')}>
            <ItemLoadStateRows state={LOADING} rows={2} lines={2} />
          </ItemGroup>
        </>
      ) : null}
      <SkillMachines truth={truth} names={places.names} loading={!reach.valueAvailable} />
      {read ? (
        <SkillDetailsDisclosure
          testID="skill.detail.details"
          skillId={skillId}
          revision={read.revision}
          allowInstall={!hostOwned}
          onlineMachines={onlineMachines}
          installedPaths={installedPaths}
          scanningMachines={scanningMachines}
          onOpen={refreshInstalledPaths}
          execute={detail.execute}
        />
      ) : null}
      {canRemove && read ? (
        <PageLeaveActions
          testID="skill.detail.leave"
          footnote={t('capabilities.skillDetail.leave.footnote')}
          actions={[
            {
              testID: 'skill.detail.remove',
              display: 'bordered',
              icon: 'trash',
              label: t('capabilities.skillDetail.leave.remove'),
              busy: removing,
              onPress: () => {
                void remove();
              },
            },
          ]}
        />
      ) : null}
    </ItemList>
  );
}

/** A machine's Agents as one line of the row's subtitle, the joining words in the subtitle's ink. */
function MachineAgents(props: Readonly<{ agentIds: readonly string[]; machineId: string; quiet?: boolean }>) {
  const { theme } = useUnistyles();
  return (
    <Text variant="body" style={{ color: theme.colors.text.secondary }}>
      <AgentNameRun agentIds={props.agentIds} machineId={props.machineId} tone={props.quiet ? 'secondary' : 'primary'} />
    </Text>
  );
}

/** One machine's row in "On your machines": its own preview's words online, the projection dated offline. */
function machineRow(
  entry: SkillMachineTruth,
  names: Pick<WhereItsOnNames, 'agentName' | 'agentNames'>,
): CapabilityMachineTruthRow {
  const { machine } = entry;
  const name = machine.name ?? machine.machineId;
  if (machine.online !== true) {
    return {
      machineId: machine.machineId,
      machineName: name,
      deviceIcon: 'desktop',
      offline: machine.offline,
      who:
        entry.projectedAgents.length > 0 ? (
          <MachineAgents agentIds={entry.projectedAgents} machineId={machine.machineId} quiet />
        ) : (
          t('capabilities.skillDetail.machines.noAgent')
        ),
      // Offline is said once by the section's offline row; the row keeps its last-known agents and date.
      status: null,
      note: machine.offline ? lastKnown(machine.lastSeenAt) : t('common.unknown'),
    };
  }
  const delivered: string[] = [];
  const notes: string[] = [];
  let pending = false;
  let masked = false;
  for (const agentId of entry.skillAgents) {
    const fact = entry.facts.get(agentId);
    if (!fact || fact.kind === 'pending') {
      pending = true;
      continue;
    }
    if (fact.kind === 'delivered') delivered.push(agentId);
    else if (fact.kind === 'masked') {
      masked = true;
      notes.push(
        t('capabilities.skillDetail.machines.masked', {
          agent: names.agentName(agentId),
          machine: name,
        }),
      );
    } else if (fact.kind === 'failed')
      notes.push(
        t('capabilities.skillDetail.machines.previewFailed', {
          agent: names.agentName(agentId),
        }),
      );
  }
  if (entry.cannotLoad.length > 0)
    notes.push(
      t('capabilities.skillDetail.machines.cantLoad', {
        agents: names.agentNames(entry.cannotLoad).join(', '),
      }),
    );
  if (pending && delivered.length === 0)
    notes.unshift(t('capabilities.skillDetail.machines.checking'));
  return {
    machineId: machine.machineId,
    machineName: name,
    deviceIcon: 'desktop',
    // While its previews answer, the row keeps what the rules say (no flash of "no agent").
    who:
      delivered.length > 0 ? (
        <MachineAgents agentIds={delivered} machineId={machine.machineId} />
      ) : pending && entry.projectedAgents.length > 0 ? (
        <MachineAgents agentIds={entry.projectedAgents} machineId={machine.machineId} quiet />
      ) : (
        t('capabilities.skillDetail.machines.noAgent')
      ),
    ...(notes.length > 0 ? { note: notes.join(' · ') } : {}),
    status: masked ? { kind: 'masked', machineName: name } : null,
  };
}

function SkillMachines(
  props: Readonly<{
    truth: readonly SkillMachineTruth[];
    names: Pick<WhereItsOnNames, 'agentName' | 'agentNames'>;
    /** The reach rules are unread: the machines are not known to be none. */
    loading: boolean;
  }>,
) {
  const { truth, names, loading } = props;
  // Online machines first (their answers are live), then offline ones with last-known facts.
  const shown = truth
    .filter((entry) => entry.machine.agentIds.length > 0)
    .sort((a, b) => Number(a.machine.offline) - Number(b.machine.offline));
  const rows = shown.map((entry) => machineRow(entry, names));
  const { summary, note } = summarizeMachines(shown, names.agentNames);
  return (
    <CapabilityMachineTruth
      testID="skill.detail.machines"
      loading={loading}
      description={`${t('capabilities.skillDetail.machines.description')} ${t('capabilities.skillDetail.machines.projectNote')}`}
      rows={rows}
      summary={summary}
      {...(note ? { summaryNote: note } : {})}
      emptyLabel={t('capabilities.skillDetail.machines.nowhere')}
      defaultExpanded={rows.length > 0 && rows.length <= 6}
    />
  );
}

function SkillDraft({ fromTeam }: Readonly<{ fromTeam?: TeamAddress | null }>) {
  const router = useRouter();
  const navigation = useNavigation() as Readonly<{ dispatch?: (action: unknown) => void; setOptions?: (options: { gestureEnabled: boolean }) => void }>;
  const draft = useSkillDraft(fromTeam);
  const returnToTeam = fromTeam ? teamSharedKindPath(fromTeam, 'skills') : null;
  const dirty = useStore(draft.store, state => state.dirty);
  const dirtyRef = React.useRef(dirty);
  dirtyRef.current = dirty;
  const discard = React.useCallback(() => { draft.reset(); dirtyRef.current = false; }, [draft.reset]);
  const save = React.useCallback(async () => (await draft.create()) !== null, [draft.create]);
  const continueNavigation = React.useCallback((action: unknown) => {
    if (action && navigation.dispatch) navigation.dispatch(action);
    else if (returnToTeam && router.canGoBack()) router.back();
    else router.replace(returnToTeam ?? SKILLS_COLLECTION_ROUTE);
  }, [navigation.dispatch, returnToTeam, router]);
  const guard = useAuthoringDraftExitGuard({ isDirty: dirty, isDirtyRef: dirtyRef, onDiscard: discard,
    onSave: save, onContinue: continueNavigation });
  const back = async () => {
    if (await guard.requestExit()) continueNavigation(undefined);
  };
  React.useEffect(() => {
    navigation.setOptions?.({ gestureEnabled: !dirty });
    return () => navigation.setOptions?.({ gestureEnabled: true });
  }, [dirty, navigation.setOptions]);
  const open = (id: string) => {
    guard.ignoreRef.current = true;
    dirtyRef.current = false;
    router.replace(returnToTeam ?? skillHref(id));
  };
  return <SkillWriteInput draft={draft} onCreated={open} onOpen={open}
    onBack={returnToTeam ? back : undefined}
    renderCreated={(skillId, creationNotice) => <SavedSkill skillId={skillId} creationNotice={creationNotice} />} />;
}

export type { SkillDetailModel };
