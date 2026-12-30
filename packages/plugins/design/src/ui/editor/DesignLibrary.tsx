/**
 * The Studio's component-library chrome: the "N updates" pill and its popover (one row per placement that is behind
 * its library, then Update all), and the Save to library sheet. Both read and write through the mount's library owner
 * (`DesignLibraryControls`); the editor only presents them.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { ArtifactAccessActionOutputSchemasV1, type ArtifactRevisionV1 } from '@happier-dev/plugin-sdk/resources';
import type { RenderContext } from '@happier-dev/plugin-sdk/ui';
import { Button, Field, FlowSheet, HappierChoiceField, HappierFieldRow, ModalCardFooterActions, Row, Stack, TextField, usePluginTheme } from '@happier-dev/plugin-ui';

import { collectDesignBlockLayer, designBlockParameters, readDesignBlockProvenance } from '../../artifacts/designBlocks.js';
import type { DesignParameterV1 } from '../../artifacts/designParameterSchema.js';
import { designParameterDefaultValue, projectDesignPlacementParameters } from '../../artifacts/designParameters.js';
import type { DesignWorkV1 } from '../../artifacts/designWorkV1.js';
import { DesignStylesheet } from '../DesignStylesheet.js';
import { chooseDesignArtifactFolder, designArtifactFolderName } from '../designArtifactFolder.js';
import { matchesDesignCatalogSearch, type DesignCatalogRow } from '../native/designCatalog.js';
import { DESIGN_PARAMETER_FIELD_CSS, DesignParameterField } from './DesignFill.js';
import { DesignSwitch } from './designEffectControls.js';
import type { DesignLayerInsertTarget } from './designLayerCommands.js';
import type { DesignParameterValue } from './designBulkRows.js';
import { DesignIcon, type DesignIconName } from './designIcons.js';
import { DesignMenu } from './DesignMenu.js';
import type { DesignLibraryPlacement, DesignLibrarySnapshot } from './designLibraryPlacements.js';
import { refusalText } from '../designMessages.js';
import { say, sayCount } from '../designText.js';

export type DesignLibraryDestination = Readonly<{
  artifactId?: string;
  title: string;
  context?: string;
  publicAudience?: DesignCatalogRow['publicAudience'];
  audience?: string;
}>;

export function describeDesignLibraryAudience({ broad, team, grants, onlyYou }: Readonly<{
  broad: boolean; team: boolean; grants?: string; onlyYou?: boolean;
}>): string | undefined {
  if (broad) return say('plugins.design.ui.shared', 'Shared');
  if (team) return say('plugins.design.ui.sharedWithTeam', 'Shared with Team');
  if (grants) return grants;
  if (onlyYou) return say('plugins.design.ui.onlyYou', 'Only you');
}

export type DesignLibraryProjectSetup = Readonly<{
  label: string;
  open(onAttached: (destination: DesignLibraryDestination & { artifactId: string }) => void): void;
}>;

export type DesignLibrarySaveCatalog = Readonly<{
  projectSetup?: DesignLibraryProjectSetup;
  destinations: readonly DesignLibraryDestination[];
  forkSources: readonly (DesignLibraryDestination & { artifactId: string })[];
}>;

type DesignLibrarySaveSnapshot = Readonly<{
  artifactId: string;
  revision: ArtifactRevisionV1;
  blocks: DesignLibrarySnapshot['blocks'];
}>;

/** The saved Work a layer is published from, at the version it had when the person chose the layer. */
export type DesignLibrarySaveSource = Readonly<{ revision: ArtifactRevisionV1; work: DesignWorkV1 }>;

export type DesignLibrarySaveRequest = Readonly<{
  source: DesignLibrarySaveSource;
  destination: DesignLibraryDestination;
  library?: DesignLibrarySaveSnapshot;
  forkFromId?: string;
  folderId?: string;
  frameId: string;
  nodeId: string;
  title: string;
  category?: string;
  editableParameterKeys?: readonly string[];
  /** Publishes the layer as this component's next revision instead of adding a new component. */
  blockId?: string;
}>;

export type DesignLibrarySwapTarget = Readonly<{
  systemId: string;
  blockId: string;
  systemBodyVersion?: number;
  title: string;
  category?: string;
}>;

export type DesignLibraryInsertItem = Readonly<{ systemId: string; systemBodyVersion?: number }> & (Readonly<{ blockId: string }> | Readonly<{ assetId: string; alt: string }>);

/** The placement a Layers press resolved, and the parameter its sub-element binds. */
export type DesignLibraryParameterFocus = Readonly<{ frameId: string; nodeId: string; key: string }>;

export type DesignLibraryImage = Readonly<{ assetId: string; title: string; preview?: ReactNode }>;

type LibraryBlock = Readonly<{ id: string; title: string; category?: string; preview?: ReactNode }>;

export type DesignLibraryContents = Readonly<{
  blocks: readonly LibraryBlock[];
  bodyVersion?: number;
  readPreviews?(height: number | '100%'): Promise<ReadonlyMap<string, ReactNode>>;
  readImages?(): Promise<readonly DesignLibraryImage[]>;
}>;

export type DesignLibraryDestinationPage = Readonly<{
  destinations: readonly (DesignLibraryDestination & { artifactId: string })[];
  next?(signal: AbortSignal): Promise<DesignLibraryDestinationPage>;
}>;

export type DesignLibraryControls = Readonly<{
  insert?: Readonly<{
    destinations(signal: AbortSignal): Promise<DesignLibraryDestinationPage>;
    open(artifactId: string): Promise<DesignLibraryContents>;
    /** The placed layers; undefined when nothing landed. */
    onInsert(target: DesignLayerInsertTarget, item: DesignLibraryInsertItem): Promise<readonly string[] | undefined>;
  }>;
  behind: readonly DesignLibraryPlacement[];
  /** Every placed block instance in the Work (current and behind). */
  placements?: readonly DesignLibraryPlacement[];
  /** Brings these placements up to their library's latest revision; matching parameter values are kept. */
  onUpdate(placements: readonly DesignLibraryPlacement[]): Promise<void>;
  /** Resets a placed block instance's local overrides to its library defaults. */
  onReset?(placement: DesignLibraryPlacement): Promise<void>;
  /** An undefined value restores the field from the placement baseline. */
  onParameter?(placement: DesignLibraryPlacement, key: string, value: DesignParameterValue | File | undefined): Promise<void>;
  /** Detaches a placed block instance from its library while keeping its current layers. */
  onDetach?(placement: DesignLibraryPlacement): Promise<void>;
  /** Swaps a placed block instance to another block from a Design system. */
  onSwap?(
    placement: DesignLibraryPlacement,
    target: DesignLibrarySwapTarget,
  ): Promise<void>;
  /** Available replacement blocks for a placed instance's system (from the already-loaded library snapshot). */
  swapTargets?(systemId: string): Readonly<{
    targets: readonly DesignLibrarySwapTarget[];
    readPreviews: DesignLibraryContents['readPreviews'];
  }> | undefined;
  save?: Readonly<{
    presentation: Pick<RenderContext, 'hostApi' | 'surface'>;
    /** The writable and readable System choices, read together when the sheet opens. */
    catalog(signal: AbortSignal): Promise<DesignLibrarySaveCatalog>;
    /** A library's components, for publishing an update to one of them. */
    blocks(artifactId: string, refresh?: boolean): Promise<DesignLibrarySaveSnapshot>;
    /** The Work as shown now, once its edits are saved; undefined when the editor closed. */
    source(): Promise<DesignLibrarySaveSource | undefined>;
    /** False means the shared folder picker was cancelled; keep this draft open. */
    onSave(request: DesignLibrarySaveRequest): Promise<void | false>;
  }>;
}>;

function frameName(work: DesignWorkV1, frameId: string) {
  return work.nodes[frameId]?.title || say('plugins.design.ui.frame', 'Frame');
}

/** "2 updates" beside Share; absent while every placement is current. */
export function DesignLibraryUpdates({
  library,
  work,
}: {
  library: DesignLibraryControls;
  work: DesignWorkV1;
}) {
  const [running, setRunning] = useState<'all' | string | null>(null);
  const { behind } = library;
  if (!behind.length) return null;
  const run = (
    key: 'all' | string,
    placements: readonly DesignLibraryPlacement[],
  ) => {
    if (running) return;
    setRunning(key);
    void library.onUpdate(placements).finally(() => setRunning(null));
  };
  const label = sayCount(behind.length, ['plugins.design.ui.1Update', '1 update'], ['plugins.design.ui.updates', '{count} updates']);
  return (
    <DesignMenu
      label={say('plugins.design.ui.libraryUpdates', 'Library updates')}
      triggerLabel={sayCount(behind.length, ['plugins.design.ui.1UpdateFromYourLibraries', '1 update from your libraries'], ['plugins.design.ui.updatesFromYourLibraries', '{count} updates from your libraries'])}
      role="dialog"
      align="end"
      triggerClassName="dce-libpill"
      menuClassName="dce-libpop"
      trigger={
        <>
          <i aria-hidden />
          {label}
        </>
      }
    >
      {() => (
        <>
          <div className="dce-libhead">
            <b>{say('plugins.design.ui.libraryUpdates', 'Library updates')}</b>
            <span>
              {sayCount(behind.length, ['plugins.design.ui.1PlacementInThisDesign', '1 placement in this design is behind'], ['plugins.design.ui.placementsInThisDesignAre', '{count} placements in this design are behind'])}
            </span>
          </div>
          <div className="dce-librows" role="list">
            {behind.map((placement) => {
              const key = `${placement.frameId}:${placement.nodeId}`;
              return (
                <div key={key} className="dce-librow" role="listitem">
                  <span className="g" aria-hidden>
                    <DesignIcon name="component" size={14} />
                  </span>
                  <span className="x">
                    <b>{placement.title ?? say('plugins.design.ui.libraryBlock', 'Library block')}</b>
                    <span>
                      {frameName(work, placement.frameId)} · v
                      {placement.revision} → v{placement.latest}
                    </span>
                  </span>
                  <button
                    type="button"
                    className="dce-btn secondary"
                    disabled={running !== null}
                    aria-label={say('plugins.design.ui.updateOn', 'Update {block} on {value}', { block: placement.title ?? say('plugins.design.ui.block', 'block'), value: frameName(work, placement.frameId) })}
                    onClick={() => run(key, [placement])}
                  >
                    {running === key ? <i className="dce-spin" /> : null}{say('plugins.design.ui.update', 'Update')}
                  </button>
                </div>
              );
            })}
          </div>
          <div className="dce-libfoot">
            <span>
              {say('plugins.design.ui.matchingTextAndImageValues', 'Matching text and image values are kept. Anything dropped is listed.')}
            </span>
            <button
              type="button"
              className="dce-btn primary"
              disabled={running !== null}
              onClick={() => run('all', behind)}
            >
              {running === 'all' ? <i className="dce-spin" /> : null}{say('plugins.design.ui.updateAll', 'Update all')}
            </button>
          </div>
        </>
      )}
    </DesignMenu>
  );
}

type SaveSource = Readonly<{ frameId: string; nodeId: string; name: string }>;

function boundParameters(work: DesignWorkV1, source: SaveSource) {
  const tree = work.frames[source.frameId]?.layerTree;
  if (!work.parameters?.length || !tree?.nodes[source.nodeId]) return [];
  return designBlockParameters(collectDesignBlockLayer(tree, source.nodeId), work.parameters) ?? [];
}

const PARAMETER_GLYPH = {
  text: 'text',
  image: 'image',
  color: 'swatch',
  range: 'sliders',
  enum: 'list',
  boolean: 'check',
  mode: 'sun',
} as const satisfies Record<DesignParameterV1['kind'], DesignIconName>;

/** Save to library: the selected layer becomes a reusable block in a Design system; the source stays unlinked. */
export function DesignSaveToLibrary({
  save,
  work: shown,
  source,
  open,
  onClose,
}: {
  save: NonNullable<DesignLibraryControls['save']>;
  work: DesignWorkV1;
  source: SaveSource;
  open: boolean;
  onClose(): void;
}) {
  // The sheet keeps the Work it was opened on: a newer edit by somebody else is not what this person chose to publish.
  const readSource = () => {
    const reading = save.source();
    void reading.catch(() => undefined); // The press reports it.
    return reading;
  };
  const [saved, setSaved] = useState(readSource);
  const [work, setWork] = useState(shown);
  useEffect(() => {
    let current = true;
    saved.then(result => { if (current && result) setWork(result.work); }, () => undefined);
    return () => { current = false; };
  }, [saved]);
  const [catalog, setCatalog] = useState<DesignLibrarySaveCatalog | null>(null);
  const [mode, setMode] = useState<'existing' | 'new' | 'fork'>('existing');
  const [draft, setDraft] = useState<{ name: string; folder?: { id: string; name?: string } }>({ name: '' });
  const [forkFromId, setForkFromId] = useState('');
  const destinations = catalog?.destinations;
  // A placed copy goes back to its own component; any other layer starts as a new one.
  const placedFrom = useMemo(() => readDesignBlockProvenance(work.frames[source.frameId]?.layerTree.nodes[source.nodeId]), [work, source]);
  const [snapshot, setSnapshot] = useState<DesignLibrarySaveSnapshot>();
  const [componentId, setComponentId] = useState('');
  const [failed, setFailed] = useState<string>();
  const [destination, setDestination] = useState<DesignLibraryDestination>();
  const [destinationQuery, setDestinationQuery] = useState('');
  const [title, setTitle] = useState(source.name);
  const [category, setCategory] = useState('');
  const [excludedParameters, setExcludedParameters] = useState<ReadonlySet<string>>(() => new Set());
  const [saving, setSaving] = useState(false);
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  useEffect(() => {
    if (!open) return;
    const request = new AbortController();
    setFailed(undefined);
    save.catalog(request.signal).then(
      (result) => {
        if (request.signal.aborted) return;
        setCatalog(result);
        setDestination((current) => current ?? result.destinations.find(row => row.artifactId && row.artifactId === placedFrom?.systemId) ?? result.destinations[0]);
      },
      async (error: unknown) => {
        const message = await refusalText(error, say('plugins.design.ui.yourDesignSystemsCouldNot', 'Your design systems could not be listed.'));
        if (!request.signal.aborted) setFailed(message);
      },
    );
    return () => request.abort();
  }, [open, save, catalogAttempt, placedFrom]);
  const libraryId = mode === 'existing' ? destination?.artifactId : undefined;
  const { hostApi } = save.presentation;
  const publicAudience = destination?.publicAudience;
  useEffect(() => {
    if (!open || !libraryId) return;
    const request = new AbortController();
    void hostApi.executeAction('artifact.access.grants.list', { artifactId: libraryId }, { signal: request.signal })
      .then(result => {
        if (request.signal.aborted) return;
        const roster = ArtifactAccessActionOutputSchemasV1['artifact.access.grants.list'].safeParse(result).data;
        if (!roster) return;
        const ownsLibrary = roster.access === 'owner';
        const names = ownsLibrary
          ? roster.grants.map(grant => grant.display.name ?? grant.display.username).filter(Boolean).join(', ')
          : '';
        const sharedWithTeam = roster.owner?.kind === 'team' || roster.memberTeamIds?.length || roster.grants.some(grant => grant.principal.kind === 'team');
        const audience = describeDesignLibraryAudience({
          broad: publicAudience === 'retained' || Boolean(roster.inheritedAudienceAccess),
          team: Boolean(sharedWithTeam),
          grants: !ownsLibrary || roster.grants.length ? names || say('plugins.design.ui.shared', 'Shared') : undefined,
          onlyYou: publicAudience === 'none' && ownsLibrary,
        });
        if (audience) setDestination(current => current?.artifactId === libraryId ? { ...current, audience } : current);
      }).catch(() => undefined);
    return () => request.abort();
  }, [open, libraryId, hostApi, publicAudience]);
  const pickComponent = useCallback((block: LibraryBlock | undefined) => {
    setComponentId(block?.id ?? '');
    setTitle(block?.title ?? source.name);
    setCategory(block?.category ?? '');
  }, [source.name]);
  useEffect(() => {
    setSnapshot(undefined);
    setComponentId('');
    if (!open || !libraryId) return;
    let current = true;
    void save.blocks(libraryId).then(result => {
      if (!current) return;
      setSnapshot(result);
      const own = result.blocks.find(block => libraryId === placedFrom?.systemId && block.id === placedFrom.blockId);
      if (own) pickComponent(own);
    }, async (error: unknown) => {
      const message = await refusalText(error, say('plugins.design.ui.theLibraryCouldNotBe', 'The library could not be opened.'));
      if (current) setFailed(message);
    });
    return () => { current = false; };
  }, [open, save, libraryId, placedFrom, pickComponent, catalogAttempt]);
  const library = snapshot?.artifactId === libraryId ? snapshot : undefined;
  const components = library?.blocks ?? [];
  const theme = usePluginTheme();
  const categories = [...new Set(components.flatMap(block => block.category?.trim() || []))].sort((a, b) => a.localeCompare(b));
  const categoryLabel = say('plugins.design.ui.category', 'Category');
  const updating = components.find(block => block.id === componentId);
  const parameters = useMemo(
    () => boundParameters(work, source),
    [work, source],
  );
  const editableParameters = parameters.filter(({ key }) => !excludedParameters.has(key));
  const visibleDestinations = destinations?.filter((row) => matchesDesignCatalogSearch(row, destinationQuery, row.context)) ?? [];
  const name = title.trim();
  const newName = draft.name.trim();
  const target: DesignLibraryDestination | undefined = mode === 'existing' ? destination : newName ? { title: newName } : undefined;
  const targetAudience = target?.artifactId ? target.audience : target && say('plugins.design.ui.onlyYou', 'Only you');
  const canSave = open && !!target && !!name && !saving && (!libraryId || !!library) && (mode !== 'fork' || !!forkFromId);
  const submit = () => {
    if (!target || !canSave) return;
    setSaving(true);
    setFailed(undefined);
    saved
      .then(result => result ? save.onSave({
        source: result,
        destination: target,
        ...(library ? { library } : {}),
        ...(mode === 'fork' ? { forkFromId } : {}),
        ...(draft.folder ? { folderId: draft.folder.id } : {}),
        ...(updating ? { blockId: updating.id } : {}),
        frameId: source.frameId,
        nodeId: source.nodeId,
        title: name,
        ...(category.trim() ? { category: category.trim() } : {}),
        ...(editableParameters.length === parameters.length
          ? {}
          : { editableParameterKeys: editableParameters.map(({ key }) => key) }),
      }) : false, (error: unknown) => {
        // The edit on this layer was not saved: say why, and the next press publishes the saved design.
        setSaved(readSource());
        throw error;
      })
      .then((result) => {
        if (result === false) setSaving(false);
        else onClose();
      }, async (error: unknown) => {
        const message = await refusalText(error, say('plugins.design.ui.theBlockCouldNotBe', 'The block could not be saved.'));
        setFailed(message);
        if (libraryId && isPluginError(error) && error.code === 'version_mismatch') {
          setSnapshot(undefined);
          const fresh = await save.blocks(libraryId, true).catch(() => undefined);
          if (fresh) {
            setSnapshot(fresh);
            if (!fresh.blocks.some(block => block.id === componentId)) setComponentId('');
          }
        }
        setSaving(false);
      });
  };
  const chooseFolder = async () => {
    const { signal } = new AbortController();
    setSaving(true);
    setFailed(undefined);
    try {
      const id = await chooseDesignArtifactFolder(hostApi, signal, draft.folder?.id ?? null);
      if (id === undefined) return;
      const name = id === null ? undefined : await designArtifactFolderName(hostApi, id, signal, true);
      setDraft(current => ({ ...current, folder: id === null ? undefined : { id, name } }));
    } catch (error) {
      setFailed(await refusalText(error, say('plugins.design.ui.theFolderPickerCouldNot', 'The folder picker could not open.')));
    } finally {
      setSaving(false);
    }
  };
  const reach = target && updating
    ? say('plugins.design.ui.updatesComponentIn', 'Updates {title} in {library}. Designs that use it can take the update.', { title: updating.title, library: target.title })
    : target
    ? say('plugins.design.ui.addsToPeopleAndAgents', 'Adds {block} to {title}. People and agents who can open it can reuse it.', { block: name || say('plugins.design.ui.thisBlock', 'this block'), title: target.title })
    : say('plugins.design.ui.chooseTheDesignSystemThis', 'Choose the Design system this block joins.');
  return (
    <FlowSheet open={open} onOpenChange={next => { if (!next && !saving) onClose(); }} title={say('plugins.design.ui.saveToLibrary2', 'Save to library')} subtitle={reach}
      testID="design-save-to-library" footer={
        <ModalCardFooterActions cancel={{ onPress: () => { if (!saving) onClose(); }, disabled: saving }} note={say('plugins.design.ui.from', 'From {value}', { value: frameName(work, source.frameId) })}>
          <Button title={updating ? say('plugins.design.ui.publishUpdate', 'Publish update') : say('plugins.design.ui.saveToLibrary2', 'Save to library')} onPress={submit} disabled={!canSave} busy={saving} />
        </ModalCardFooterActions>
      }>
      <Stack>
        <div className="dce-lib-destination">
          <Field label={say('plugins.design.ui.saveTo', 'Save to')}>
            {catalog === null && !failed ? (
              <span className="dce-fbox quiet">
                <i className="dce-spin" />
                {say('plugins.design.ui.readingYourDesignSystems', 'Reading your design systems…')}
              </span>
            ) : mode === 'existing' && destinations?.length ? (
              <DesignMenu
                label={say('plugins.design.ui.saveTo', 'Save to')}
                triggerLabel={say('plugins.design.ui.saveTo2', 'Save to: {Choose}', { Choose: destination?.title ?? say('plugins.design.ui.choose', 'Choose…') })}
                role="dialog"
                onOpen={() => setDestinationQuery('')}
                triggerClassName="dce-fbox"
                menuClassName="dce-libdest"
                trigger={
                  <>
                    <span className="v">
                      {destination?.title ?? say('plugins.design.ui.choose', 'Choose…')}
                      {destination?.context ? (
                        <em> · {destination.context}</em>
                      ) : null}
                    </span>
                    <DesignIcon name="chevD" size={12} />
                  </>
                }
              >
                {(close) => (
                  <>
                    <input
                      type="search"
                      className="dce-fbox"
                      aria-label={say('plugins.design.ui.searchLibraries', 'Search libraries')}
                      placeholder={say('plugins.design.ui.searchLibraries', 'Search libraries')}
                      value={destinationQuery}
                      autoFocus
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault();
                          event.stopPropagation();
                        }
                      }}
                      onChange={(event) => setDestinationQuery(event.currentTarget.value)}
                    />
                    <div role="radiogroup" aria-label={say('plugins.design.ui.designSystems', 'Design systems')}>
                      {visibleDestinations.map((row) => (
                        <button
                          key={row.artifactId ?? row.title}
                          type="button"
                          role="radio"
                          aria-checked={row.artifactId === destination?.artifactId}
                          className="dce-mi2"
                          onClick={() => {
                            close();
                            setDestination(current => current?.artifactId === row.artifactId ? current : row);
                          }}
                        >
                          <span className="t">
                            {row.title}
                            {row.context ? <em> · {row.context}</em> : null}
                          </span>
                        </button>
                      ))}
                      {visibleDestinations.length === 0 ? <span role="status">{say('plugins.design.ui.noMatchingLibraries', 'No matching libraries')}</span> : null}
                    </div>
                    {catalog?.projectSetup ? <button type="button" className="dce-mi2" onClick={() => {
                      close();
                      catalog.projectSetup?.open(row => {
                        setCatalog(current => current && {
                          destinations: [row, ...current.destinations.filter(item => item.artifactId !== row.artifactId)],
                          forkSources: [row, ...current.forkSources.filter(item => item.artifactId !== row.artifactId)],
                        });
                        setDestination(row);
                      });
                    }}><span className="t">{catalog.projectSetup.label}</span></button> : null}
                    <div className="dce-libnew">
                      <button type="button" className="dce-mi2" disabled={saving} onClick={() => { close(); setMode('new'); }}>
                        <DesignIcon name="plus" size={14} /><span className="t">{say('plugins.design.ui.newLibrary', 'New library')}</span>
                      </button>
                      {catalog?.forkSources.length ? (
                        <button type="button" className="dce-mi2" disabled={saving} onClick={() => { close(); setMode('fork'); }}>
                          <DesignIcon name="copy" size={14} /><span className="t">{say('plugins.design.ui.forkALibrary', 'Fork a library')}</span>
                        </button>
                      ) : null}
                    </div>
                  </>
                )}
              </DesignMenu>
            ) : null}
            {failed && (catalog === null || (libraryId && !library)) ? <Button title={say('plugins.design.ui.retry', 'Retry')} variant="secondary" onPress={() => setCatalogAttempt(attempt => attempt + 1)} /> : null}
            {catalog && !(mode === 'existing' && destinations?.length) ? (
              <Row gap="small" wrap>
                {mode !== 'existing' ? (
                  <Button title={say('plugins.design.ui.useExistingLibrary', 'Use existing library')} variant="secondary" disabled={saving} onPress={() => setMode('existing')} />
                ) : null}
                {mode !== 'new' ? (
                  <Button title={say('plugins.design.ui.newLibrary', 'New library')} variant="secondary" disabled={saving} onPress={() => setMode('new')} />
                ) : null}
                {mode !== 'fork' && catalog.forkSources.length > 0 ? (
                  <Button title={say('plugins.design.ui.forkALibrary', 'Fork a library')} variant="secondary" disabled={saving} onPress={() => setMode('fork')} />
                ) : null}
              </Row>
            ) : null}
          </Field>
        </div>
        {mode === 'fork' ? (
          <Field label={say('plugins.design.ui.libraryToFork', 'Library to fork')} required>
            <select aria-label={say('plugins.design.ui.libraryToFork', 'Library to fork')} className="dce-fbox" value={forkFromId} required disabled={saving}
              onChange={(event) => setForkFromId(event.currentTarget.value)}>
              <option value="">{say('plugins.design.ui.chooseALibrary', 'Choose a library')}</option>
              {catalog?.forkSources.map((row) => (
                <option key={row.artifactId} value={row.artifactId}>{row.title}{row.context ? ` · ${row.context}` : ''}</option>
              ))}
            </select>
          </Field>
        ) : null}
        {mode !== 'existing' ? (
          <TextField label={say('plugins.design.ui.libraryName', 'Library name')} value={draft.name} required disabled={saving}
            onChange={name => setDraft(current => ({ ...current, name }))} onSubmitEditing={submit} />
        ) : null}
        {components.length ? (
          <Field label={say('plugins.design.ui.component', 'Component')}>
            <select aria-label={say('plugins.design.ui.component', 'Component')} className="dce-fbox" value={componentId} disabled={saving}
              onChange={event => pickComponent(components.find(block => block.id === event.currentTarget.value))}>
              <option value="">{say('plugins.design.ui.newComponent', 'New component')}</option>
              {components.map(block => <option key={block.id} value={block.id}>{block.title}{block.category ? ` · ${block.category}` : ''}</option>)}
            </select>
          </Field>
        ) : null}
        <HappierFieldRow stack="narrow">
          <TextField label={say('plugins.design.ui.name2', 'Name')} value={title} required onChange={setTitle} onSubmitEditing={submit} />
          <Field label={categoryLabel}>
            <HappierChoiceField
              label={categoryLabel}
              theme={theme}
              options={[{ value: '', label: say('plugins.design.ui.none', 'None') }, ...categories.map(value => ({ value, label: value }))]}
              value={category}
              disabled={saving}
              customValue={{
                value: category,
                searchLabel: say('plugins.design.ui.searchCategories', 'Search categories'),
                actionLabel: say('plugins.design.ui.newCategory', 'New category'),
                onChange: value => setCategory(value.trim()),
              }}
              onChange={value => { if (typeof value === 'string') setCategory(value); }}
            />
          </Field>
        </HappierFieldRow>
        {parameters.length ? (
          <div className="dce-fld">
            <span className="dce-lbl dce-libcount">
              {say('plugins.design.ui.editableParameters2', 'Editable parameters')}<span>{say('plugins.design.ui.of2', '{value} of {value2}', { value: editableParameters.length, value2: parameters.length })}</span>
            </span>
            <div className="dce-libfields" role="list">
              {parameters.map((parameter) => {
                const value = designParameterDefaultValue(parameter);
                return (
                  <div key={parameter.key} className="dce-libparam" role="listitem">
                    <DesignIcon name={PARAMETER_GLYPH[parameter.kind]} size={14} />
                    <span className="x">
                      <b>{parameter.label}</b>
                      {value === undefined ? null : <span>{typeof value === 'object' ? say('plugins.design.ui.savedImage', 'Saved image') : parameter.kind === 'text' ? `“${value}”` : String(value)}</span>}
                    </span>
                    <DesignSwitch
                      name={parameter.label}
                      on={!excludedParameters.has(parameter.key)}
                      disabled={saving}
                      onFlip={() => setExcludedParameters((current) => {
                        const next = new Set(current);
                        if (!next.delete(parameter.key)) next.add(parameter.key);
                        return next;
                      })}
                    />
                  </div>
                );
              })}
            </div>
            <span className="dce-hint">
              {say('plugins.design.ui.eachDesignKeepsItsOwn', 'Each design keeps its own values when the library updates.')}
            </span>
          </div>
        ) : null}
        {targetAudience ? <Field label={say('plugins.design.ui.access', 'Access')}>
          <span>{targetAudience}</span>
        </Field> : null}
        <Field label={say('plugins.design.ui.folder', 'Folder')}>
          <button type="button" className="dce-fbox" aria-haspopup="dialog" disabled={saving} onClick={() => void chooseFolder()}>
            <span className="v">{draft.folder?.name ?? (draft.folder ? say('plugins.design.ui.chosen', 'Chosen') : say('plugins.design.ui.none', 'None'))}</span>
            <DesignIcon name="chevD" size={12} />
          </button>
          <span className="dce-hint">{say('plugins.design.ui.onlyYouSeeHowYou', 'Only you see how you file. Sharing a design never shares your folders.')}</span>
        </Field>
        {failed ? (
          <p className="dce-liberr" role="alert">
            {failed}
          </p>
        ) : null}
      </Stack>
    </FlowSheet>
  );
}

/** Inspector actions for a selected placed library component: Swap, Reset and Detach, and Update while its library is ahead. */
export function DesignLibraryBlockSection({
  work,
  placement,
  library,
  showName,
}: {
  work: DesignWorkV1;
  placement: DesignLibraryPlacement;
  library: DesignLibraryControls;
  /** The header names a part of the component, or a layer with its own name: say here which component it is. */
  showName: boolean;
}) {
  const [busy, setBusy] = useState<'update' | 'reset' | 'detach' | 'swap' | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const swap = useMemo(() => library.swapTargets?.(placement.systemId), [library, placement.systemId]);
  const currentArtworkRead = useRef(swap?.readPreviews);
  currentArtworkRead.current = swap?.readPreviews;
  const [artwork, setArtwork] = useState<Readonly<{ read: DesignLibraryContents['readPreviews']; blocks: ReadonlyMap<string, ReactNode> }>>();
  const edited = useMemo(() => projectDesignPlacementParameters(work, placement.frameId, placement.nodeId).filter(field => field.edited).length,
    [work, placement.frameId, placement.nodeId]);
  const targets = useMemo(
    () => (swap?.targets ?? []).filter((candidate) => candidate.blockId !== placement.blockId),
    [swap, placement.blockId],
  );
  const runAction = (
    kind: 'update' | 'reset' | 'detach' | 'swap',
    task: () => Promise<void>,
  ) => {
    if (busy) return;
    setBusy(kind);
    setFeedback(null);
    void task().catch(async (error: unknown) => {
      setFeedback(await refusalText(error, say('plugins.design.ui.theLibraryBlockCouldNot', 'The library block could not be updated.')));
    }).finally(() => setBusy(null));
  };
  return (
    <div className="dce-libins" role="region" aria-label={say('plugins.design.ui.libraryBlock', 'Library block')}>
      {showName ? <p className="dce-hint">{placement.title ?? placement.blockId} · v{placement.revision}</p> : null}
      <div className="dce-libins-actions">
        {library.onSwap && targets.length > 0 ? (
          <DesignMenu
            label={say('plugins.design.ui.swapBlock', 'Swap block')}
            triggerLabel={say('plugins.design.ui.swapBlock', 'Swap block')}
            role="menu"
            onOpen={() => {
              const read = swap?.readPreviews;
              void read?.(48).then(
                blocks => { if (currentArtworkRead.current === read) setArtwork({ read, blocks }); },
                () => undefined,
              );
            }}
            triggerClassName="dce-btn secondary"
            menuClassName="dce-libdest"
            trigger={
              <><DesignIcon name="swap" size={14} />{say('plugins.design.ui.swap', 'Swap')}</>
            }
          >
            {(close) =>
              targets.map((target) => (
                <button
                  key={`${target.systemId}:${target.blockId}`}
                  type="button"
                  role="menuitem"
                  className="dce-mi2"
                  disabled={busy !== null}
                  onClick={() => {
                    close();
                    runAction(
                      'swap',
                      () => library.onSwap!(placement, target),
                    );
                  }}
                >
                  {artwork && artwork.read === swap?.readPreviews && artwork.blocks.has(target.blockId) ? (
                    <span className="dce-libswap-art" aria-hidden>{artwork.blocks.get(target.blockId)}</span>
                  ) : null}
                  <span className="t">
                    {target.title}
                    {target.category ? <em> · {target.category}</em> : null}
                  </span>
                </button>
              ))
            }
          </DesignMenu>
        ) : null}
        {library.onReset ? (
          <button
            type="button"
            className="dce-btn secondary"
            aria-label={say('plugins.design.ui.resetOverrides', 'Reset overrides')}
            title={say('plugins.design.ui.resetOverrides', 'Reset overrides')}
            disabled={busy !== null}
            onClick={() => runAction('reset', () => library.onReset!(placement))}
          >
            <DesignIcon name="restore" size={14} />{say('plugins.design.ui.reset2', 'Reset')}{edited ? <span className="n">{edited}</span> : null}
          </button>
        ) : null}
        {library.onDetach ? (
          <button
            type="button"
            className="dce-btn secondary"
            disabled={busy !== null}
            onClick={() => runAction('detach', () => library.onDetach!(placement))}
          >
            <DesignIcon name="unlink" size={14} />{say('plugins.design.ui.detach', 'Detach')}
          </button>
        ) : null}
      </div>
      {placement.behind ? (
        <div className="dce-libins-behind">
          <i aria-hidden="true" />
          <span className="x">
            <b>{placement.latest === undefined ? say('plugins.design.ui.updateAvailable3', 'Update available') : say('plugins.design.ui.versionAvailable', 'v{revision} available', { revision: placement.latest })}</b>
            {edited ? <span>{sayCount(edited, ['plugins.design.ui.1LocalChangeKept', '1 local change kept.'], ['plugins.design.ui.localChangesKept', '{count} local changes kept.'])}</span> : null}
          </span>
          <button type="button" className="dce-btn secondary" disabled={busy !== null}
            onClick={() => runAction('update', () => library.onUpdate([placement]))}>{say('plugins.design.ui.update', 'Update')}</button>
        </div>
      ) : null}
      {feedback ? <p className="dce-hint" role="status">{feedback}</p> : null}
    </div>
  );
}

export function DesignLibraryBlockParameters({ work, placement, focus, onFocused, resolveAsset, onParameter }: {
  work: DesignWorkV1;
  placement: DesignLibraryPlacement;
  /** A Layers press on one of this placement's sub-elements: its Parameter field takes focus once. */
  focus?: DesignLibraryParameterFocus | null;
  onFocused?: () => void;
  resolveAsset?: (assetId: string) => string | null;
  onParameter: (key: string, value: DesignParameterValue | File | undefined) => Promise<void>;
}) {
  const { frameId, nodeId } = placement;
  const region = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!focus || focus.frameId !== frameId || focus.nodeId !== nodeId) return;
    const field = [...region.current?.querySelectorAll<HTMLElement>('[data-library-parameter]') ?? []]
      .find(row => row.dataset.libraryParameter === focus.key);
    field?.querySelector<HTMLElement>('input:not([type=hidden]),textarea,select,button')?.focus();
    onFocused?.();
  }, [focus, frameId, nodeId, onFocused]);
  const fields = useMemo(() => projectDesignPlacementParameters(work, frameId, nodeId), [work, frameId, nodeId]);
  const [failure, setFailure] = useState<{ key: string; message: string }>();
  if (!fields.length) return null;
  const edited = fields.filter(field => field.edited).length;
  const commit = (key: string, value: DesignParameterValue | File | undefined) => {
    setFailure(undefined);
    void onParameter(key, value).catch(async (error: unknown) => setFailure({ key,
      message: await refusalText(error, say('plugins.design.ui.theParameterCouldNotBe', 'The parameter could not be saved.')),
    }));
  };
  return (
    <div ref={region} className="dce-sec dce-libparams" role="region" aria-label={say('plugins.design.ui.parameters', 'Parameters')}>
      <DesignStylesheet css={DESIGN_PARAMETER_FIELD_CSS} />
      <div className="dce-sh">
        <span className="t">{say('plugins.design.ui.parameters', 'Parameters')}</span>
        {edited > 0 ? <span className="dce-hint">{say('plugins.design.ui.edited', '{edited} edited', { edited })}</span> : null}
      </div>
      <p className="dce-hint dce-libonly"><DesignIcon name="sliders" size={14} />{say('plugins.design.ui.thisPlacementOnlyLibraryUpdates', 'This placement only. Library updates keep these values.')}</p>
      {fields.map(({ parameter, value, edited: fieldEdited }) => (
        <div key={parameter.key} data-library-parameter={parameter.key}>
          <DesignParameterField key={parameter.kind === 'text' && typeof value === 'string' ? value : undefined}
            parameter={parameter} work={work} value={value}
            error={failure?.key === parameter.key ? failure.message : undefined}
            resolveAsset={resolveAsset} placement
            note={fieldEdited ? (
              <span className="dcf-edited">
                <i aria-hidden="true" />{say('plugins.design.ui.edited2', 'Edited')}
                <button type="button" className="dce-ib" aria-label={say('plugins.design.ui.reset', 'Reset {label}', { label: parameter.label })}
                  title={say('plugins.design.ui.reset', 'Reset {label}', { label: parameter.label })}
                  onClick={() => commit(parameter.key, undefined)}><DesignIcon name="restore" size={12} /></button>
              </span>
            ) : undefined}
            onValue={next => commit(parameter.key, next)} onImage={file => commit(parameter.key, file)} />
        </div>
      ))}
    </div>
  );
}

/** Pill, popover and sheet geometry on the Studio's own control metrics (DESIGN.md flow sheet: 560 wide, question head). */
export const DESIGN_LIBRARY_CSS = `
.dce-libswap-art{display:block;flex:0 0 80px;overflow:hidden;pointer-events:none}
.dce-libparams{display:flex;flex-direction:column;gap:12px}
.dce-libparams > .dce-hint{margin:0}
.dce-libpill{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 10px;border-radius:999px;background:var(--dce-row-sel);font-size:var(--dce-label-size);font-weight:var(--dce-medium);white-space:nowrap}
.dce-libpill:hover{background:color-mix(in srgb,var(--dce-text) 9%,transparent)}
.dce-libpill i,.dce-libdot{width:6px;height:6px;border-radius:50%;background:var(--happier-plugin-color-orange,#E0890B);flex:none}
.dce-lr .dce-libdot{margin:0 6px}
.dce-libpop{width:352px;padding:0;border-radius:14px;display:flex;flex-direction:column}
.dce-libhead{display:flex;flex-direction:column;gap:2px;padding:14px 16px 8px}
.dce-libhead b{font-weight:var(--dce-semi)}
.dce-libhead span,.dce-librow .x span,.dce-libfoot span{color:var(--dce-text2);font-size:var(--dce-meta-size);line-height:var(--dce-meta-line)}
.dce-librows{display:flex;flex-direction:column;padding:0 8px 8px}
.dce-librow{display:flex;align-items:center;gap:10px;padding:8px}
.dce-librow .g{width:28px;height:28px;border-radius:8px;display:grid;place-items:center;background:var(--dce-field);color:var(--dce-text2);flex:none}
.dce-librow .x{flex:1;min-width:0;display:flex;flex-direction:column}
.dce-librow .x b{font-weight:var(--dce-medium);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dce-librow .dce-btn,.dce-libfoot .dce-btn{height:28px;padding:0 10px}
.dce-btn.secondary{box-shadow:inset 0 0 0 1px var(--dce-border);background:var(--dce-base)}
.dce-libfoot{display:flex;align-items:center;gap:12px;padding:12px 16px;border-top:1px solid var(--dce-divider)}
.dce-libfoot span{flex:1}
.dce-libmodal{position:fixed;inset:0;z-index:60;display:grid;place-items:center;background:color-mix(in srgb,#000 32%,transparent);padding:24px}
.dce-libmodal > .dce-libsave{width:min(560px,100%);max-height:100%;overflow:auto;border-radius:20px;background:var(--dce-float);box-shadow:var(--dce-rim);user-select:text}
.dce-libsave-head{position:relative;display:flex;flex-direction:column;align-items:center;gap:6px;padding:20px 48px 4px;text-align:center}
.dce-libsave-head h2{margin:0;font-size:28px;line-height:34px;font-weight:600;letter-spacing:-.01em}
.dce-libsave-head p{margin:0;max-width:440px;color:var(--dce-text2)}
.dce-libsave-head .dce-ib{position:absolute;top:12px;right:12px}
.dce-libsave-body{display:flex;flex-direction:column;gap:16px;padding:20px 24px 8px}
.dce-fld{display:flex;flex-direction:column;gap:4px;min-width:0}
.dce-lbl{font-size:14px;line-height:20px;font-weight:var(--dce-medium)}
.dce-libcount{display:flex;justify-content:space-between}
.dce-libcount span{color:var(--dce-text2);font-weight:var(--dce-regular)}
.dce-fbox{box-sizing:border-box;border:0;display:flex;align-items:center;gap:8px;width:100%;height:var(--dce-control-h);padding:0 8px 0 12px;border-radius:var(--dce-control-r);background:var(--dce-base);box-shadow:inset 0 0 0 1px var(--dce-divider);font:inherit;color:inherit;text-align:left}
select.dce-fbox{appearance:none;padding-right:28px;background-repeat:no-repeat;background-position:right 8px center;background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%238e8e93' stroke-width='2.4' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E")}
.dce-fbox:focus-visible,.dce-fbox:focus{outline:var(--dce-focus-w) solid var(--dce-sel);outline-offset:var(--dce-focus-gap)}
.dce-fbox.quiet{color:var(--dce-text2)}
.dce-fbox .v{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dce-fbox em,.dce-libdest em{font-style:normal;color:var(--dce-text3)}
/* The open picker needs to paint above its sibling fields in the hosted form. */
.dce-lib-destination:has(.dce-libdest){position:relative;z-index:1}
.dce-libdest{max-height:240px;overflow-y:auto;max-width:100%;width:var(--dce-menu-w,360px);padding:4px;border-radius:12px;display:flex;flex-direction:column;gap:1px}
.dce-libdest .dce-mi2[aria-checked=true]{font-weight:var(--dce-medium);background:var(--dce-row-sel)}
.dce-libfields{display:flex;flex-direction:column;padding:6px 14px;border-radius:12px;box-shadow:inset 0 0 0 1px var(--dce-divider)}
.dce-libparam{display:flex;align-items:center;gap:12px;padding:8px 0;color:var(--dce-text2)}
.dce-libparam .dce-switch{margin-left:auto}
.dce-libnew{margin-top:4px;border-top:1px solid var(--dce-divider);padding-top:4px;display:flex;flex-direction:column;gap:1px}
.dce-libparam .x{display:flex;flex-direction:column;min-width:0}
.dce-libparam b{color:var(--dce-text);font-weight:var(--dce-regular);font-size:14px;line-height:20px}
.dce-libparam .x span::first-letter{text-transform:uppercase}
.dce-libparam .x span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:var(--dce-meta-size);line-height:var(--dce-meta-line)}
.dce-hint{color:var(--dce-text2);font-size:var(--dce-meta-size);line-height:var(--dce-meta-line)}
.dce-libins{display:flex;flex-direction:column;gap:8px;margin:0 16px 12px}
.dce-libins .dce-hint,.dce-libonly{margin:0}
.dce-sheet .dce-libins{margin:10px 0 0}
.dce-libins-actions{display:flex;flex-wrap:wrap;gap:6px}
.dce-libins-actions .dce-btn{flex:1 0 auto;justify-content:center;height:30px;gap:4px;padding:0 6px;font-size:var(--dce-meta-size)}
.dce-libins-actions > .dce-crumbw{display:flex;flex:1 0 auto}
.dce-libins-actions .n{min-width:16px;padding:0 4px;border-radius:8px;background:var(--dce-field);color:var(--dce-text2);font-size:var(--dce-micro-size);line-height:16px;text-align:center;font-variant-numeric:tabular-nums}
.dce-libins-behind{display:flex;align-items:center;gap:10px;padding:8px 8px 8px 12px;border-radius:10px;background:color-mix(in srgb,var(--happier-plugin-color-orange,#E0890B) 12%,transparent)}
.dce-libins-behind > i{flex:none;width:7px;height:7px;border-radius:50%;background:var(--happier-plugin-color-orange,#E0890B)}
.dce-libins-behind .x{flex:1;min-width:0;display:flex;flex-direction:column}
.dce-libins-behind .x b{font-weight:var(--dce-semi);color:var(--dce-text)}
.dce-libins-behind .x span{font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text2)}
.dce-libins-behind .dce-btn{height:28px;padding:0 10px;font-size:var(--dce-body-size)}
.dce-libonly{display:flex;align-items:flex-start;gap:8px}
.dce-libonly svg{flex:none;margin-top:1px}
.dce-liberr{margin:0;color:var(--happier-plugin-color-danger,#D70015)}
.dce-libsave-foot{display:flex;align-items:center;gap:8px;padding:16px 24px 20px}
.dce-libsave-foot .note{flex:1;min-width:0;color:var(--dce-text2);font-size:var(--dce-meta-size)}
.dce-touch .dce-libsave-head{padding:8px 20px 4px}
.dce-touch .dce-libsave-head .dce-ib{display:none}
.dce-touch .dce-libsave-body{padding:16px 20px 8px}
.dce-touch .dce-libsave-foot{padding:12px 20px 20px}
.dce-touch .dce-libsave-foot .note,.dce-touch .dce-libsave-foot .ghost{display:none}
.dce-touch .dce-libsave-foot .primary{flex:1;justify-content:center;height:44px}
`;
