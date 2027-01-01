/**
 * A Project's Design tab: the design system its sessions inherit, its default breakpoints (work → Project → Account →
 * Happier) and the design works linked to it. Each fact is read from its owner once on open — the Project Source
 * (`projects.sources.read`), the Account preference (`settings/read`), the design system Artifact and the Project's
 * Work listing — and every change goes to that owner's Action. Opening a Work, the Soul preview or a system flow
 * hands off to the hosted Studio through `openSurface`, carrying this Project's facts.
 */
import { mergeAbortSignals } from '@happier-dev/plugin-sdk/async';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Button,
  EmptyState,
  ErrorState,
  Icon,
  Item,
  ItemGroup,
  LoadingState,
  Row,
  ScrollArea,
  Stack,
  Text,
  TextField,
  Toggle,
  defineUiSurface,
  usePluginTheme,
  useSurfaceContext,
} from '@happier-dev/plugin-ui';
import { usePluginUiDataClientOrNull } from '@happier-dev/plugin-ui/data';
import {
  PROJECT_SOURCE_READ_ACTION_ID_V1,
  PROJECT_SOURCE_UPDATE_ACTION_ID_V1,
  readProjectDesignSystemAttachmentV1,
  type ProjectSourceV1,
} from '@happier-dev/plugin-sdk/actions';
import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import type {
  PluginUiHostApi,
  RenderSurface,
  SurfaceContext,
} from '@happier-dev/plugin-sdk/ui';

import { DESIGN_ACTION_IDS } from '../../actions/designActionIds.js';
import type { DesignBlockV1 } from '../../artifacts/designSystemV1.js';
import { DesignEvidenceV1Schema } from '../../sources/designEvidenceV1.js';
import { DesignPreferencesSchema } from '../../actions/designWorkBreakpoints.js';
import {
  listDesignArtifacts,
  readDesignSystemDocument,
} from '../designArtifactReads.js';
import { designProjectLabel } from '../designProjects.js';
import {
  designStudioProjectPath,
  designStudioRepoWorkPath,
  designStudioSystemPath,
  type PublishedDesignSystemScope,
  designStudioWorkPath,
  designStudioProjectCheckoutAddress,
  openDesignStudio,
  type DesignProjectSystemFlow,
  type DesignStudioLaunch,
  type DesignStudioProject,
} from '../designStudioRoutes.js';
import {
  breakpointLevelNote,
  resolveBreakpointView,
  savedDesignSystemOutcome,
} from '../systems/designSystemsModel.js';
import {
  designCount,
  designDateLabel,
  readDesignCatalogPage,
  type DesignCatalogRow,
} from './designCatalog.js';
import {
  DesignDeviceGlyph,
  DesignSystemSpecimen,
  DesignWorkCoverView,
  designSystemFace,
  DesignCoverInView,
  useDesignCover,
  useDesignCovers,
  type DesignCover,
  type DesignCovers,
  type DesignSystemFace,
} from './DesignSpecimenCards.js';
import {
  createAndOpenDesignWork,
  type CreatedDesignWork,
  designExecute,
  errorText,
  type DesignCreateWorkOptions,
} from './designNativeActions.js';
import { DesignCreateWorkSheet } from './DesignCreateWorkSheet.js';
import { useReadOnReturn } from './useReadOnReturn.js';
import { ProjectDesignGroup } from './ProjectDesignGroup.js';
import { ProjectDesignComponents } from './ProjectDesignComponents.js';
import { ProjectRepositoryDesigns } from './ProjectRepositoryDesigns.js';
import { ProjectSharedFoldersSection } from './ProjectSharedFoldersSection.js';
import { say, setDesignTranslations } from '../designText.js';

type Preferences = Readonly<{
  breakpoints?: readonly number[];
  alwaysIncludePersonalBreakpoints?: boolean;
}>;
type SystemCard = Readonly<{
  artifactId: string;
  scope: PublishedDesignSystemScope;
  title: string;
  provenance: string;
  face: DesignSystemFace;
  blocks: readonly DesignBlockV1[];
  componentModes: DesignSystemFace['modes'];
  /** The checkout revision a repo-made system was extracted at; absent when no source is the Project's repo. */
  repoRevision?: string;
}>;
type RefreshState = Readonly<
  | { state: 'idle' }
  | { state: 'reading' }
  | { state: 'current' }
  | { state: 'failed'; message: string }
>;
type SystemState = Readonly<
  | { state: 'loading' }
  | { state: 'none' }
  | { state: 'ready'; card: SystemCard }
  | { state: 'failed'; message: string }
>;
type WorksState = Readonly<{
  rows: readonly DesignCatalogRow[];
  cursor?: string;
  state: 'loading' | 'ready' | 'failed';
  message?: string;
}>;

type ProjectTarget = Extract<SurfaceContext['target'], { kind: 'project' }>;

function systemAttachmentChanged(previous: ProjectSourceV1, current: ProjectSourceV1) {
  const before = readProjectDesignSystemAttachmentV1(previous);
  const after = readProjectDesignSystemAttachmentV1(current);
  return previous.id !== current.id || before?.ref.artifactId !== after?.ref.artifactId
    || before?.ref.serverId !== after?.ref.serverId || before?.revision.kind !== after?.revision.kind
    || before?.revision.bodyVersion !== after?.revision.bodyVersion;
}

/** This tab's Project as the Studio needs it; the name is the Project's short label, never a key or a path. */
export function designStudioProjectOf(
  target: ProjectTarget,
  serverId: string | undefined,
): DesignStudioProject {
  const source =
    target.source?.serverId === serverId ? target.source?.source : undefined;
  const label =
    target.source?.source.name ??
    target.repository?.repository.split('/').at(-1) ??
    target.checkout?.rootPath;
  return {
    projectKey: target.projectKey,
    name: label ? designProjectLabel(label) : 'This Project',
    ...(source ? { sourceId: source.id, ...(source.owner?.kind === 'team' ? { team: true as const } : {}) } : {}),
    ...(target.checkout
      ? {
          checkout: {
            serverId: target.checkout.serverId,
            workspaceId: target.checkout.id,
            machineId: target.checkout.machineId,
            rootPath: target.checkout.rootPath,
            ...(target.checkoutMachineName ? { machineName: target.checkoutMachineName } : {}),
          },
        }
      : {}),
  };
}

function provenanceOf(
  system: Parameters<typeof savedDesignSystemOutcome>[0],
  projectName: string,
) {
  const references = savedDesignSystemOutcome(system, projectName).references;
  return references.length > 1
    ? say('plugins.design.ui.blendedFromReferences', 'Blended from {count} references', { count: references.length })
    : say('plugins.design.ui.extractedFrom2', 'Extracted from {source}', { source: references[0]?.name ?? say('plugins.design.ui.oneSource', 'one source') });
}

/** The revision this Project's checkout had when the system was extracted from it (`workspace:<server>/<workspace>`). */
function repoRevisionOf(
  provenance: readonly Readonly<{ source: string; revision: string }>[],
  checkout: DesignStudioProject['checkout'],
) {
  const locator = checkout && `workspace:${checkout.serverId}/${checkout.workspaceId}`;
  const entry = locator ? provenance.find(({ source }) => source === locator) : undefined;
  return entry ? { repoRevision: entry.revision } : {};
}

function SystemSection({
  system,
  project,
  hasRepo,
  refresh,
  onFlow,
  onPreview,
  onRefresh,
  onRetry,
}: Readonly<{
  system: SystemState;
  project: DesignStudioProject;
  hasRepo: boolean;
  refresh: RefreshState;
  onFlow(flow: DesignProjectSystemFlow): void;
  onPreview(card: SystemCard): void;
  onRefresh(card: SystemCard): void;
  onRetry(): void;
}>) {
  // An attached system's card owns its source actions; only an absent system can be first-added from the registry.
  const actions =
    system.state === 'none' ? (
      <Button
        title={say('plugins.design.ui.addFromRegistry', 'Add from registry')}
        variant="secondary"
        size="small"
        onPress={() => onFlow('registry-add')}
        testID="design.project.registryAdd"
      />
    ) : system.state === 'failed' ? (
      <Button
        title={say('plugins.design.ui.change', 'Change')}
        variant="secondary"
        size="small"
        onPress={() => onFlow('registry')}
        testID="design.project.change"
      />
    ) : undefined;
  let body;
  if (system.state === 'loading')
    body = <LoadingState title={say('plugins.design.ui.loadingTheDesignSystem', 'Loading the design system')} layout="line" />;
  else if (system.state === 'failed')
    body = (
      <ErrorState
        layout="line"
        title={say('plugins.design.ui.theDesignSystemCouldNotBeOpened', 'The design system could not be opened')}
        description={system.message}
        onRetry={onRetry}
      />
    );
  else if (system.state === 'none') {
    body = (
      <EmptyState
        icon="edit"
        title={say('plugins.design.ui.giveAgentsInASense', 'Give agents in {name} a sense of taste', { name: project.name })}
        description={say('plugins.design.ui.aDesignSystemTellsEvery', 'A design system tells every session how this product should look: colours, type, spacing and the things it never does.')}
        action={
          <Button
            title={hasRepo ? say('plugins.design.ui.extractFromRepo', 'Extract from repo') : say('plugins.design.ui.newDesignSystem', 'New design system')}
            variant="primary"
            onPress={() => onFlow(hasRepo ? 'create-repo' : 'create')}
            testID="design.project.new"
          />
        }
        {...(hasRepo
          ? {
              secondaryAction: (
                <Button
                  title={say('plugins.design.ui.otherSources', 'Other sources')}
                  variant="plain"
                  onPress={() => onFlow('create')}
                />
              ),
            }
          : {})}
      />
    );
  } else {
    const { card } = system;
    const refreshable = hasRepo && card.repoRevision !== undefined;
    const refreshNote =
      refresh.state === 'current'
        ? { tone: 'secondary' as const, text: say('plugins.design.ui.alreadyMatchesTheRepo', 'Already matches the repo.') }
        : refresh.state === 'reading'
          ? { tone: 'secondary' as const, text: say('plugins.design.ui.reading2', 'Reading {name}', { name: project.name }) }
          : refresh.state === 'failed'
            ? { tone: 'danger' as const, text: refresh.message }
            : null;
    body = (
      <Item
        title={card.title}
        subtitle={`${card.provenance} · ${designCount(card.face.tokenCount, 'token')}`}
        icon={<DesignSystemSpecimen face={card.face} layout="mini" testID="design.project.specimen" />}
        testID="design.project.system"
        accessoryWraps
        accessoryOutsidePressable
        accessory={
          <Row gap="xsmall" align="center" wrap>
            <Button
              title={say('plugins.design.ui.openPreview', 'Open preview')}
              variant="secondary"
              size="small"
              icon={<Icon name="preview" size="small" />}
              onPress={() => onPreview(card)}
              testID="design.project.preview"
            />
            {refreshable ? (
              <Button
                title={say('plugins.design.ui.refreshFromRepo', 'Refresh from repo')}
                variant="plain"
                size="small"
                icon={<Icon name="refresh" size="small" />}
                busy={refresh.state === 'reading'}
                disabled={refresh.state === 'reading'}
                onPress={() => onRefresh(card)}
                testID="design.project.refresh"
              />
            ) : null}
            <Button
              title={say('plugins.design.ui.change', 'Change')}
              variant="plain"
              size="small"
              onPress={() => onFlow('registry')}
              testID="design.project.change"
            />
          </Row>
        }
        secondaryActions={[{ id: 'reextract', label: say('plugins.design.ui.reExtract', 'Re-extract') }]}
        onSecondaryAction={() => onFlow(hasRepo ? 'create-repo' : 'create')}
      >
        {refreshNote ? (
          <Text variant="meta" tone={refreshNote.tone} value={refreshNote.text} testID="design.project.refresh.note" />
        ) : null}
      </Item>
    );
  }
  return (
    <ItemGroup
      title={say('plugins.design.ui.designSystem', 'Design system')}
      description={say('plugins.design.ui.howProjectLooks', 'How {name} looks. Every session here builds UI with it.', { name: project.name })}
      {...(actions ? { action: actions } : {})}
    >
      {body}
    </ItemGroup>
  );
}

function BreakpointsSection({
  project,
  preferences,
  canEdit,
  saving,
  message,
  onUndo,
  onChange,
  onAlwaysInclude,
}: Readonly<{
  project: readonly number[] | undefined;
  preferences: Preferences;
  canEdit: boolean;
  saving: boolean;
  message?: string;
  onUndo?: () => void;
  onChange(next: readonly number[]): void;
  onAlwaysInclude(next: boolean): void;
}>) {
  const theme = usePluginTheme();
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState('');
  const view = resolveBreakpointView({
    project: project ? [...project] : undefined,
    account: preferences.breakpoints ? [...preferences.breakpoints] : undefined,
    alwaysIncludePersonal: preferences.alwaysIncludePersonalBreakpoints,
  });
  const projectWidths = view.chips
    .filter((chip) => !chip.personal)
    .map((chip) => chip.width);
  const personal =
    preferences.breakpoints?.filter(
      (width) => !projectWidths.includes(width),
    ) ?? [];
  const add = () => {
    const width = Number(draft);
    if (Number.isInteger(width) && width > 0)
      onChange([...new Set([...projectWidths, width])].sort((a, b) => b - a));
    setDraft('');
    setAdding(false);
  };
  const tile = { minHeight: 52, paddingHorizontal: 12, borderRadius: 14, borderWidth: 1, borderColor: theme.colors.border } as const;
  const everyDesign = say('plugins.design.ui.widthsEveryNewDesign', 'The widths every new design here starts with.');
  return (
    <ItemGroup
      surface="none"
      title={say('plugins.design.ui.defaultBreakpoints', 'Default breakpoints')}
      description={view.level === 'project' ? everyDesign : `${everyDesign} ${breakpointLevelNote(view.level)}`}
    >
      <Row gap="small" align="center" wrap>
        {view.chips.map((chip) => (
          <Row key={`${chip.width}-${chip.personal}`} gap="small" align="center" style={tile}>
            <DesignDeviceGlyph device={chip.device} testID={`design.project.breakpoint.${chip.width}`} />
            <Stack gap="none" style={{ minWidth: 64 }}>
              <Text variant="label" emphasis="semiBold" value={`${chip.width}`} />
              <Text variant="meta" tone="secondary"
                value={chip.personal ? say('plugins.design.ui.yours2', '{label} · yours', { label: chip.label }) : chip.label} />
            </Stack>
            {canEdit && !chip.personal && projectWidths.length > 1 ? (
              <Button
                accessibilityLabel={say('plugins.design.ui.remove3', 'Remove {width}', { width: chip.width })}
                variant="plain"
                size="small"
                disabled={saving}
                icon={<Icon name="close" size="small" />}
                onPress={() => onChange(projectWidths.filter((width) => width !== chip.width))}
              />
            ) : null}
          </Row>
        ))}
        {!canEdit ? null : adding ? (
          <Row gap="small" align="center">
            <Stack style={{ width: 120 }}>
              <TextField
                presentation="field"
                label={say('plugins.design.ui.widthInPixels', 'Width in pixels')}
                placeholder={say('plugins.design.ui.width', 'Width')}
                keyboardType="numeric"
                value={draft}
                onChange={(value) => setDraft(value.replace(/[^0-9]/gu, ''))}
                testID="design.project.breakpoint.width"
              />
            </Stack>
            <Button
              title={say('plugins.design.ui.add', 'Add')}
              variant="primary"
              size="small"
              disabled={!draft || saving}
              onPress={add}
              testID="design.project.breakpoint.add"
            />
            <Button
              title={say('plugins.design.ui.cancel', 'Cancel')}
              variant="plain"
              size="small"
              onPress={() => {
                setDraft('');
                setAdding(false);
              }}
            />
          </Row>
        ) : (
          <Row align="center" style={{ ...tile, borderStyle: 'dashed', paddingHorizontal: 4 }}>
            <Button
              title={say('plugins.design.ui.addAWidth', 'Add a width')}
              variant="plain"
              size="small"
              icon={<Icon name="add" size="small" />}
              onPress={() => setAdding(true)}
              testID="design.project.breakpoint.open"
            />
          </Row>
        )}
      </Row>
      {personal.length ? (
        <Item
          title={say('plugins.design.ui.alwaysIncludeMyPersonalBreakpoints', 'Always include my personal breakpoints')}
          subtitle={say('plugins.design.ui.yoursChangeInSettings', 'Yours: {join}. Change them in Design settings.', { join: personal.join(', ') })}
          accessory={
            <Toggle
              label={say('plugins.design.ui.alwaysIncludeMyPersonalBreakpoints', 'Always include my personal breakpoints')}
              value={preferences.alwaysIncludePersonalBreakpoints === true}
              onChange={onAlwaysInclude}
              testID="design.project.breakpoint.include"
            />
          }
        />
      ) : null}
      {message ? (
        <Item
          title={message}
          tone="danger"
          testID="design.project.breakpoint.message"
        />
      ) : null}
      {onUndo ? (
        <Item
          title={say('plugins.design.ui.projectBreakpointsSaved', 'Project breakpoints saved')}
          accessory={
            <Button title={say('plugins.design.ui.undo', 'Undo')} variant="plain" size="small" disabled={saving} onPress={onUndo} />
          }
        />
      ) : null}
    </ItemGroup>
  );
}

/** A linked Work's row mark: its cover at row size, or the Work glyph while the cover is read (or cannot be drawn). */
function WorkMark(props: Readonly<{ row: DesignCatalogRow; cover: DesignCover | undefined; covers: DesignCovers }>) {
  if (!props.cover)
    return (
      <Stack>
        <Icon name="edit" />
        <DesignCoverInView row={props.row} covers={props.covers} />
      </Stack>
    );
  if (props.cover.kind !== 'work') return <Icon name="edit" />;
  return (
    <Stack style={{ width: 56, height: 40, borderRadius: 6, overflow: 'hidden' }}>
      <DesignWorkCoverView cover={props.cover.cover} aspect={1.4} size="mini" testID={`design.project.work.${props.row.id}.cover`} />
    </Stack>
  );
}

/** One linked Work; its cover redraws this row only. */
function WorkItem(props: Readonly<{ row: DesignCatalogRow; covers: DesignCovers; divided: boolean; onOpen(id: string): void }>) {
  const { row, covers } = props;
  const cover = useDesignCover(covers, row);
  return (
    <Item
      title={row.title}
      subtitle={[
        say('plugins.design.ui.canvas', 'Canvas'),
        cover?.kind === 'work' ? designCount(cover.cover.frameCount, 'frame') : null,
        designDateLabel(row.updatedAt),
      ]
        .filter(Boolean)
        .join(' · ')}
      icon={<WorkMark row={row} cover={cover} covers={covers} />}
      showDivider={props.divided}
      showChevron
      onPress={() => props.onOpen(row.id)}
      testID={`design.project.work.${row.id}`}
    />
  );
}

function WorksSection({
  works,
  covers,
  busy,
  onOpen,
  onCreate,
  onMore,
  onRetry,
  repository,
}: Readonly<{
  works: WorksState;
  covers: DesignCovers;
  busy: boolean;
  onOpen(id: string): void;
  onCreate(): void;
  onMore(): void;
  onRetry(): void;
  /** The checkout's own designs, listed before the Account's. */
  repository: ReactNode;
}>) {
  return (
    <ItemGroup
      surface="none"
      title={say('plugins.design.ui.linkedDesignWorks', 'Linked design works')}
      description={say('plugins.design.ui.madeForThisProjectIn', 'Made for this Project in Design.')}
      action={
        <Button
          title={say('plugins.design.ui.newWork', 'New work')}
          variant="secondary"
          size="small"
          icon={<Icon name="add" size="small" />}
          busy={busy}
          disabled={busy}
          onPress={onCreate}
          testID="design.project.newWork"
        />
      }
    >
      {repository}
      <ProjectDesignGroup
        title={say('plugins.design.ui.accountWorks', 'Account Works')}
        {...(works.state === 'ready' && !works.cursor && works.rows.length ? { count: works.rows.length } : {})}
      >
        {works.rows.map((row, index) => (
          <WorkItem key={row.id} row={row} covers={covers} divided={index < works.rows.length - 1} onOpen={onOpen} />
        ))}
        {works.state === 'ready' && !works.rows.length ? (
          <EmptyState
            layout="line"
            title={say('plugins.design.ui.noWorksYet', 'No works yet')}
            description={say('plugins.design.ui.canvasesAndScreensYouMake', 'Canvases and screens you make for this Project appear here.')}
          />
        ) : null}
        {works.state === 'loading' && !works.rows.length ? (
          <LoadingState title={say('plugins.design.ui.loadingDesignWorks', 'Loading design works')} layout="line" />
        ) : null}
        {works.state === 'failed' ? (
          <ErrorState
            layout="line"
            title={say('plugins.design.ui.designWorksCouldNotBe', 'Design works could not be listed')}
            description={works.message}
            onRetry={onRetry}
          />
        ) : null}
        {works.cursor && works.state === 'ready' ? (
          <Item
            title={say('plugins.design.ui.showMore', 'Show more')}
            showChevron
            onPress={onMore}
            testID="design.project.more"
          />
        ) : null}
      </ProjectDesignGroup>
    </ItemGroup>
  );
}

export function ProjectDesignPage({
  hostApi,
  target,
}: Readonly<{ hostApi: PluginUiHostApi; target: ProjectTarget }>) {
  const accountScope = useSurfaceContext().accountScope;
  const artifactBinary = usePluginUiDataClientOrNull()?.artifactBinary;
  const serverId = accountScope?.serverId;
  const execute = useMemo(() => designExecute(hostApi), [hostApi]);
  const project = useMemo(
    () => designStudioProjectOf(target, serverId),
    [target, serverId],
  );
  const launch: DesignStudioLaunch = useMemo(() => ({ project }), [project]);
  const [source, setSource] = useState<ProjectSourceV1 | undefined>(
    target.source?.serverId === serverId ? target.source?.source : undefined,
  );
  const shownSource = useRef(source);
  const [canManage, setCanManage] = useState(false);
  const [preferences, setPreferences] = useState<Preferences>({});
  const [breakpointMessage, setBreakpointMessage] = useState<string>();
  const [savingBreakpoints, setSavingBreakpoints] = useState(false);
  const [breakpointUndo, setBreakpointUndo] = useState<readonly number[] | null>();
  const [system, setSystem] = useState<SystemState>({ state: 'loading' });
  const systemRead = useRef<AbortController | null>(null);
  const worksRead = useRef<AbortController | null>(null);
  const [works, setWorks] = useState<WorksState>({
    rows: [],
    state: 'loading',
  });
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ message: string; retry?: () => void }>();
  const [createWorkOpen, setCreateWorkOpen] = useState(false);
  const [refresh, setRefresh] = useState<RefreshState>({ state: 'idle' });
  const covers = useDesignCovers(hostApi, works.rows);

  const loadWorks = useCallback(
    async (after?: string, lifetime?: AbortSignal) => {
      worksRead.current?.abort();
      const request = new AbortController();
      worksRead.current = request;
      const { signal, dispose } = mergeAbortSignals([request.signal, lifetime]);
      setWorks((current) => ({
        ...current,
        state: 'loading',
        message: undefined,
      }));
      try {
        const result = await listDesignArtifacts(
          execute,
          DESIGN_WORK_ARTIFACT_KIND_V1,
          {
            projectKey: project.projectKey,
            includeBinaryBodyPresence: true,
            ...(after ? { cursor: after } : {}),
          },
          { signal },
        );
        if (signal.aborted) return;
        const page = readDesignCatalogPage(
          'work',
          result,
          say('plugins.design.ui.designWorkCouldNotBeListed', 'Design work could not be listed.'),
        );
        setWorks((current) => ({
          rows: after ? [...current.rows, ...page.rows] : page.rows,
          state: 'ready',
          ...(page.cursor ? { cursor: page.cursor } : {}),
        }));
      } catch (error) {
        if (signal.aborted) return;
        const message = await errorText(hostApi, error, say('plugins.design.ui.designWorkCouldNotBeListed', 'Design work could not be listed.'), signal);
        if (!signal.aborted) setWorks((current) => ({ ...current, state: 'failed', message }));
      } finally {
        dispose();
      }
    },
    [execute, hostApi, project.projectKey],
  );

  const loadSystem = useCallback(
    async (current: ProjectSourceV1 | undefined, options?: {
      sourceReady?: Promise<void>;
      retained?: { card: SystemCard; signal: AbortSignal };
    }) => {
      const { sourceReady, retained } = options ?? {};
      const attachment = readProjectDesignSystemAttachmentV1(current);
      if (retained && (retained.card.scope.projectSourceId !== current?.id ||
        retained.card.artifactId !== attachment?.ref.artifactId ||
        retained.card.scope.revision.bodyVersion !== attachment?.revision.bodyVersion)) return;
      systemRead.current?.abort();
      if (!current || !attachment) {
        setSystem({ state: 'none' });
        return;
      }
      const request = new AbortController();
      systemRead.current = request;
      const { signal, dispose } = mergeAbortSignals([request.signal, retained?.signal]);
      if (!retained) setSystem({ state: 'loading' });
      const scope = {
        projectSourceId: current.id,
        revision: { bodyVersion: attachment.revision.bodyVersion },
      };
      try {
        const library = await readDesignSystemDocument(
          execute, artifactBinary, attachment.ref.artifactId, { projectSourceId: current.id }, { signal },
        );
        const libraryFields = {
          blocks: library.system.blocks ?? [],
          ...repoRevisionOf(library.system.provenance, project.checkout),
        };
        if (retained) {
          const { repoRevision: _previousRepoRevision, ...publishedFields } = retained.card;
          if (!signal.aborted) setSystem({
            state: 'ready',
            card: { ...publishedFields, ...libraryFields, componentModes: designSystemFace(library.system).modes },
          });
          return;
        }
        const published = library.revision.bodyVersion === scope.revision.bodyVersion
          ? library
          : await readDesignSystemDocument(execute, artifactBinary, attachment.ref.artifactId, scope, { signal });
        const face = designSystemFace(published.system);
        if (sourceReady) await sourceReady;
        if (signal.aborted) return;
        setSystem({
          state: 'ready',
          card: {
            artifactId: attachment.ref.artifactId,
            scope,
            title: published.title,
            provenance: provenanceOf(published.system, project.name),
            face,
            ...libraryFields,
            componentModes: published === library ? face.modes : designSystemFace(library.system).modes,
          },
        });
      } catch (error) {
        if (retained) return;
        if (sourceReady) await sourceReady;
        const message = await errorText(hostApi, error, say('plugins.design.ui.theDesignSystemCouldNot', 'The design system could not be opened.'), signal);
        if (signal.aborted) return;
        setSystem({ state: 'failed', message });
      } finally {
        dispose();
      }
    },
    [execute, artifactBinary, project.name, project.checkout, hostApi],
  );

  /** Shows the newest Project Source: this page's own read, its own change, or one the App was told about. */
  const showSource = useCallback((next: ProjectSourceV1) => {
    const shown = shownSource.current;
    if (shown?.id === next.id && next.revision < shown.revision) return;
    shownSource.current = next;
    setSource(next);
    if (shown && !systemAttachmentChanged(shown, next)) return;
    setRefresh({ state: 'idle' });
    void loadSystem(next);
  }, [loadSystem]);
  const pushedSource = target.source?.serverId === serverId ? target.source?.source : undefined;
  useEffect(() => {
    if (pushedSource && pushedSource !== shownSource.current) showSource(pushedSource);
  }, [pushedSource, showSource]);

  useEffect(() => {
    const lifetime = new AbortController();
    const loadSource = async () => {
      if (!source) return;
      const read = (await hostApi.executeAction(
        PROJECT_SOURCE_READ_ACTION_ID_V1,
        { serverId: serverId ?? '', sourceId: source.id },
        { signal: lifetime.signal },
      )) as {
        ok?: boolean;
        source?: ProjectSourceV1;
        canManage?: boolean;
      } | null;
      if (lifetime.signal.aborted) return;
      setCanManage(read?.ok === true && read.canManage === true);
      if (read?.ok && read.source) showSource(read.source);
    };
    void hostApi.executeAction(DESIGN_ACTION_IDS.settings, {}).then(
      (result) => {
        const parsed = DesignPreferencesSchema.safeParse(
          (result as { preferences?: unknown } | null)?.preferences,
        );
        if (parsed.success) setPreferences(parsed.data);
      },
      () => undefined,
    );
    void loadWorks();
    // Read the addressed System while the Project loads, then publish only its current attachment.
    const sourceReady = loadSource().catch(() => undefined);
    void loadSystem(source, { sourceReady });
    return () => {
      lifetime.abort();
      systemRead.current?.abort();
      worksRead.current?.abort();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- one read per fact when the tab opens
  useReadOnReturn((signal) => {
    void loadWorks(undefined, signal);
    if (system.state === 'ready') void loadSystem(shownSource.current, { retained: { card: system.card, signal } });
  });

  const updateProjectBreakpoints = async (next: readonly number[] | null, undo = false) => {
    if (!source || savingBreakpoints) return;
    setSavingBreakpoints(true);
    setBreakpointMessage(undefined);
    try {
      const result = await hostApi.executeAction(
        PROJECT_SOURCE_UPDATE_ACTION_ID_V1,
        {
          serverId: serverId ?? '',
          sourceId: source.id,
          expectedRevision: source.revision,
          patch: { designBreakpoints: next === null ? null : [...next] },
        },
      );
      if (!result.ok) {
        if (result.error === 'source_conflict') {
          setBreakpointUndo(undefined);
          if (result.current) {
            showSource(result.current);
            setBreakpointMessage(say('plugins.design.ui.thisProjectChangedReviewIts', 'This Project changed. Review its current breakpoints before editing again.'));
          } else {
            setBreakpointMessage(say('plugins.design.ui.thisProjectChangedReloadThe', 'This Project changed. Reload the page to edit its breakpoints.'));
          }
          return;
        }
        const unavailable = say('plugins.design.ui.thisProjectIsUnavailable', 'This Project is unavailable.');
        const notSaved = say('plugins.design.ui.theBreakpointsCouldNotBe', 'The breakpoints could not be saved.');
        const messages = {
          source_access_denied: say('plugins.design.ui.youNoLongerHavePermission', 'You no longer have permission to change these Project breakpoints.'),
          source_backend_unavailable: say('plugins.design.ui.thisProjectCouldNotBe', 'This Project could not be reached. Try again when its Home is available.'),
          team_authentication_required: say('plugins.design.ui.thisProjectsTeamNeedsYou', 'This Project’s Team needs you signed in with its sign-in method. Sign in on this device, then open it again.'),
          source_unavailable: unavailable,
          // Only moving a Project answers these; saving its breakpoints does not.
          source_move_computers_unavailable: unavailable,
          source_move_documents_unavailable: unavailable,
          source_move_secrets_unavailable: unavailable,
          // A Project's work settings answer these; its breakpoints are saved without them.
          setting_declaration_unavailable: notSaved,
          setting_target_mismatch: notSaved,
          invalid_setting_value: notSaved,
          source_invalid: say('plugins.design.ui.theseBreakpointsCouldNotBe', 'These breakpoints could not be saved because the Project Source is invalid.'),
          artifact_unavailable: say('plugins.design.ui.theAttachedDesignSystemIs', 'The attached Design system is unavailable.'),
          artifact_wrong_kind: say('plugins.design.ui.theProjectAttachmentIsNo', 'The Project attachment is no longer a Design system.'),
          managed_default_machine_not_member_usable: say('plugins.design.ui.theProjectsDefaultMachineIs', 'The Project’s default Machine is unavailable to its members.'),
        } satisfies Record<typeof result.error, string>;
        if (result.error === 'source_access_denied') {
          setCanManage(false);
          setBreakpointUndo(undefined);
        }
        setBreakpointMessage(messages[result.error]);
        return;
      }
      showSource(result.source);
      setBreakpointUndo(undo ? undefined : source.designBreakpoints ?? null);
    } catch (error) {
      setBreakpointMessage(
        await errorText(hostApi, error, say('plugins.design.ui.theBreakpointsCouldNotBe', 'The breakpoints could not be saved.')),
      );
    } finally {
      setSavingBreakpoints(false);
    }
  };
  const setAlwaysInclude = async (next: boolean) => {
    const previous = preferences;
    setPreferences({ ...previous, alwaysIncludePersonalBreakpoints: next });
    setBreakpointMessage(undefined);
    try {
      const result = await hostApi.executeAction(
        DESIGN_ACTION_IDS.updateSettings,
        { alwaysIncludePersonalBreakpoints: next },
      );
      const parsed = DesignPreferencesSchema.safeParse(
        (result as { preferences?: unknown } | null)?.preferences,
      );
      if (parsed.success) setPreferences(parsed.data);
    } catch (error) {
      setPreferences(previous);
      setBreakpointMessage(
        await errorText(hostApi, error, say('plugins.design.ui.yourDesignPreferencesCouldNot', 'Your Design preferences could not be saved.')),
      );
    }
  };

  const go = useCallback((subPath: string, launchOverride: DesignStudioLaunch = launch) => {
    setNotice(undefined);
    void openDesignStudio(hostApi, subPath, launchOverride).catch(async (error) =>
      setNotice({ message: await errorText(hostApi, error, say('plugins.design.ui.designCouldNotBeOpened', 'Design could not be opened.')) }),
    );
  }, [hostApi, launch]);
  const openRepoWork = useCallback((ref: Parameters<typeof designStudioRepoWorkPath>[0]) => {
    go(designStudioRepoWorkPath(ref));
  }, [go]);
  // One read of the checkout through `sources/extract`: unchanged says so here; changed carries the validated evidence
  // into Studio's repo flow so Studio blends and previews without extracting the checkout a second time.
  const refreshFromRepo = async (card: SystemCard) => {
    const checkout = designStudioProjectCheckoutAddress(project);
    if (!checkout || refresh.state === 'reading') return;
    setRefresh({ state: 'reading' });
    try {
      const result = (await hostApi.executeAction(DESIGN_ACTION_IDS.extract, {
        kind: 'repo',
        checkout,
      })) as { evidence?: { revision?: unknown } } | null;
      const revision = result?.evidence?.revision;
      if (typeof revision !== 'string') throw new Error(say('plugins.design.ui.theRepoCouldNotBe', 'The repo could not be read.'));
      if (revision === card.repoRevision) {
        setRefresh({ state: 'current' });
        return;
      }
      const parsed = DesignEvidenceV1Schema.safeParse(result?.evidence);
      setRefresh({ state: 'idle' });
      go(
        designStudioProjectPath('create-repo'),
        parsed.success && parsed.data.source === 'repo'
          ? { ...launch, repoEvidence: parsed.data }
          : launch,
      );
    } catch (error) {
      setRefresh({ state: 'failed', message: await errorText(hostApi, error, say('plugins.design.ui.theRepoCouldNotBe', 'The repo could not be read.')) });
    }
  };
  const finishCreating = async (task: () => Promise<CreatedDesignWork>) => {
    if (busy) return;
    setBusy(true);
    setNotice(undefined);
    try {
      const created = await task();
      if (created.kind === 'approval')
        setNotice({ message: say('plugins.design.ui.approveTheRequestToFinishCreating', 'Approve the request to finish creating your design.') });
      if (created.kind === 'openFailed')
        setNotice({
          message: await errorText(hostApi, created.error, say('plugins.design.ui.designCouldNotBeOpened', 'Design could not be opened.')),
          retry: () => void finishCreating(created.retryOpen),
        });
    } catch (error) {
      setNotice({ message: await errorText(hostApi, error, say('plugins.design.ui.designWorkCouldNotBeCreated', 'Design work could not be created.')) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <ScrollArea testID="design.project">
      <Stack gap="large">
        {notice?.retry ? (
          <ErrorState layout="line" title={notice.message} onRetry={notice.retry} testID="design.project.notice" />
        ) : notice ? (
          <Text variant="meta" tone="danger" value={notice.message} testID="design.project.notice" />
        ) : null}
        <SystemSection
          system={system}
          project={project}
          hasRepo={project.checkout !== undefined}
          refresh={refresh}
          onFlow={(flow) => go(designStudioProjectPath(flow))}
          onPreview={(card) => go(designStudioSystemPath(card.artifactId, card.scope))}
          onRefresh={(card) => void refreshFromRepo(card)}
          onRetry={() => void loadSystem(source)}
        />
        <BreakpointsSection
          project={source?.designBreakpoints}
          preferences={preferences}
          canEdit={canManage && source !== undefined}
          saving={savingBreakpoints}
          message={breakpointMessage}
          {...(canManage && breakpointUndo !== undefined
            ? { onUndo: () => void updateProjectBreakpoints(breakpointUndo, true) }
            : {})}
          onChange={(next) => void updateProjectBreakpoints(next)}
          onAlwaysInclude={(next) => void setAlwaysInclude(next)}
        />
        {system.state === 'ready' ? (
          <ProjectDesignComponents
            blocks={system.card.blocks}
            modes={system.card.componentModes}
            onOpen={() => go(designStudioSystemPath(system.card.artifactId), { ...launch, systemTab: 'components' })}
          />
        ) : null}
        <WorksSection
          works={works}
          covers={covers}
          busy={busy}
          onOpen={(id) => go(designStudioWorkPath(id))}
          onCreate={() => setCreateWorkOpen(true)}
          onMore={() => void loadWorks(works.cursor)}
          onRetry={() => void loadWorks()}
          repository={project.checkout ? (
            <ProjectRepositoryDesigns
              key={JSON.stringify([accountScope?.serverId, accountScope?.accountId, project.checkout.serverId,
                project.checkout.workspaceId, project.checkout.machineId, project.checkout.rootPath])}
              hostApi={hostApi}
              checkout={project.checkout}
              onOpen={openRepoWork}
            />
          ) : null}
        />
        <ProjectSharedFoldersSection
          key={JSON.stringify([accountScope?.serverId, accountScope?.accountId, project.projectKey])}
          hostApi={hostApi}
          projectKey={project.projectKey}
          onOpenWork={(id) => go(designStudioWorkPath(id))}
        />
      </Stack>
      {createWorkOpen ? (
        <DesignCreateWorkSheet
          hostApi={hostApi}
          onClose={() => setCreateWorkOpen(false)}
          onCreate={(options) => {
            setCreateWorkOpen(false);
            void finishCreating(() => createAndOpenDesignWork(hostApi, launch, options));
          }}
        />
      ) : null}
    </ScrollArea>
  );
}

export const renderSurface: RenderSurface = defineUiSurface(function ProjectDesignSurface({
  hostApi,
  surface,
}) {
  // Before anything below reads its words.
  setDesignTranslations(surface);
  if (surface.target.kind !== 'project')
    return <ErrorState kind="unavailable" title={say('plugins.design.ui.openDesignFromAProject', 'Open Design from a Project')} />;
  return <ProjectDesignPage hostApi={hostApi} target={surface.target} />;
});

export default renderSurface;
