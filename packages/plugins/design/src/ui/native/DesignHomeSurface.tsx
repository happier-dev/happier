/**
 * Design Home (the rail page): every Work and design system the person can open, read from the host's Artifact
 * listing. A press opens the hosted Studio (`work/<id>`) or Soul preview (`system/<id>`) through `openSurface`; New
 * design creates an Untitled Work and opens it; Import DESIGN.md opens the Studio's import view, which can read a file.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Badge,
  Banner,
  Button,
  Collection,
  CollectionToolbar,
  EmptyState,
  Icon,
  Item,
  ItemGroup,
  ScrollArea,
  Select,
  Stack,
  Text,
  TextField,
  defineUiSurface,
  useHappierCollection,
  useSurfaceContext,
  type CollectionAnatomy,
} from '@happier-dev/plugin-ui';
import { SESSION_INPUT_HANDOFF_ACTION_ID_V1 } from '@happier-dev/plugin-sdk/actions';
import {
  DESIGN_SYSTEM_ARTIFACT_KIND_V1,
  DESIGN_WORK_ARTIFACT_KIND_V1,
} from '@happier-dev/plugin-sdk/resources';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';

import { listDesignArtifacts } from '../designArtifactReads.js';
import { designHandoffOutcome } from '../designMessages.js';
import { designProjectLabel, listDesignProjects } from '../designProjects.js';
import {
  DESIGN_STUDIO_IMPORT_PATH,
  designStudioSystemPath,
  designStudioWorkPath,
} from '../designStudioRoutes.js';
import { readWebsiteUrl } from '../systems/designSystemsModel.js';
import {
  DESIGN_CATALOG_SCOPES,
  DESIGN_CATALOG_SORTS,
  LINKED_PROJECT,
  compareDesignCatalogRows,
  designCount,
  designDateLabel,
  inDesignCatalogScope,
  matchesDesignCatalogSearch,
  readDesignCatalogPage,
  type DesignCatalogKind,
  type DesignCatalogPage,
  type DesignCatalogRow,
  type DesignCatalogScope,
  type DesignCatalogSort,
} from './designCatalog.js';
import {
  DesignSystemSpecimen,
  DesignWorkCoverView,
  designCoverKey,
  designSystemMeta,
  useDesignCovers,
  type DesignCover,
} from './DesignSpecimenCards.js';
import {
  createAndOpenDesignWork,
  designExecute,
  errorText,
  openDesignStudio,
} from './designNativeActions.js';

type Catalog = Readonly<{
  page: DesignCatalogPage;
  pending: boolean;
  error?: string;
}>;
const EMPTY_CATALOG: Catalog = { page: { rows: [] }, pending: true };
const KIND_ARTIFACT: Readonly<Record<DesignCatalogKind, string>> = {
  work: DESIGN_WORK_ARTIFACT_KIND_V1,
  system: DESIGN_SYSTEM_ARTIFACT_KIND_V1,
};
const KIND_TITLE: Readonly<Record<DesignCatalogKind, string>> = {
  work: 'Design works',
  system: 'Design systems',
};
const GROUPS = {
  axis: [
    { key: 'work', title: 'Works' },
    { key: 'system', title: 'Design systems' },
  ],
  groupOf: (row: DesignCatalogRow) => row.kind,
};
const keyOf = (row: DesignCatalogRow) => `${row.kind}:${row.id}`;
/** The library lab's cover band: width ÷ height of a card's picture. */
const COVER_ASPECT = 1.6;

/** A card's picture: the Work's frames or the system's specimen, or the quiet canvas while it is read. */
function HomeCover(props: Readonly<{ row: DesignCatalogRow; cover: DesignCover | undefined }>) {
  const { row, cover } = props;
  const testID = `design.home.cover.${row.id}`;
  if (cover?.kind === 'work')
    return <DesignWorkCoverView cover={cover.cover} aspect={COVER_ASPECT} size="cover" testID={testID} />;
  if (cover?.kind === 'system')
    return <DesignSystemSpecimen face={cover.face} layout="cover" testID={testID} />;
  return <DesignWorkCoverView cover={{ frameCount: 0, frames: [], modes: [] }} aspect={COVER_ASPECT} size="cover" testID={testID} />;
}

/** One page per catalog when Home opens, then a page per "Show more"; a failure keeps the rows already read. */
function useCatalog(hostApi: PluginUiHostApi, kind: DesignCatalogKind) {
  const [catalog, setCatalog] = useState<Catalog>(EMPTY_CATALOG);
  const load = useCallback(
    async (after?: string, signal?: AbortSignal) => {
      setCatalog((current) => ({
        ...current,
        pending: true,
        error: undefined,
      }));
      try {
        const result = await listDesignArtifacts(
          designExecute(hostApi),
          KIND_ARTIFACT[kind],
          after ? { cursor: after } : {},
          signal ? { signal } : { signal: new AbortController().signal },
        );
        const page = readDesignCatalogPage(
          kind,
          result,
          `${KIND_TITLE[kind]} could not be listed.`,
        );
        if (signal?.aborted) return;
        setCatalog((current) => ({
          pending: false,
          page: {
            rows: after ? [...current.page.rows, ...page.rows] : page.rows,
            ...(page.cursor ? { cursor: page.cursor } : {}),
          },
        }));
      } catch (error) {
        if (!signal?.aborted)
          setCatalog((current) => ({
            ...current,
            pending: false,
            error: errorText(error, `${KIND_TITLE[kind]} could not be listed.`),
          }));
      }
    },
    [hostApi, kind],
  );
  useEffect(() => {
    const request = new AbortController();
    void load(undefined, request.signal);
    return () => request.abort();
  }, [load]);
  return { catalog, load };
}

/** Linked Works name their Project the way the host's Project list does; read once, only when a Work is linked. */
function useProjectLabels(
  hostApi: PluginUiHostApi,
  serverId: string | undefined,
  wanted: boolean,
) {
  const [labels, setLabels] = useState<ReadonlyMap<string, string>>();
  useEffect(() => {
    if (!wanted || !serverId || labels) return;
    const request = new AbortController();
    void listDesignProjects(
      designExecute(hostApi),
      serverId,
      request.signal,
    ).then(
      ({ projects }) => {
        if (!request.signal.aborted)
          setLabels(
            new Map(
              projects.map((project) => [
                project.projectKey,
                designProjectLabel(project.label),
              ]),
            ),
          );
      },
      () => {
        if (!request.signal.aborted) setLabels(new Map());
      },
    );
    return () => request.abort();
  }, [hostApi, labels, serverId, wanted]);
  return labels;
}

type Notice = Readonly<{
  tone: 'danger' | 'info';
  text: string;
  retry?: () => void;
}>;

/** The library-empty "Or start from": each starter is one press into an existing owner. */
function HomeStarters({
  busy,
  onImport,
  onBlank,
  onRedesign,
}: Readonly<{
  busy: boolean;
  onImport(): void;
  onBlank(): void;
  onRedesign(url: URL): Promise<string>;
}>) {
  const [asking, setAsking] = useState(false);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [outcome, setOutcome] = useState<string>();
  const url = readWebsiteUrl(draft);
  const send = () => {
    if (!url || sending) return;
    setSending(true);
    setOutcome(undefined);
    void onRedesign(url)
      .then(setOutcome, (error) =>
        setOutcome(errorText(error, 'The request could not be sent.')),
      )
      .finally(() => setSending(false));
  };
  return (
    <ItemGroup title="Or start from">
      <Item
        title="From a Project’s DESIGN.md"
        subtitle="Bring in its tokens, type and voice"
        icon={<Icon name="file" />}
        showChevron
        onPress={busy ? undefined : onImport}
        testID="design.home.start.import"
      />
      <Item
        title="Redesign a live page"
        subtitle="Paste a URL; your agent rebuilds it as frames"
        icon={<Icon name="globe" />}
        showChevron
        onPress={() => setAsking(true)}
        testID="design.home.start.redesign"
      />
      {asking ? (
        <Item
          title="Page to redesign"
          subtitle="Your configured Session rebuilds it as frames."
          accessoryBelow
          accessory={
            <Stack gap="small">
              <TextField
                label="Page URL"
                placeholder="example.com/pricing"
                keyboardType="url"
                autoCapitalize="none"
                autoCorrect={false}
                value={draft}
                onChange={setDraft}
                testID="design.home.redesign.url"
              />
              <Button
                title={sending ? 'Sending…' : 'Redesign'}
                variant="primary"
                size="small"
                disabled={!url || sending}
                busy={sending}
                onPress={send}
                testID="design.home.redesign.send"
              />
              {outcome ? (
                <Text
                  variant="meta"
                  tone="secondary"
                  value={outcome}
                  testID="design.home.redesign.outcome"
                />
              ) : null}
            </Stack>
          }
        />
      ) : null}
      <Item
        title="Blank canvas"
        subtitle="Desktop and phone frames, ready to sketch"
        icon={<Icon name="edit" />}
        showChevron
        onPress={busy ? undefined : onBlank}
        testID="design.home.start.blank"
      />
    </ItemGroup>
  );
}

export function DesignHomePage({
  hostApi,
}: Readonly<{ hostApi: PluginUiHostApi }>) {
  const serverId = useSurfaceContext().accountScope?.serverId;
  const works = useCatalog(hostApi, 'work');
  const systems = useCatalog(hostApi, 'system');
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<DesignCatalogScope>('all');
  const [sort, setSort] = useState<DesignCatalogSort>('recent');
  const [view, setView] = useState<'grid' | 'list'>('grid');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice>();
  const rows = useMemo(
    () => [...works.catalog.page.rows, ...systems.catalog.page.rows],
    [works.catalog.page.rows, systems.catalog.page.rows],
  );
  const covers = useDesignCovers(hostApi, rows);
  const labels = useProjectLabels(
    hostApi,
    serverId,
    rows.some((row) => row.projectKey !== undefined),
  );
  const projectLabel = useCallback(
    (row: DesignCatalogRow) =>
      row.projectKey === undefined
        ? undefined
        : (labels?.get(row.projectKey) ?? LINKED_PROJECT),
    [labels],
  );
  const searched = rows.filter((row) =>
    matchesDesignCatalogSearch(row, query, projectLabel(row)),
  );

  const run = async (
    task: () => Promise<void>,
    failure: string,
    retry?: () => void,
  ) => {
    if (busy) return;
    setBusy(true);
    setNotice(undefined);
    try {
      await task();
    } catch (error) {
      setNotice({
        tone: 'danger',
        text: errorText(error, failure),
        ...(retry ? { retry } : {}),
      });
    } finally {
      setBusy(false);
    }
  };
  const create = () =>
    void run(
      async () => {
        const created = await createAndOpenDesignWork(hostApi);
        if (created.kind === 'approval')
          setNotice({
            tone: 'info',
            text: 'Approve the request to finish creating your design.',
          });
      },
      'Design work could not be created.',
      () => create(),
    );
  const openImport = () =>
    void run(
      () => openDesignStudio(hostApi, DESIGN_STUDIO_IMPORT_PATH),
      'Design could not be opened.',
    );
  const openRow = (row: DesignCatalogRow) =>
    void run(
      () =>
        openDesignStudio(
          hostApi,
          row.kind === 'work'
            ? designStudioWorkPath(row.id)
            : designStudioSystemPath(row.id),
        ),
      'Design could not be opened.',
    );
  const redesign = async (url: URL) =>
    designHandoffOutcome(
      await hostApi.executeAction(SESSION_INPUT_HANDOFF_ACTION_ID_V1, {
        v: 1,
        sessionChoice: { kind: 'configured' },
        delivery: 'configured',
        input: { text: `Redesign ${url.href} as frames in a new Design work.` },
        idempotencyKey: `design-redesign:${globalThis.crypto.randomUUID()}`,
      }),
    );

  const model = useHappierCollection({
    items: rows,
    keyOf,
    groups: GROUPS,
    order: compareDesignCatalogRows(sort),
    filter: (row) =>
      inDesignCatalogScope(row, scope) &&
      matchesDesignCatalogSearch(row, query, projectLabel(row)),
    openKey: null,
    onOpenChange: (key) => {
      const row =
        key === null
          ? undefined
          : rows.find((candidate) => keyOf(candidate) === key);
      if (row) openRow(row);
    },
  });
  const anatomy = useMemo<CollectionAnatomy<DesignCatalogRow>>(
    () => ({
      // A grid card's face is its cover; the list keeps the kind's mark.
      glyph: (row) =>
        view === 'grid' ? null : <Icon name={row.kind === 'work' ? 'edit' : 'book'} />,
      title: (row) => row.title,
      description: (row) => {
        const cover = covers.get(designCoverKey(row));
        if (row.kind === 'system')
          return cover?.kind === 'system' ? designSystemMeta(cover.face) : 'Design system';
        return [
          projectLabel(row) ?? 'Not linked to a Project',
          cover?.kind === 'work' ? designCount(cover.cover.frameCount, 'frame') : null,
        ]
          .filter(Boolean)
          .join(' · ');
      },
      preview: (row) => <HomeCover row={row} cover={covers.get(designCoverKey(row))} />,
      previewAspectRatio: COVER_ASPECT,
      age: (row) => designDateLabel(row.updatedAt) || null,
      card: {
        facts: (row) =>
          row.team ? <Badge tone="neutral">Shared with Team</Badge> : null,
      },
      accessibilityLabel: (row) =>
        [
          row.title,
          row.kind === 'system' ? 'Design system' : projectLabel(row),
          row.team ? 'Shared with Team' : undefined,
        ]
          .filter(Boolean)
          .join(', '),
      testID: (row) => `design.home.${row.kind}.${row.id}`,
      columnTitles: { title: 'Name', age: 'Edited' },
    }),
    [covers, projectLabel, view],
  );

  const firstRun =
    !works.catalog.pending &&
    !systems.catalog.pending &&
    !works.catalog.error &&
    !systems.catalog.error &&
    rows.length === 0;
  const noticeBanner = notice ? (
    <Banner
      tone={notice.tone}
      presentation="strip"
      title={notice.text}
      testID="design.home.notice"
      {...(notice.retry
        ? {
            action: (
              <Button
                title="Retry"
                variant="secondary"
                size="small"
                disabled={busy}
                onPress={notice.retry}
              />
            ),
          }
        : {})}
    />
  ) : null;
  const failures = (['work', 'system'] as const).flatMap((kind) => {
    const { catalog, load } = kind === 'work' ? works : systems;
    return catalog.error
      ? [
          <Banner
            key={kind}
            tone="danger"
            presentation="strip"
            title={catalog.error}
            action={
              <Button
                title="Try again"
                variant="secondary"
                size="small"
                onPress={() => void load(catalog.page.cursor)}
              />
            }
          />,
        ]
      : [];
  });

  if (firstRun) {
    return (
      <ScrollArea testID="design.home.firstRun">
        <Stack gap="large">
          {noticeBanner}
          <EmptyState
            layout="page"
            icon="edit"
            title="Design right next to your code"
            description="Sketch screens with your agents, tune the tokens, and hand finished frames to a session that builds them."
            action={
              <Button
                title={busy ? 'Creating…' : 'New design'}
                variant="primary"
                busy={busy}
                disabled={busy}
                onPress={create}
                testID="design.home.new"
              />
            }
            secondaryAction={
              <Button
                title="Import DESIGN.md"
                variant="plain"
                disabled={busy}
                onPress={openImport}
                testID="design.home.import"
              />
            }
          />
          <HomeStarters
            busy={busy}
            onImport={openImport}
            onBlank={create}
            onRedesign={redesign}
          />
        </Stack>
      </ScrollArea>
    );
  }

  const count = (id: DesignCatalogScope) =>
    searched.filter((row) => inDesignCatalogScope(row, id)).length;
  const scopeControl = (
    <Select
      presentation="segmented"
      label="Show designs"
      value={scope}
      options={DESIGN_CATALOG_SCOPES.map(({ id, label }) => ({
        value: id,
        label: `${label} ${count(id)}`,
      }))}
      onChange={(value) => setScope(value as DesignCatalogScope)}
    />
  );
  const catalogFor = (kind: DesignCatalogKind) =>
    kind === 'work' ? works : systems;
  return (
    <Collection
      title="Design"
      testID="design.home"
      accessibilityLabel="Design works and systems"
      model={model}
      anatomy={anatomy}
      presentation={view}
      detail="none"
      minListWidth={320}
      minDetailWidth={320}
      preferredListRatio={1}
      minCardWidth={220}
      loading={
        rows.length === 0 && (works.catalog.pending || systems.catalog.pending)
      }
      search={{
        label: 'Search designs',
        placeholder: 'Search designs',
        value: query,
        onValueChange: setQuery,
        testID: 'design.home.search',
      }}
      groupAction={(groupKey) => {
        const { catalog, load } = catalogFor(groupKey as DesignCatalogKind);
        return catalog.page.cursor && !catalog.error && !catalog.pending
          ? {
              label: 'Show more',
              onPress: () => void load(catalog.page.cursor),
            }
          : null;
      }}
      empty={<EmptyState layout="line" title="No matching designs." />}
      header={(slots) => (
        <>
          {noticeBanner}
          {failures}
          <CollectionToolbar
            slots={slots}
            // The counted scope chips stand at every width (lab library-all): a short scope is the whole filter.
            scope={scopeControl}
            accessory={
              <Select
                presentation="menu"
                label="Sort designs"
                value={sort}
                options={DESIGN_CATALOG_SORTS.map(({ id, label }) => ({
                  value: id,
                  label,
                }))}
                onChange={(value) => setSort(value as DesignCatalogSort)}
              />
            }
            views={{
              label: 'View',
              value: view,
              options: [
                { value: 'grid', label: 'Grid' },
                { value: 'list', label: 'List', icon: 'list' },
              ],
              onChange: (value) => setView(value === 'list' ? 'list' : 'grid'),
            }}
            primary={{
              label: busy ? 'Creating…' : 'New design',
              onPress: create,
              testID: 'design.home.new',
            }}
            more={{
              label: 'More Design options',
              items: [
                { id: 'import', label: 'Import DESIGN.md', icon: 'file' },
              ],
              onSelect: (id) => {
                if (id === 'import') openImport();
              },
            }}
          />
        </>
      )}
    />
  );
}

export const renderSurface = defineUiSurface(function DesignHomeSurface({
  hostApi,
}) {
  return <DesignHomePage hostApi={hostApi} />;
});

export default renderSurface;
