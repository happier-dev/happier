import * as React from 'react';
import type { DeploymentEnvironmentReadDetailV1 } from '@happier-dev/deployments';
import { isRecord } from '@happier-dev/protocol/common/records';
import { readDeploymentFailureRecovery } from './deploymentPresentation';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Item } from '@/components/ui/lists/Item';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { t } from '@/text';
import { deploymentControllerActionTarget, type createDeploymentActions } from './deploymentActions';
import { useDeploymentTargetDeclarations } from './DeploymentPlatformTargetSheet';
import { useDeploymentTargetLinkChoices } from './useDeploymentTargetLinkChoices';
import { buildPreviewBranchReadInput, isLinkedPreviewDataTarget, placePreviewDataRow, previewBranchTargets, previewDataRow, readPreviewParent,
  type PreviewBranchTarget, type PreviewParent } from './previewDatabaseBranches';

type Template = NonNullable<NonNullable<DeploymentEnvironmentReadDetailV1['content']>['previewTemplate']>;
type ManagedSelection = Extract<Template['data'][number], { kind: 'managed' }>;
type NameChoice = Readonly<{ field: 'database' | 'role'; value: string }>;
type Inspect = ReturnType<typeof createDeploymentActions>['inspectPlatformTarget'];
type InspectionFailure = Omit<Extract<Awaited<ReturnType<Inspect>>, { ok: false }>, 'ok'>;
type ReadState = Readonly<{ kind: 'loading' | 'empty'; targetLinkId: string }>
  | Readonly<{ kind: 'failed'; targetLinkId: string; failure: InspectionFailure }>
  | Readonly<{ kind: 'ready'; targetLinkId: string; parent: PreviewParent; selection: ManagedSelection }>;

function sameParent(a: PreviewParent['parentBranchRef'], b: PreviewParent['parentBranchRef']): boolean {
  return a.providerProjectId === b.providerProjectId && a.branchId === b.branchId;
}

function sameSelection(previous: ManagedSelection | undefined, next: ManagedSelection): boolean {
  return previous !== undefined && previous.dataTargetLinkId === next.dataTargetLinkId
    && previous.ownership === next.ownership && sameParent(previous.parentBranchRef, next.parentBranchRef)
    && previous.database === next.database && previous.role === next.role;
}

/**
 * Choosing a linked parent records intent only. PR creation owns the later branch mutation. The provider's neutral
 * parent answer names its databases and roles; a choice among them is asked only when there are several.
 */
export function DeploymentPreviewBranchChoice(props: Readonly<{
  detail: DeploymentEnvironmentReadDetailV1;
  lifetime: ServerAccountScopeLifetime;
  inspect: Inspect;
  saving: boolean;
  onSave: (data: Template['data']) => void;
  onPendingChange?: (pending: boolean) => void;
  testID: string;
}>) {
  const { state, retry } = useDeploymentTargetDeclarations(props.lifetime);
  const candidates = React.useMemo(() => state.status === 'ready'
    ? previewBranchTargets(state.declarations, props.detail) : [], [state, props.detail]);
  const [open, setOpen] = React.useState(false);
  const [ownershipOpen, setOwnershipOpen] = React.useState(false);
  const data = props.detail.content?.previewTemplate?.data ?? [];
  const selected = data.find((entry): entry is ManagedSelection => entry.kind === 'managed');
  const selectedLinkId = selected?.dataTargetLinkId ?? null;
  const savedLinkRemoved = selectedLinkId !== null && !props.detail.targetLinks.some(row =>
    row.targetLink.id === selectedLinkId && isLinkedPreviewDataTarget(row));
  // This chooser names each link by its Artifact title, which declarations do not carry.
  const wanted = React.useMemo(() => (open ? candidates : candidates.filter(row => row.targetLink.id === selectedLinkId))
    .map(row => ({ targetLink: row.targetLink })),
    [open, candidates, selectedLinkId]);
  const { choices, retry: retryChoices } = useDeploymentTargetLinkChoices({ lifetime: props.lifetime,
    environmentId: props.detail.environment.id, targets: wanted, presented: state.status === 'ready' });
  const openedById = new Map(choices?.rows.map(row => [row.targetLink.id, row]));
  const targets = candidates.map(candidate => {
    const opened = openedById.get(candidate.targetLink.id);
    return opened ? { ...candidate, ...opened, title: opened.title || candidate.title } : candidate;
  });
  const [read, setRead] = React.useState<ReadState | null>(null);
  const flight = React.useRef<AbortController | null>(null);
  React.useEffect(() => () => flight.current?.abort(), []);
  const selectedId = read?.targetLinkId ?? selectedLinkId;
  // Read completion uses the current template, even if another setting changed while the provider answered.
  const stageSelection = useEventCallback((targetLinkId: string, parent: PreviewParent,
    previous: ManagedSelection | undefined = selected, choice?: NameChoice, ownership?: ManagedSelection['ownership']) => {
    const sameLink = previous?.dataTargetLinkId === targetLinkId ? previous : undefined;
    const same = sameLink && sameParent(sameLink.parentBranchRef, parent.parentBranchRef) ? sameLink : undefined;
    const selection = previewDataRow(parent, { targetLinkId, ownership: ownership ?? sameLink?.ownership ?? 'happierManaged',
      ...(same?.database ? { database: same.database } : {}), ...(same?.role ? { role: same.role } : {}),
      ...(choice ? { [choice.field]: choice.value } : {}) });
    setRead({ kind: 'ready', targetLinkId, parent, selection });
    const complete = (parent.databases.length < 2 || selection.database !== undefined)
      && ((parent.roles?.length ?? 0) < 2 || selection.role !== undefined);
    props.onPendingChange?.(!complete);
    if (complete && !sameSelection(selected, selection) && !(choice && sameSelection(previous, selection))) {
      props.onSave(placePreviewDataRow(data, selected, selection));
    }
  });
  const readBranches = async (target: PreviewBranchTarget) => {
    flight.current?.abort();
    const controller = new AbortController();
    flight.current = controller;
    const targetLinkId = target.targetLink.id;
    props.onPendingChange?.(true);
    const input = buildPreviewBranchReadInput(props.detail, target);
    if (!input) { setRead({ kind: 'failed', targetLinkId, failure: { code: 'credential_unavailable' } }); return false; }
    setRead({ kind: 'loading', targetLinkId });
    let result: Awaited<ReturnType<typeof props.inspect>>;
    try {
      result = await props.inspect(target.actionId, { ...input, previewChoices: true }, {
        signal: controller.signal,
        externalActionTarget: deploymentControllerActionTarget(props.detail.environment.controllerMachineId),
      });
    } catch (error: unknown) {
      if (controller.signal.aborted) return false;
      const code = isRecord(error) && typeof error.code === 'string' ? error.code : 'unknown_error';
      setRead({ kind: 'failed', targetLinkId, failure: { code } });
      return false;
    }
    if (controller.signal.aborted) return false;
    if (!result.ok) { setRead({ kind: 'failed', targetLinkId, failure: result }); return false; }
    const parent = readPreviewParent(result.value);
    if (!parent) { setRead({ kind: 'empty', targetLinkId }); return false; }
    stageSelection(targetLinkId, parent, read?.kind === 'ready' && read.targetLinkId === targetLinkId ? read.selection : undefined);
    return true;
  };
  const target = targets.find(entry => entry.targetLink.id === selectedId);
  const failure: InspectionFailure | null = state.status === 'failed' ? { code: state.code }
    : choices?.kind === 'failed' ? { code: choices.code } : read?.kind === 'failed' ? read.failure : null;
  const failureDetails = failure?.failureCause
    ? { ...(isRecord(failure.details) ? failure.details : {}), failureCause: failure.failureCause }
    : failure?.details;
  const recovery = failure ? readDeploymentFailureRecovery(failure.code, failureDetails) : null;
  const parentGone = recovery?.nextAction.destination === 'previewParent';
  const ready = read?.kind === 'ready' ? read : null;
  const showNames = !parentGone && (ready ? target !== undefined : !savedLinkRemoved);
  const hasAlternativeParent = targets.some(entry => entry.targetLink.id !== selectedId);
  const loading = state.status === 'loading' || choices?.kind === 'loading' || read?.kind === 'loading';
  const ownershipSelection = ready?.selection ?? selected;
  const providerOwnsBranch = ownershipSelection?.ownership === 'providerNative';
  return <>
    <DropdownMenu testID={`${props.testID}.parent`} open={open} onOpenChange={setOpen}
      items={targets.map(entry => ({ id: entry.targetLink.id, title: entry.title,
        disabled: loading || (parentGone && entry.targetLink.id === selectedId) }))}
      selectedId={selectedId} onSelect={(id) => { setOpen(false); const entry = targets.find(value => value.targetLink.id === id);
        if (entry) void readBranches(entry); }}
      // The row says what the choice does; the field holds the parent, and reads in place so nothing moves while it loads.
      itemTrigger={{ title: t('projects.deployments.settingsSections.previewsDataParent'),
        subtitle: savedLinkRemoved ? t('projects.deployments.settingsSections.previewsDataBranchUnavailable')
          : providerOwnsBranch ? undefined : t('projects.deployments.settingsSections.previewsDataParentBody'),
        showSelectedSubtitle: false,
        detailFormatter: () => loading ? t('common.loading')
          : read?.kind === 'ready' ? `${target?.title ?? ''} · ${read.parent.title}`
            : target && selected && selected.dataTargetLinkId === target.targetLink.id && selected.parentBranchRef.displayName
              ? `${target.title} · ${selected.parentBranchRef.displayName}` : target?.title ?? null,
        itemProps: { accessoryLayout: 'adaptive', disabled: props.saving || state.status !== 'ready' || loading } }} />
    {showNames && target?.providerNativePreview && ownershipSelection ? (
      <DropdownMenu testID={`${props.testID}.ownership`} open={ownershipOpen} onOpenChange={setOwnershipOpen}
        items={[
          { id: 'happierManaged', title: t('projects.deployments.settingsSections.previewsDataOwnerHappier') },
          { id: 'providerNative', title: t('projects.deployments.settingsSections.previewsDataOwnerProvider') },
        ]} selectedId={ownershipSelection.ownership}
        onSelect={id => {
          setOwnershipOpen(false);
          if (id !== 'happierManaged' && id !== 'providerNative' || id === ownershipSelection.ownership) return;
          if (ready) stageSelection(ready.targetLinkId, ready.parent, ready.selection, undefined, id);
          else props.onSave(placePreviewDataRow(data, selected, { ...ownershipSelection, ownership: id }));
        }}
        itemTrigger={{ title: t('projects.deployments.settingsSections.previewsDataOwner'),
          subtitle: providerOwnsBranch ? t('projects.deployments.settingsSections.previewsDataOwnerProviderBody') : undefined,
          itemProps: { accessoryLayout: 'adaptive', disabled: props.saving || loading, subtitleLines: 0 } }} />
    ) : null}
    {showNames && (['database', 'role'] as const).map(field => {
      const options = (field === 'database' ? ready?.parent.databases : ready?.parent.roles) ?? [];
      const value = (ready ? ready.selection[field] : selected?.[field]) ?? null;
      if (options.length < 2 && value === null) return null;
      return (
        <PreviewNameChoice key={field} testID={`${props.testID}.${field}`} options={options} value={value}
          title={t(field === 'database' ? 'projects.deployments.settingsSections.previewsDataDatabase'
            : 'projects.deployments.settingsSections.previewsDataRole')}
          subtitle={t(field === 'database' ? 'projects.deployments.settingsSections.previewsDataDatabaseBody'
            : 'projects.deployments.settingsSections.previewsDataRoleBody')}
          disabled={props.saving || loading || !target}
          onOpen={() => ready ? Promise.resolve(true) : target ? readBranches(target) : Promise.resolve(false)}
          onChoose={value => { if (ready) stageSelection(ready.targetLinkId, ready.parent, ready.selection, { field, value }); }} />
      );
    })}
    {failure ? (
      <SurfaceStateCard testID={`${props.testID}.failed`} size="line" kind="error"
        title={t(parentGone ? 'projects.deployments.settingsSections.previewsDataParentGone' : 'projects.deployments.platformLink.refused')}
        reason={recovery?.remedy}
        diagnosticCode={failure.code}
        action={parentGone
          ? (hasAlternativeParent ? { label: recovery.nextAction.label, onPress: () => setOpen(true) } : undefined)
          : { label: t('common.retry'), onPress: () => {
          if (state.status === 'failed') retry();
          else if (choices?.kind === 'failed') retryChoices();
          else if (target) void readBranches(target);
        } }} />
    ) : read?.kind === 'empty' || (state.status === 'ready' && choices?.kind === 'ready' && targets.length === 0) ? (
      <Item testID={`${props.testID}.empty`} title={t('projects.deployments.settingsSections.previewsDataUnavailable')} mode="info" />
    ) : null}
  </>;
}

/** A database or role on the linked parent, asked only when the provider names several. */
function PreviewNameChoice(props: Readonly<{ testID: string; title: string; subtitle: string; options: readonly string[];
  value: string | null; disabled: boolean; onOpen: () => Promise<boolean>; onChoose: (value: string) => void }>) {
  const [open, setOpen] = React.useState(false);
  return (
    <DropdownMenu testID={props.testID} open={open}
      onOpenChange={async next => { if (!next || await props.onOpen()) setOpen(next); }}
      items={props.options.map(name => ({ id: name, title: name }))} selectedId={props.value}
      onSelect={id => { setOpen(false); props.onChoose(id); }}
      itemTrigger={{ title: props.title, subtitle: props.subtitle, showSelectedSubtitle: false,
        detailFormatter: item => item?.title ?? props.value,
        itemProps: { accessoryLayout: 'adaptive', disabled: props.disabled } }} />
  );
}
