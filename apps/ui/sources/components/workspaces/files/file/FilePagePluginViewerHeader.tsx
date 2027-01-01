import * as React from 'react';
import { Platform } from 'react-native';

import type { PageHeaderMenuAction } from '@/components/ui/layout/PageHeaderEntityParts';
import { PluginMachineExecutionChipFitContext, type PluginMachineExecutionCanvasChip, type PluginMachineExecutionChipFit } from '@/components/settings/machines/pluginMachineExecutionChipFit';
import { describeCheckoutUnreachable, useCheckoutReachability } from '@/components/workspaces/reachability/checkoutReachability';
import type { WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import { useActiveServerAccountScope } from '@/sync/store/hooks';
import { t } from '@/text';
import { desktopHostKind } from '@/utils/platform/desktopHost';
import { buildFilePageMenuActions, FilePageHeader, useRetainedMenuActions, type FilePageConnectedEditorReview } from './FilePageHeader';
import { formatFilePageBytes } from './FilePageStates';
import { useFilePageSharing } from './useFilePageSharing';
import { useFilePageDetailsActions } from './useFilePageDetailsActions';
import { resolveFileViewerKind } from '@/scm/utils/filePresentation';
import { getFileLanguageFromPath } from '@/utils/code/fileLanguage';
import { useSurfaceStateSize } from '@/components/ui/surfaces/surfaceStateSize';
import { useFileViewCommands } from './useFileViewCommands';
import { resolveFilePageSettledAttribution, useFilePageAttribution } from './useFilePageAttribution';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';
import type { FileViewActionOwner } from '@/sync/ops/actions/scopeActionFamily';
import type { OpenedWorkspaceFileEdition, PluginSurfaceOpenableContentBinding } from '@/components/plugins/surfaces/pluginSurfaceOpenableContent';
import { usePluginDetailsViewerChoiceMenu, type PluginDetailsViewerChoiceModel } from '@/components/appShell/panes/details/surfaces/pluginDetailsViewerChoice';

import type { PluginSurfaceHostedFileHead } from '@/components/plugins/surfaces/pluginSurfaceHostedFileHead';

const noop = () => {};
const watchNothing = () => noop;
const readNoHead = () => null;

/**
 * The File page header while a plugin viewer owns the body. The hosted page can supply its commands;
 * otherwise the existing text-file Edit opens the built-in editor.
 */
export function FilePagePluginViewerHeader(
  props: Readonly<{
    scope: WorkspaceScopeBase;
    filePath: string;
    fileRootPath?: string;
    breadcrumbRoot?: string | null;
    onOpenFolder?: (path: string) => void;
    sizeBytes?: number | null;
    knownSize?: PluginSurfaceOpenableContentBinding['knownSize'];
    active?: boolean;
    sessionId?: string | null;
    workspaceRefId?: string | null;
    targetKind?: 'session' | 'project';
    activityFact?: React.ReactNode;
    /** One line under the header. */
    notice?: React.ReactNode;
    viewerChoiceMenu?: PluginDetailsViewerChoiceModel;
    head?: PluginSurfaceHostedFileHead;
    /** Text files: leave the viewer for the built-in editor. */
    onEdit?: () => void;
    onRevealInFilesTree?: (path: string) => void;
    readOpenedEdition?: () => OpenedWorkspaceFileEdition | null;
    watchOpenedEdition?: (listener: () => void) => () => void;
    inspectDeckForSave?: boolean;
    onOpenLatest?: () => void;
    renderPage?: (chrome: Readonly<{
      header: (editors: readonly FilePageConnectedEditorReview[], savedInEditorAt?: number | null) => React.ReactNode;
      download: () => void;
      readCopyToChange: ReturnType<typeof useFilePageSharing>['readCopyToChange'];
    }>) => React.ReactNode;
  }>,
) {
  const hasCachedContent = React.useSyncExternalStore(props.watchOpenedEdition ?? watchNothing,
    () => props.readOpenedEdition?.() != null, () => false);
  const pictureMayRemain = React.useSyncExternalStore(props.watchOpenedEdition ?? watchNothing,
    () => props.readOpenedEdition?.()?.previousPictureMayRemain === true, () => false);
  const reachability = useCheckoutReachability(props.scope);
  const accountScope = useActiveServerAccountScope(
    props.scope.serverId ?? null,
  );
  // The plugin owns the body; this header retains only the existing built-in restoration leaf.
  // It is not a global current-File candidate (the plugin header intentionally has no view modes).
  const editOwner = React.useRef<FileViewActionOwner | null>(null);
  editOwner.current = {
    tabId: `file:${props.filePath}`, active: false,
    serverId: props.scope.serverId, accountId: accountScope?.accountId ?? null,
    mode: 'view', blame: false, availableModes: props.onEdit ? ['edit'] : [],
    blameAvailable: false, changesScopeAvailable: false,
    set: patch => {
      if (patch.mode !== 'edit' || !props.onEdit) return false;
      props.onEdit();
      return true;
    },
  };
  const { set: requestView } = useFileViewCommands({ scope: accountScope, owner: editOwner, modes: [] });
  const anchor = React.useRef<unknown>(null);
  const [machineChip, setMachineChip] = React.useState<PluginMachineExecutionCanvasChip>();
  const machineChipFit = React.useMemo<PluginMachineExecutionChipFit>(
    () => ({ canvas: true, fileMenu: true, anchor, publish: setMachineChip }), []);
  const machineMenuAction: PageHeaderMenuAction | undefined = machineChip && {
    id: 'file-machine-choice',
    testID: 'file-menu-machine',
    category: 'viewer',
    icon: 'desktop',
    title: [machineChip.label, machineChip.note].filter(Boolean).join(' · '),
    opensChooser: true,
    onSelect: (intent) => {
      if (intent?.anchor?.kind !== 'view') return;
      anchor.current = intent.anchor.ref.current;
      machineChip.open();
    },
  };
  const requestEdit = React.useCallback(() => { void requestView({ mode: 'edit' }); }, [requestView]);
  const machineReachable = !reachability.unreachable;
  const unavailableReason = describeCheckoutUnreachable(reachability);
  const sizeBytes = React.useSyncExternalStore(props.knownSize?.subscribe ?? watchNothing,
    props.knownSize?.read ?? readNoHead, readNoHead) ?? props.sizeBytes;
  const share = useFilePageSharing({
    scope: props.scope,
    filePath: props.filePath,
    fileRootPath: props.fileRootPath,
    accountScope,
    sessionId: props.sessionId,
    workspaceRefId: props.workspaceRefId,
    targetKind: props.targetKind,
    machineReachable,
    unavailableReason,
    readOpenedEdition: props.readOpenedEdition,
    watchOpenedEdition: props.inspectDeckForSave ? props.watchOpenedEdition : undefined,
    onOpenLatest: props.onOpenLatest,
    sourceFacts: typeof sizeBytes === 'number' ? formatFilePageBytes(sizeBytes) : '',
  });
  const size = useSurfaceStateSize();
  const viewerKind = resolveFileViewerKind({ path: props.filePath });
  const fileDetails = useFilePageDetailsActions({ path: props.filePath,
    kind: viewerKind.kind, kindLabel: t(viewerKind.labelKey as never) as string,
    language: getFileLanguageFromPath(props.filePath), sizeBytes });
  const header = (connectedEditors: readonly FilePageConnectedEditorReview[], savedInEditorAt: number | null = null) => <FilePagePluginHeaderChrome
    machineMenuAction={machineMenuAction}
    {...props} sizeBytes={sizeBytes} connectedEditors={connectedEditors} savedInEditorAt={savedInEditorAt} share={share} edit={requestEdit} size={size}
    machineReachable={machineReachable} unavailableReason={unavailableReason} hasCachedContent={hasCachedContent} fileDetails={fileDetails} pictureMayRemain={pictureMayRemain} />;
  return props.renderPage
    ? <PluginMachineExecutionChipFitContext.Provider value={machineChipFit}>
        {props.renderPage({ header, download: () => { void share.download?.(); }, readCopyToChange: share.readCopyToChange })}
      </PluginMachineExecutionChipFitContext.Provider>
    : header([]);
}

function FilePagePluginHeaderChrome(props: Parameters<typeof FilePagePluginViewerHeader>[0] & Readonly<{
  connectedEditors: readonly FilePageConnectedEditorReview[];
  machineMenuAction?: PageHeaderMenuAction;
  savedInEditorAt: number | null;
  share: ReturnType<typeof useFilePageSharing>;
  edit: () => void;
  size: ReturnType<typeof useSurfaceStateSize>;
  machineReachable: boolean;
  unavailableReason: string;
  hasCachedContent: boolean;
  fileDetails: ReturnType<typeof useFilePageDetailsActions>;
  pictureMayRemain: boolean;
}>) {
  const { share, size, machineReachable, unavailableReason, fileDetails } = props;
  const head = React.useSyncExternalStore(props.head?.subscribe ?? watchNothing, props.head?.read ?? readNoHead, readNoHead);
  const hostedHead = head && props.head ? { head, press: props.head.press } : undefined;
  const viewerChoices = usePluginDetailsViewerChoiceMenu(props.viewerChoiceMenu);
  const viewerMenu = props.machineMenuAction ? [...viewerChoices, props.machineMenuAction] : viewerChoices;
  const menuActions = useRetainedMenuActions([...buildFilePageMenuActions(
    {
      machineReachable,
      unavailableReason,
      hasCachedContent: props.hasCachedContent,
      platform:
        Platform.OS === 'ios' || Platform.OS === 'android'
          ? Platform.OS
          : desktopHostKind() === 'tauri'
            ? 'tauri'
            : 'web',
      revealInFiles: props.onRevealInFilesTree
        ? () => props.onRevealInFilesTree?.(props.filePath)
        : undefined,
      showInfo: fileDetails.showInfo,
      chooseBackground: fileDetails.chooseBackground,
      copyPath: share.copyPath ? intent => share.copyPath?.({ absolute: intent?.altKey === true }) : undefined,
      copyAbsolutePath: share.copyAbsolutePath,
      copyLink: share.copyLink,
      mentionInComposer: share.mentionInComposer,
      saveAsArtifact: share.saveAsArtifact,
      share: share.share,
      download: share.download,
      shareFile: share.shareFile,
      openInDefaultApp: share.openInDefaultApp,
      originalFile: share.originalFile,
    },
    size === 'phone' ? 'phone' : 'page',
    { details: fileDetails, downloadBusy: share.busy, hostedHead, connectedEditors: props.connectedEditors,
      ...(props.pictureMayRemain ? { takeAwayNote: t('files.pane.page.previousPictureMayRemain') } : {}) },
  ), ...viewerMenu]);
  const fileName = props.filePath.split('/').pop() ?? props.filePath;
  const attribution = useFilePageAttribution({
    address: normalizeSessionAddress(props.scope.serverId, props.sessionId),
    filePath: props.filePath,
    workspaceRoot: props.scope.rootPath,
    active: props.active ?? true,
  });
  return (
    <FilePageHeader
      fileName={fileName}
      filePath={props.filePath}
      breadcrumbRoot={props.breadcrumbRoot}
      onOpenFolder={props.onOpenFolder ?? props.onRevealInFilesTree}
      activityFact={props.activityFact}
      notice={props.notice}
      summaryFacts={
        typeof props.sizeBytes === 'number'
          ? [formatFilePageBytes(props.sizeBytes)]
          : null
      }
      savedInEditorAt={props.savedInEditorAt}
      writing={props.activityFact ? null : attribution.writing}
      attribution={props.activityFact ? null : resolveFilePageSettledAttribution(attribution)}
      modes={[]}
      displayMode="file"
      onDisplayMode={noop}
      find={null}
      edit={props.onEdit ? { kind: 'edit', onPress: props.edit } : null}
      hostedHead={hostedHead}
      menuActions={menuActions}
      diffMode="pending"
      onDiffMode={noop}
      hasPendingDelta={false}
      hasIncludedDelta={false}
      scmWriteEnabled={false}
      includeExcludeEnabled={false}
      virtualSelectionEnabled={false}
      isSelectedForCommit={false}
      lineSelectionEnabled={false}
      selectedLineCount={0}
      isApplyingStage={false}
      inFlightScmOperation={null}
      onStageFile={noop}
      onUnstageFile={noop}
      onApplySelectedLines={noop}
      onClearSelection={noop}
      fileEditorEnabled
    />
  );
}
