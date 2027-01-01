import { useFirstSeen } from './useFirstSeen.js';
/**
 * The one Insert panel: docked beside the canvas on desktop, the same categories in a sheet on phone, and the media
 * categories alone while replacing an image. It only presents; the editor's insertion owner writes every choice.
 */
import type { ArtifactRevisionV1 } from '@happier-dev/plugin-sdk/resources';
import type { JSX } from 'react';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';

import type { decodeDesignPackageV1 } from '../../artifacts/designPackageV1.js';
import { DESIGN_IMAGE_MIME_TYPES, type DesignMediaSourceIntakeItem } from '../../artifacts/designMediaImport.js';
import type { DesignWorkV1 } from '../../artifacts/designWorkV1.js';
import { errorMessage } from '../designMessages.js';
import { DesignFramePreview, designImageResolver, type DesignImageResolver } from '../designPanelCard.js';
import type { DesignShapeKind } from './designLayerCommands.js';
import { DesignIcon, type DesignIconName } from './designIcons.js';
import { DesignMenu } from './DesignMenu.js';
import {
  acquireDesignMedia, useDesignMediaSearch, useDesignMediaSources,
  type DesignBrowseMedia, type DesignMediaCollection, type DesignMediaItem, type DesignMediaKind, type DesignMediaSource,
} from './designInsertSources.js';
import type { DesignLibraryControls, DesignLibraryImage, DesignLibraryInsertItem } from './DesignLibrary.js';
import { DESIGN_TEXTURES, designTextureBytes, designTextureUrl } from './designTextures.js';
import { say, sayCount, designLocale } from '../designText.js';

export type DesignInsertCategory = 'templates' | 'components' | 'photos' | 'icons' | 'illustrations' | 'stickers' | 'textures' | 'uploads';

const CATEGORIES: ReadonlyArray<readonly [DesignInsertCategory, DesignIconName, string]> = [
  ['templates', 'template', say('plugins.design.ui.templates', 'Templates')],
  ['components', 'component', say('plugins.design.ui.components', 'Components')],
  ['photos', 'image', say('plugins.design.ui.photos', 'Photos')],
  ['icons', 'shapes', say('plugins.design.ui.iconsAndShapes', 'Icons and shapes')],
  ['illustrations', 'illustration', say('plugins.design.ui.illustrations', 'Illustrations')],
  ['stickers', 'badge', say('plugins.design.ui.stickers', 'Stickers')],
  ['textures', 'texture', say('plugins.design.ui.textures', 'Textures')],
  ['uploads', 'upload', say('plugins.design.ui.yourUploads', 'Your uploads')],
];
/** What can stand in for an image: one picture with its own credit. */
export const designReplaceCategories: ReadonlySet<DesignInsertCategory> = new Set(['photos', 'icons', 'illustrations', 'stickers', 'textures', 'uploads']);

const SHAPES: ReadonlyArray<readonly [DesignShapeKind, DesignIconName, string, string?]> = [
  ['rectangle', 'box', say('plugins.design.ui.rectangle', 'Rectangle'), 'R'],
  ['ellipse', 'circle', say('plugins.design.ui.circle', 'Circle'), 'O'],
  ['line', 'line', say('plugins.design.ui.line', 'Line')],
  ['arrow', 'arrowShape', say('plugins.design.ui.arrow', 'Arrow')],
  ['star', 'star', say('plugins.design.ui.star', 'Star')],
  ['badge', 'badge', say('plugins.design.ui.badge', 'Badge')],
  ['button', 'button', say('plugins.design.ui.button', 'Button')],
  ['stack', 'autoV', say('plugins.design.ui.verticalStack', 'Vertical stack')],
];

type WorkMedia = Pick<ReturnType<typeof decodeDesignPackageV1>, 'assets' | 'fontFaces'>;
/** This Work's own images, when the editor holds them. */
type OwnMedia = Readonly<{ assets?: WorkMedia['assets'] | undefined }>;
export type DesignInsertTemplate = Readonly<{ id: string; title: string; project: boolean }>;
type DesignInsertTemplateChoice = Readonly<{ id: string; label: string; revision: ArtifactRevisionV1; frameIds?: readonly string[] }>;
export type DesignInsertTemplateWork = Readonly<{ work: DesignWorkV1; revision: ArtifactRevisionV1; media?: WorkMedia }>;

/** What the mount can list for this Work; an absent reader leaves its category out. */
export type DesignInsertSources = Readonly<{
  checkoutUploads?: (signal: AbortSignal) => Promise<WorkMedia['assets'] | undefined>;
  browse?: DesignBrowseMedia;
  templates?: Readonly<{
    list(signal: AbortSignal): Promise<readonly DesignInsertTemplate[]>;
    read(id: string, signal: AbortSignal): Promise<DesignInsertTemplateWork>;
    /** Copies the frames onto the page; resolves with the first copy once the Work shows it. */
    insert(template: DesignInsertTemplateChoice, pageId: string | null): Promise<string | undefined>;
  }>;
}>;

/** The editor's writers. Each resolves once the Work holds the choice, and `false` means nothing was placed. */
export type DesignInsertCommands = Readonly<{
  shape(kind: DesignShapeKind): void;
  media?(item: DesignMediaSourceIntakeItem, workAssetId?: string): Promise<boolean>;
  file?(file: File): Promise<boolean>;
  block?(block: DesignLibraryInsertItem): Promise<boolean>;
  template?(template: DesignInsertTemplateChoice): Promise<boolean>;
  importAssets?(): void;
}>;

export type DesignInsertReplace = Readonly<{ frameId: string; layerId: string; layer: string; frame: string }>;

export function designInsertCategories(sources: DesignInsertSources, commands: DesignInsertCommands, replacing: boolean) {
  const offered: Record<DesignInsertCategory, boolean> = {
    templates: Boolean(sources.templates && commands.template), components: Boolean(commands.block), icons: !replacing || Boolean(sources.browse),
    photos: Boolean(commands.media && sources.browse), illustrations: Boolean(commands.media && sources.browse),
    stickers: Boolean(commands.media && sources.browse), textures: Boolean(commands.media), uploads: Boolean(commands.file),
  };
  return CATEGORIES.filter(([id]) => offered[id] && (!replacing || designReplaceCategories.has(id)));
}


/** Places one tile at a time and keeps what happened in the panel's foot, where the next choice replaces it. */
type Place = Readonly<{
  pending: string | null;
  run(key: string, label: string, act: () => Promise<unknown>): void;
}>;

function Tile(props: {
  label: string;
  title?: string;
  /** `card` and `page` carry their name below; `page` has a screen's proportions. */
  shape?: 'card' | 'page' | 'photo' | 'square' | 'icon';
  pending?: boolean;
  disabled?: boolean;
  badge?: string | undefined;
  byline?: string | undefined;
  meta?: ReactNode;
  children: ReactNode;
  onPress: () => void;
}) {
  const { shape = 'card' } = props;
  return (
    <button type="button" className={`dci-tile ${shape}`} aria-label={props.title ?? props.label} title={props.title ?? props.label}
      aria-busy={props.pending || undefined} aria-disabled={props.disabled || undefined} onClick={() => { if (!props.disabled) props.onPress(); }}>
      <span className="pv">
        {props.children}
        {props.badge ? <i className="bdg">{props.badge}</i> : null}
        {props.byline ? <span className="by">{props.byline}</span> : null}
        {props.pending ? <span className="wait"><i className="dce-spin" /></span> : null}
      </span>
      {shape === 'card' || shape === 'page' ? <b>{props.label}</b> : null}
      {props.meta ? <span className="meta">{props.meta}</span> : null}
    </button>
  );
}

function Section({ title, count, rights, grid, children }: {
  title?: string;
  count?: number | undefined;
  rights?: DesignMediaCollection['rights'] | undefined;
  grid: 'two' | 'three' | 'icons' | 'shapes';
  children: ReactNode;
}) {
  return (
    <section className="dci-sec" aria-label={title}>
      {title ? (
        <div className="dci-sub">
          <span>{title}</span>
          {count !== undefined ? <em>{count.toLocaleString(designLocale() ?? 'en')}</em> : null}
          {rights ? rights.termsUrl
            ? <a href={rights.termsUrl} target="_blank" rel="noreferrer" aria-label={say('plugins.design.ui.licence2', '{title} licence: {label}', { title, label: rights.label })}>{rights.label}</a>
            : <i>{rights.label}</i> : null}
        </div>
      ) : null}
      <div className={`dci-grid ${grid}`}>{children}</div>
    </section>
  );
}

function Empty({ title, body, action }: { title: string; body?: ReactNode; action?: ReactNode }) {
  return <div className="dci-empty" role="status"><b>{title}</b>{body ? <p>{body}</p> : null}{action}</div>;
}

/** `retry` is absent where trying again can't change the answer. */
function Failure({ message, retry }: { message: string; retry: (() => void) | undefined }) {
  return <div className="dci-empty" role="alert"><p>{message}</p>
    {retry ? <button type="button" className="dce-btn secondary" onClick={retry}>{say('plugins.design.ui.tryAgain2', 'Try again')}</button> : null}</div>;
}

function Waiting({ grid, count }: { grid: 'two' | 'three' | 'icons' | 'pages'; count: number }) {
  return <div className={`dci-grid ${grid} wait`} role="status" aria-label={say('plugins.design.ui.loading', 'Loading')}>
    {Array.from({ length: count }, (_, index) => <i key={index} className="dci-ph" />)}</div>;
}

function SearchField({ value, onChange, label, autoFocus }: { value: string; onChange: (value: string) => void; label: string; autoFocus: boolean }) {
  return (
    <label className="dci-search">
      <DesignIcon name="search" size={14} />
      <input type="search" value={value} placeholder={label} aria-label={label} autoFocus={autoFocus}
        onChange={event => onChange(event.currentTarget.value)} />
    </label>
  );
}

/** One-colour SVG art follows the panel's ink (so a black icon shows on dark); anything else draws as itself. */
function tintable(url: string) {
  const data = /^data:image\/svg\+xml(?:;(?!base64,)[^;,]*)*(;base64)?,(.*)$/su.exec(url);
  if (!data) return false;
  try { return (data[1] ? atob(data[2]!) : decodeURIComponent(data[2]!)).includes('currentColor'); } catch { return false; }
}

function Preview({ url, glyph }: { url: string | undefined; glyph: DesignIconName }) {
  const [broken, setBroken] = useState(false);
  if (!url || broken) return <span className="none"><DesignIcon name={glyph} size={18} /></span>;
  if (tintable(url)) return <i className="ink" style={{ maskImage: `url("${url.replaceAll('"', '%22')}")` }} />;
  return <img src={url} alt="" loading="lazy" decoding="async" draggable={false} onError={() => setBroken(true)} />;
}

/* ───────── media categories ───────── */

type MediaCategory = 'photos' | 'icons' | 'illustrations' | 'stickers';
const MEDIA: Record<MediaCategory, Readonly<{
  kinds: readonly DesignMediaKind[];
  noun: string;
  glyph: DesignIconName;
  grid: 'two' | 'three' | 'icons';
  tile: 'card' | 'photo' | 'square' | 'icon';
}>> = {
  photos: { kinds: ['photo'], noun: say('plugins.design.ui.photos2', 'photos'), glyph: 'image', grid: 'two', tile: 'photo' },
  icons: { kinds: ['icon'], noun: say('plugins.design.ui.icons', 'icons'), glyph: 'shapes', grid: 'icons', tile: 'icon' },
  illustrations: { kinds: ['illustration'], noun: say('plugins.design.ui.illustrations2', 'illustrations'), glyph: 'illustration', grid: 'two', tile: 'card' },
  stickers: { kinds: ['sticker'], noun: say('plugins.design.ui.stickers2', 'stickers'), glyph: 'badge', grid: 'three', tile: 'square' },
};

function MediaTile({ item, source, media, place, onPick }: {
  item: DesignMediaItem;
  source: DesignMediaSource;
  media: (typeof MEDIA)[MediaCategory];
  place: Place;
  onPick: (source: DesignMediaSource, item: DesignMediaItem) => void;
}) {
  const key = `${source.sourceId}:${item.itemRef}`;
  return (
    <Tile label={item.label} shape={media.tile} pending={place.pending === key} disabled={place.pending !== null}
      {...(item.credit ? { title: `${item.label} · ${item.credit.text}` } : {})}
      byline={media.tile === 'photo' ? item.credit?.text : undefined}
      badge={source.kind === 'gif' ? 'GIF' : undefined}
      onPress={() => onPick(source, item)}>
      <Preview url={item.previewUrl} glyph={media.glyph} />
    </Tile>
  );
}

/** What placing from this source does, in one quiet line. */
function sourcePolicy(source: DesignMediaSource) {
  return source.delivery === 'linked'
    ? { glyph: 'link' as const, text: say('plugins.design.ui.linkedFromTheImageStays', 'Linked from {name}. The image stays on {name2} and the credit travels with it.', { name: source.name, name2: source.name }) }
    : { glyph: 'copy' as const, text: say('plugins.design.ui.copiedIntoThisDesignWhen', 'Copied into this design when placed. Any credit is kept with it.') };
}

function MediaPane({ category, browse, place, onPick, lead, upload, autoFocus, onFoot }: {
  category: MediaCategory;
  browse: DesignBrowseMedia;
  place: Place;
  onPick: (source: DesignMediaSource, item: DesignMediaItem) => void;
  /** Rows that stay above the results (the shapes). */
  lead?: ReactNode;
  upload?: (() => void) | undefined;
  autoFocus: boolean;
  onFoot: (foot: ReturnType<typeof sourcePolicy> | null) => void;
}) {
  const media = MEDIA[category];
  const [query, setQuery] = useState('');
  const [chosen, setChosen] = useState<string>();
  const [collection, setCollection] = useState<string>();
  const listing = useDesignMediaSources(browse, media.kinds);
  const keyOf = (source: DesignMediaSource) => `${source.kind}:${source.sourceId}`;
  const source = listing.sources?.find(row => keyOf(row) === chosen) ?? listing.sources?.[0];
  const results = useDesignMediaSearch(browse, source, query.trim(), collection);
  const delivery = source && `${source.delivery}:${source.name}`;
  useEffect(() => {
    onFoot(source ? sourcePolicy(source) : null);
    return () => onFoot(null);
    // The line reads only the source's name and delivery.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [delivery, onFoot]);
  const groups = results.collections
    .map(entry => ({ entry, items: results.items.filter(item => item.collection === entry.id) }))
    .filter(group => group.items.length > 0);
  const grouped = new Set(groups.map(group => group.entry.id));
  const loose = results.items.filter(item => item.collection === undefined || !grouped.has(item.collection));
  const tile = (item: DesignMediaItem) => source
    ? <MediaTile key={item.itemRef} item={item} source={source} media={media} place={place} onPick={onPick} /> : null;
  const offlineOnly = category === 'icons' && listing.sources?.length && listing.sources.every(row => row.offline);
  const chosenCollection = results.collections.find(entry => entry.id === collection);
  let body: ReactNode;
  if (listing.error) body = <Failure message={listing.error} retry={listing.retry} />;
  else if (listing.sources && !source) {
    body = <Empty title={say('plugins.design.ui.noHereYet', 'No {noun} here yet', { noun: media.noun })}
      body={say('plugins.design.ui.noSourceIsOnFor', 'No {noun} source is on for this Home and no {noun2} pack is installed. Packs you add from the Store appear here.', { noun: media.noun, noun2: media.noun })}
      {...(upload ? { action: <button type="button" className="dce-btn secondary" onClick={upload}><DesignIcon name="upload" />{say('plugins.design.ui.upload', 'Upload…')}</button> } : {})} />;
  } else if (results.error && !results.items.length) body = <Failure message={results.error} retry={results.retry} />;
  else if (!results.settled) body = <Waiting grid={media.grid} count={media.grid === 'icons' ? 24 : 6} />;
  else if (!results.items.length) {
    body = results.query
      ? <Empty title={say('plugins.design.ui.noMatch', 'No {noun} match', { noun: media.noun })} body={say('plugins.design.ui.nothingInIsCalledTry', 'Nothing in {name} is called “{query}”. Try a shorter word.', { name: chosenCollection?.title ?? source?.name ?? '', query: results.query })} />
      : <Empty title={source?.offline ? say('plugins.design.ui.noHereYet', 'No {noun} here yet', { noun: media.noun }) : say('plugins.design.ui.search', 'Search {name}', { name: source?.name ?? '' })}
          body={source?.offline ? say('plugins.design.ui.noSourceIsOnFor', 'No {noun} source is on for this Home and no {noun2} pack is installed. Packs you add from the Store appear here.', { noun: media.noun, noun2: media.noun }) : say('plugins.design.ui.typeAWordToFind', 'Type a word to find {noun}.', { noun: media.noun })}
          {...(source?.offline && upload ? { action: <button type="button" className="dce-btn secondary" onClick={upload}><DesignIcon name="upload" />{say('plugins.design.ui.upload', 'Upload…')}</button> } : {})} />;
  } else {
    body = (
      <div className="dci-results" aria-busy={results.loading || undefined}>
        {groups.map(({ entry, items }) => (
          <Section key={entry.id} title={entry.title} count={entry.itemCount ?? items.length} rights={entry.rights} grid={media.grid}>
            {items.map(tile)}
          </Section>
        ))}
        {loose.length ? <Section {...(groups.length ? { title: say('plugins.design.ui.more', 'More') } : {})} grid={media.grid}>{loose.map(tile)}</Section> : null}
        {results.error ? <Failure message={results.error} retry={results.retry} /> : null}
        {results.nextCursor ? <button type="button" className="dce-btn secondary dci-more" disabled={results.loading} onClick={results.more}>
          {results.loading ? <i className="dce-spin" /> : null}{say('plugins.design.ui.showMore', 'Show more')}</button> : null}
      </div>
    );
  }
  return (
    <>
      {listing.sources && listing.sources.length > 1 ? (
        <div className="dce-seg" role="radiogroup" aria-label={say('plugins.design.ui.source', 'Source')}>
          {listing.sources.map(row => (
            <button key={keyOf(row)} type="button" role="radio" aria-checked={row === source} className={row === source ? 'on' : ''}
              onClick={() => { setChosen(keyOf(row)); setCollection(undefined); }}>{row.name}</button>
          ))}
        </div>
      ) : null}
      {source ? <SearchField value={query} onChange={setQuery} autoFocus={autoFocus} label={say('plugins.design.ui.search', 'Search {name}', { name: chosenCollection?.title ?? (source.offline ? media.noun : source.name) })} /> : null}
      <div className="dci-scroll">
        {lead}
        {offlineOnly ? <p className="dci-quiet"><DesignIcon name="info" size={14} />
          <span>{say('plugins.design.ui.onlineIconSearchIsOff', 'Online icon search is off on this Home. These icons work offline.')}</span></p> : null}
        {results.collections.length > 1 ? (
          <div className="dci-chips" role="radiogroup" aria-label={category === 'icons' ? say('plugins.design.ui.iconSet', 'Icon set') : say('plugins.design.ui.pack', 'Pack')}>
            {[{ id: undefined, title: say('plugins.design.ui.all', 'All') }, ...results.collections].map(entry => (
              <button key={entry.id ?? ''} type="button" role="radio" aria-checked={collection === entry.id}
                className={collection === entry.id ? 'on' : ''} onClick={() => setCollection(entry.id)}>{entry.title}</button>
            ))}
          </div>
        ) : null}
        {body}
      </div>
    </>
  );
}

/* ───────── templates ───────── */

type OpenedTemplate = Readonly<{ work: DesignWorkV1; revision: ArtifactRevisionV1; frameIds: readonly string[]; fonts: WorkMedia['fontFaces'] | undefined; resolveAsset: DesignImageResolver }>;

function TemplatePreview({ opened, frameId }: { opened: OpenedTemplate; frameId: string | undefined }) {
  return frameId ? <span className="frame"><DesignFramePreview work={opened.work} frameId={frameId} modeId={opened.work.frames[frameId]?.modeId ?? null}
    height={120} resolveAsset={opened.resolveAsset} {...(opened.fonts ? { fonts: opened.fonts } : {})} /></span>
    : <span className="none"><DesignIcon name="template" size={18} /></span>;
}

function TemplateTile({ template, opened, failed, onSeen, place, onPress }: {
  template: DesignInsertTemplate;
  opened: OpenedTemplate | undefined;
  failed: boolean;
  onSeen: () => void;
  place: Place;
  onPress: () => void;
}) {
  const ref = useFirstSeen(onSeen);
  return (
    <div ref={ref} className="dci-cell">
      <Tile label={template.title} shape="page" pending={place.pending === template.id}
        title={`${template.title}${failed ? say('plugins.design.ui.couldNotBeRead', ' · Could not be read') : ''}`}
        disabled={place.pending !== null || (!failed && (!opened || opened.frameIds.length === 0))} onPress={onPress}
        meta={failed ? say('plugins.design.ui.couldNotBeRead2', 'Could not be read') : opened && opened.frameIds.length !== 1 ? sayCount(opened.frameIds.length, ['plugins.design.ui.1Frame', '1 frame'], ['plugins.design.ui.frames', '{count} frames']) : null}>
        {opened ? <TemplatePreview opened={opened} frameId={opened.frameIds[0]} />
          : <i className={failed ? 'none' : 'dci-ph fill'} />}
      </Tile>
    </div>
  );
}

function TemplatesPane({ templates, place, onInsert, autoFocus }: {
  templates: NonNullable<DesignInsertSources['templates']>;
  place: Place;
  onInsert: NonNullable<DesignInsertCommands['template']>;
  autoFocus: boolean;
}) {
  const [rows, setRows] = useState<readonly DesignInsertTemplate[]>();
  const [error, setError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState('');
  const [chosen, setChosen] = useState<'project' | 'personal'>();
  const [openId, setOpenId] = useState<string>();
  const [opened, setOpened] = useState<ReadonlyMap<string, OpenedTemplate | 'failed'>>(new Map());
  const lifetime = useRef<AbortController>(undefined);
  useEffect(() => {
    const request = new AbortController();
    lifetime.current = request;
    setError(undefined);
    void templates.list(request.signal).then(listed => { if (!request.signal.aborted) setRows(listed); }, (reason: unknown) => {
      if (!request.signal.aborted) setError(errorMessage(reason, say('plugins.design.ui.yourDesignsCouldNotBe', 'Your designs could not be listed.')));
    });
    return () => request.abort();
  }, [templates, attempt]);
  const read = (id: string) => {
    const signal = lifetime.current?.signal;
    if (!signal || (opened.has(id) && opened.get(id) !== 'failed')) return;
    const settle = (value: OpenedTemplate | 'failed') => { if (!signal.aborted) setOpened(current => new Map(current).set(id, value)); };
    void templates.read(id, signal).then(({ work, media, revision }) => settle({
      work, revision, fonts: media?.fontFaces, resolveAsset: designImageResolver(() => media?.assets),
      frameIds: Object.keys(work.nodes).filter(nodeId => work.frames[nodeId] !== undefined),
    }), () => settle('failed'));
  };
  const insert = (template: DesignInsertTemplate, preview: OpenedTemplate, label: string, key: string, frameIds?: readonly string[]) =>
    place.run(key, label, () => onInsert({ id: template.id, label, revision: preview.revision, ...(frameIds ? { frameIds } : {}) }));
  // A design without frames has nothing to copy in, so it is no template once its read shows that.
  const usable = rows?.filter(row => { const value = opened.get(row.id); return !value || value === 'failed' || value.frameIds.length > 0; });
  const inProject = usable?.filter(row => row.project) ?? [];
  const personal = usable?.filter(row => !row.project) ?? [];
  const both = inProject.length > 0 && personal.length > 0;
  const scope = both ? chosen ?? 'project' : inProject.length ? 'project' : 'personal';
  const needle = query.trim().toLowerCase();
  const shown = (scope === 'project' ? inProject : personal).filter(row => !needle || row.title.toLowerCase().includes(needle));
  const openRow = rows?.find(row => row.id === openId);
  const openWork = openId ? opened.get(openId) : undefined;
  if (openRow && openWork && openWork !== 'failed') {
    return (
      <div className="dci-scroll">
        <div className="dci-back">
          <button type="button" className="dce-ib" aria-label={say('plugins.design.ui.backToTemplates', 'Back to templates')} onClick={() => setOpenId(undefined)}><DesignIcon name="back" /></button>
          <b>{openRow.title}</b>
          <button type="button" className="dce-btn secondary" disabled={place.pending !== null}
            onClick={() => insert(openRow, openWork, openRow.title, openRow.id)}>{say('plugins.design.ui.insertAll', 'Insert all {count}', { count: openWork.frameIds.length })}</button>
        </div>
        <Section title={say('plugins.design.ui.frames3', 'Frames')} count={openWork.frameIds.length} grid="two">
          {openWork.frameIds.map(frameId => {
            const label = openWork.work.nodes[frameId]?.title || say('plugins.design.ui.frame', 'Frame');
            return <Tile key={frameId} label={label} shape="page" pending={place.pending === frameId} disabled={place.pending !== null}
              onPress={() => insert(openRow, openWork, label, frameId, [frameId])}><TemplatePreview opened={openWork} frameId={frameId} /></Tile>;
          })}
        </Section>
      </div>
    );
  }
  return (
    <>
      {both ? (
        <div className="dce-seg" role="radiogroup" aria-label={say('plugins.design.ui.source', 'Source')}>
          {([['project', say('plugins.design.ui.thisProject', 'This Project')], ['personal', say('plugins.design.ui.yours', 'Yours')]] as const).map(([id, label]) => (
            <button key={id} type="button" role="radio" aria-checked={scope === id} className={scope === id ? 'on' : ''} onClick={() => setChosen(id)}>{label}</button>
          ))}
        </div>
      ) : null}
      {usable?.length ? <SearchField value={query} onChange={setQuery} label={say('plugins.design.ui.searchTemplates', 'Search templates')} autoFocus={autoFocus} /> : null}
      <div className="dci-scroll">
        {error ? <Failure message={error} retry={() => setAttempt(value => value + 1)} />
          : !rows ? <Waiting grid="pages" count={6} />
            : !usable?.length ? <Empty title={say('plugins.design.ui.noTemplatesYet', 'No templates yet')} body={say('plugins.design.ui.anyOtherDesignInThis', 'Any other design in this Project, and your own designs, can be used as a template. They appear here once you have more than this one.')} />
              : !shown.length ? <Empty title={say('plugins.design.ui.noTemplatesMatch', 'No templates match')} body={say('plugins.design.ui.noDesignIsCalledTry', 'No design is called “{trim}”. Try a shorter word.', { trim: query.trim() })} />
                : <Section title={scope === 'project' ? say('plugins.design.ui.templatesInThisProject', 'Templates in this Project') : say('plugins.design.ui.yourTemplates', 'Your templates')} count={shown.length} grid="two">
                  {shown.map(row => {
                    const value = opened.get(row.id);
                    const work = value === 'failed' ? undefined : value;
                    return <TemplateTile key={row.id} template={row} opened={work} failed={value === 'failed'} place={place}
                      onSeen={() => read(row.id)} onPress={() => {
                        if (value === 'failed') { read(row.id); return; }
                        if (work && work.frameIds.length > 1) setOpenId(row.id);
                        else if (work) insert(row, work, row.title, row.id);
                      }} />;
                  })}
                </Section>}
      </div>
    </>
  );
}

/* ───────── components ───────── */

type LibraryInsert = NonNullable<DesignLibraryControls['insert']>;
type LibraryContents = Awaited<ReturnType<LibraryInsert['open']>>;
type LibraryBlock = LibraryContents['blocks'][number];

function ComponentTile({ block, place, late, work, onPress, readPreview }: {
  block: LibraryBlock;
  place: Place;
  late: DesignLibraryControls['behind'];
  work: DesignWorkV1;
  onPress: () => void;
  readPreview: () => Promise<ReactNode>;
}) {
  const [preview, setPreview] = useState<ReactNode>(block.preview);
  const active = useRef(true);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  const ref = useFirstSeen(() => { if (!block.preview) void readPreview().then(value => { if (active.current) setPreview(value); }, () => undefined); });
  return <div ref={ref} className="dci-cell"><Tile label={block.title} title={`${block.title}${late.length ? say('plugins.design.ui.updateAvailable2', ' · Update available') : ''}`}
    pending={place.pending === block.id} disabled={place.pending !== null} onPress={onPress}
    meta={late.length ? <><span className="upd">{say('plugins.design.ui.updateAvailable3', 'Update available')}</span>{late.map(row =>
      `${work.nodes[row.frameId]?.title || say('plugins.design.ui.frame', 'Frame')} · v${row.revision} → v${row.latest}`).join(', ')}</> : null}>
    {preview ? <span className="frame" aria-hidden="true">{preview}</span> : <span className="none"><DesignIcon name="component" size={18} /></span>}
  </Tile></div>;
}

function ComponentsPane({ insert, behind, work, place, onInsert, autoFocus }: {
  insert: LibraryInsert;
  behind: DesignLibraryControls['behind'];
  work: DesignWorkV1;
  place: Place;
  onInsert: NonNullable<DesignInsertCommands['block']>;
  autoFocus: boolean;
}) {
  const [catalog, setCatalog] = useState<Awaited<ReturnType<LibraryInsert['destinations']>>>();
  const [paging, setPaging] = useState<Readonly<{ loading: boolean; error?: string }>>({ loading: false });
  const catalogRequest = useRef<AbortController>(undefined);
  const [chosen, setChosen] = useState<string>();
  const [blocks, setBlocks] = useState<Readonly<{ libraryId: string; contents: LibraryContents }>>();
  const [error, setError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<'blocks' | 'images'>('blocks');
  const [images, setImages] = useState<Readonly<{ contents: LibraryContents; rows: readonly DesignLibraryImage[] }>>();
  const readers = useRef(insert);
  readers.current = insert;
  const libraries = catalog?.destinations;
  const library = libraries?.find(row => row.artifactId === chosen) ?? libraries?.[0];
  const libraryId = library?.artifactId;
  useEffect(() => {
    const request = new AbortController();
    catalogRequest.current = request;
    setPaging({ loading: false });
    setError(undefined);
    void readers.current.destinations(request.signal).then(page => { if (!request.signal.aborted) setCatalog(page); }, (reason: unknown) => {
      if (!request.signal.aborted) setError(errorMessage(reason, say('plugins.design.ui.yourLibrariesCouldNotBe', 'Your libraries could not be listed.')));
    });
    return () => request.abort();
  }, [attempt]);
  async function showMore() {
    const request = catalogRequest.current;
    if (!catalog?.next || !request || request.signal.aborted || paging.loading) return;
    setPaging({ loading: true });
    try {
      const page = await catalog.next(request.signal);
      if (request.signal.aborted) return;
      setCatalog({ ...page, destinations: [...catalog.destinations, ...page.destinations] });
      setPaging({ loading: false });
    } catch (reason) {
      if (!request.signal.aborted) setPaging({ loading: false, error: errorMessage(reason, say('plugins.design.ui.otherLibrariesCouldNotBe', 'Other libraries could not be listed.')) });
    }
  }
  useEffect(() => {
    if (!libraryId) return;
    let active = true;
    setError(undefined);
    void readers.current.open(libraryId).then(contents => { if (active) setBlocks({ libraryId, contents }); }, (reason: unknown) => {
      if (active) setError(errorMessage(reason, say('plugins.design.ui.theLibraryCouldNotBe', 'The library could not be opened.')));
    });
    return () => { active = false; };
  }, [libraryId, attempt]);
  const contents = blocks?.libraryId === libraryId ? blocks?.contents : undefined;
  useEffect(() => {
    if (kind !== 'images' || !contents?.readImages) return;
    let active = true;
    void contents.readImages().then(rows => { if (active) setImages({ contents, rows }); }, (reason: unknown) => {
      if (active) setError(errorMessage(reason, say('plugins.design.ui.theLibraryCouldNotBe', 'The library could not be opened.')));
    });
    return () => { active = false; };
  }, [kind, contents, attempt]);
  const rows = contents?.blocks;
  const needle = query.trim().toLowerCase();
  const imageRows = images?.contents === contents ? images?.rows : undefined;
  const shownImages = imageRows?.filter(image => !needle || image.title.toLowerCase().includes(needle));
  const categories = new Map<string, LibraryBlock[]>();
  for (const block of rows ?? []) {
    const category = block.category ?? say('plugins.design.ui.components', 'Components');
    if (needle && !block.title.toLowerCase().includes(needle) && !category.toLowerCase().includes(needle)) continue;
    const bucket = categories.get(category);
    if (bucket) bucket.push(block);
    else categories.set(category, [block]);
  }
  return (
    <>
      {libraries && (libraries.length > 1 || catalog?.next && libraries.length > 0) ? (
        <div className={`dce-seg${libraries.length > 3 ? ' dci-many' : ''}`} role="radiogroup" aria-label={say('plugins.design.ui.library', 'Library')}>
          {libraries.map(row => <button key={row.artifactId} type="button" role="radio" aria-checked={row === library} title={row.context ?? row.title}
            className={row === library ? 'on' : ''} onClick={() => setChosen(row.artifactId)}>{row.title}</button>)}
        </div>
      ) : null}
      {paging.error ? <Failure message={paging.error} retry={() => void showMore()} />
        : catalog?.next ? <button type="button" className="dce-btn secondary dci-more" disabled={paging.loading} onClick={() => void showMore()}>
          {paging.loading ? <i className="dce-spin" /> : null}{say('plugins.design.ui.showMoreLibraries', 'Show more libraries')}</button> : null}
      {contents?.readImages ? <div className="dce-seg" role="radiogroup" aria-label={say('plugins.design.ui.libraryContent', 'Library content')}>
        {(['blocks', 'images'] as const).map(value => <button key={value} type="button" role="radio" aria-checked={kind === value}
          className={kind === value ? 'on' : ''} onClick={() => {
          if (kind === value) return;
          setError(undefined);
          setKind(value);
        }}>{value === 'blocks' ? say('plugins.design.ui.components', 'Components') : say('plugins.design.ui.images2', 'Images')}</button>)}
      </div> : null}
      {(kind === 'images' ? imageRows?.length : rows?.length) ? <SearchField value={query} onChange={setQuery} label={kind === 'images' ? say('plugins.design.ui.searchLibraryImages', 'Search library images') : say('plugins.design.ui.searchComponents', 'Search components')} autoFocus={autoFocus} /> : null}
      <div className="dci-scroll">
        {error ? <Failure message={error} retry={() => setAttempt(value => value + 1)} />
          : kind === 'images' ? !libraries || libraryId && !imageRows ? <Waiting grid="two" count={6} />
            : !imageRows?.length ? <Empty title={say('plugins.design.ui.noLibraryImagesYet', 'No library images yet')} body={say('plugins.design.ui.imagesSavedInThisLibrary', 'Images saved in this library appear here.')} />
            : !shownImages?.length ? <Empty title={say('plugins.design.ui.noLibraryImagesMatch', 'No library images match')} body={say('plugins.design.ui.noImageIsCalledTry', 'No image is called “{trim}”. Try a shorter word.', { trim: query.trim() })} />
            : <Section title={say('plugins.design.ui.images2', 'Images')} count={shownImages.length} grid="two">{shownImages?.map(image =>
              <Tile key={image.assetId} label={image.title} pending={place.pending === image.assetId} disabled={place.pending !== null}
                onPress={() => place.run(image.assetId, image.title, () => onInsert({ systemId: libraryId!, systemBodyVersion: contents?.bodyVersion, assetId: image.assetId, alt: image.title }))}>
                {image.preview ?? <DesignIcon name="image" size={18} />}
              </Tile>)}</Section>
          : !libraries || libraryId && !rows ? <Waiting grid="two" count={6} />
            : !rows?.length ? <Empty title={say('plugins.design.ui.noComponentsYet', 'No components yet')} body={say('plugins.design.ui.selectALayerAndChoose', 'Select a layer and choose Save to library. It appears here for every design that uses the library.')} />
              : !categories.size ? <Empty title={say('plugins.design.ui.noComponentsMatch', 'No components match')} body={say('plugins.design.ui.nothingInIsCalledTryA', 'Nothing in {title} is called “{trim}”. Try a shorter word.', { title: library?.title ?? '', trim: query.trim() })} />
                : [...categories].map(([category, entries]) => (
                  <Section key={category} title={category} count={entries.length} grid="two">
                    {entries.map(block => {
                      const late = behind.filter(row => row.systemId === libraryId && row.blockId === block.id);
                      return <ComponentTile key={`${libraryId}:${contents?.bodyVersion}:${block.id}`} block={block} late={late} work={work} place={place}
                        readPreview={async () => (await contents?.readPreviews?.('100%'))?.get(block.id)}
                        onPress={() => place.run(block.id, block.title, () => onInsert({ systemId: libraryId!, systemBodyVersion: contents?.bodyVersion, blockId: block.id }))} />;
                    })}
                  </Section>
                ))}
      </div>
    </>
  );
}

/* ───────── uploads ───────── */

const OWN_KINDS: readonly DesignMediaKind[] = ['photo', 'illustration', 'icon', 'sticker', 'gif'];
const formatBadge = (mime: string) => mime === 'image/svg+xml' ? 'SVG' : mime === 'image/gif' ? 'GIF' : undefined;

function OwnPack({ browse, source, collection, query, place, onPick }: {
  browse: DesignBrowseMedia;
  source: DesignMediaSource;
  collection: DesignMediaCollection;
  query: string;
  place: Place;
  onPick: (source: DesignMediaSource, item: DesignMediaItem) => void;
}) {
  const results = useDesignMediaSearch(browse, source, query, collection.id);
  if (results.error && !results.items.length) return <Failure message={results.error} retry={results.retry} />;
  if (!results.items.length) return null;
  return (
    <>
      <Section title={collection.title} count={collection.itemCount} rights={collection.rights} grid="three">
        {results.items.map(item => <Tile key={item.itemRef} label={item.label} shape="square" pending={place.pending === `${source.sourceId}:${item.itemRef}`}
          disabled={place.pending !== null} badge={formatBadge(/^data:([^;,]+)/u.exec(item.previewUrl ?? '')?.[1] ?? '')} onPress={() => onPick(source, item)}>
          <Preview url={item.previewUrl} glyph="image" />
        </Tile>)}
      </Section>
      {results.error ? <Failure message={results.error} retry={results.retry} /> : null}
      {results.nextCursor ? <button type="button" className="dce-btn secondary dci-more" disabled={results.loading} onClick={results.more}>{say('plugins.design.ui.showMore', 'Show more')}</button> : null}
    </>
  );
}

function OwnPacks(props: Omit<Parameters<typeof OwnPack>[0], 'collection'>) {
  const listing = useDesignMediaSearch(props.browse, props.source, '', undefined);
  return <>{listing.collections.filter(entry => entry.own).map(entry => <OwnPack key={entry.id} {...props} collection={entry} />)}</>;
}

function UploadsPane({ work, media, resolveAsset, loadUploads, browse, place, onPick, onAsset, upload, importAssets, replacing }: {
  work: DesignWorkV1;
  media: OwnMedia | undefined;
  resolveAsset: ((assetId: string) => string | null) | undefined;
  loadUploads: DesignInsertSources['checkoutUploads'];
  browse: DesignBrowseMedia | undefined;
  place: Place;
  onPick: (source: DesignMediaSource, item: DesignMediaItem) => void;
  onAsset: (assetId: string, item: DesignMediaSourceIntakeItem) => void;
  upload: () => void;
  importAssets: (() => void) | undefined;
  replacing: boolean;
}) {
  const [query, setQuery] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<Readonly<{
    inventory: string;
    attempt: number;
    assets?: WorkMedia['assets'] | undefined;
    error?: string;
  }>>();
  const missing = loadUploads ? work.assets.filter(id => !media?.assets?.has(id) && !loaded?.assets?.has(id)) : [];
  const inventory = missing.length ? JSON.stringify(missing) : undefined;
  useEffect(() => {
    if (!loadUploads || inventory === undefined || (loaded?.inventory === inventory && loaded.attempt === attempt)) return;
    const controller = new AbortController();
    void loadUploads(controller.signal).then(assets => {
      if (!controller.signal.aborted) setLoaded({ inventory, attempt, assets });
    }, (cause: unknown) => {
      if (!controller.signal.aborted) setLoaded({ inventory, attempt, error: errorMessage(cause, say('plugins.design.ui.checkoutUploadsCouldNotBe', 'Checkout uploads could not be opened.')) });
    });
    return () => controller.abort();
  }, [attempt, inventory, loadUploads, loaded]);
  const uploads = inventory !== undefined && loaded?.inventory === inventory && loaded.attempt === attempt ? loaded : undefined;
  const resolveUpload = useMemo(() => designImageResolver(() => loaded?.assets), [loaded?.assets]);
  const { sources } = useDesignMediaSources(browse, OWN_KINDS);
  const own = sources?.filter(source => source.offline) ?? [];
  const names = new Map<string, string>();
  const sourceAttributes = new Map<string, Readonly<Record<string, string>>>();
  for (const frame of Object.values(work.frames)) for (const layer of Object.values(frame.layerTree.nodes)) {
    if (layer.kind === 'element' && layer.assetId && !sourceAttributes.has(layer.assetId)) {
      sourceAttributes.set(layer.assetId, layer.attributes);
      if (layer.attributes.alt) names.set(layer.assetId, layer.attributes.alt);
    }
  }
  const needle = query.trim().toLowerCase();
  const images = work.assets.flatMap(assetId => {
    const asset = media?.assets?.get(assetId) ?? loaded?.assets?.get(assetId);
    if (!asset) return [];
    const mime = DESIGN_IMAGE_MIME_TYPES.find(type => type === asset.mime);
    const label = names.get(assetId) ?? say('plugins.design.ui.image', 'Image');
    return mime && (!needle || label.toLowerCase().includes(needle)) ? [{ assetId, mime, label, bytes: asset.bytes }] : [];
  });
  return (
    <>
      {images.length > 0 || needle || own.length ? <SearchField value={query} onChange={setQuery} label={say('plugins.design.ui.searchYourUploads', 'Search your uploads')} autoFocus={false} /> : null}
      <div className="dci-scroll">
        <button type="button" className="dci-up" onClick={upload} disabled={place.pending !== null}>
          <DesignIcon name="upload" /><span><b>{say('plugins.design.ui.uploadAnImage', 'Upload an image')}</b><span>{replacing ? say('plugins.design.ui.pngJpegWebpGifOr', 'PNG, JPEG, WebP, GIF or SVG') : say('plugins.design.ui.pngJpegWebpGifOrSvg', 'PNG, JPEG, WebP, GIF, or SVG as editable layers')}</span></span>
        </button>
        {importAssets ? <button type="button" className="dci-up" onClick={importAssets}>
          <DesignIcon name="upload" /><span><b>{say('plugins.design.ui.importAssets2', 'Import assets…')}</b><span>{say('plugins.design.ui.imagesSvgFilesOrFolders', 'Images, SVG files or folders, ZIP, Iconify JSON or an npm package')}</span></span></button> : null}
        {uploads?.error ? <Failure message={uploads.error} retry={() => setAttempt(current => current + 1)} /> : null}
        {inventory !== undefined && !uploads ? <Waiting grid="three" count={3} /> : null}
        {images.length ? (
          <Section title={say('plugins.design.ui.inThisDesign', 'In this design')} count={images.length} grid="three">
            {images.map(image => <Tile key={image.assetId} label={image.label} shape="square" pending={place.pending === image.assetId}
              disabled={place.pending !== null} badge={formatBadge(image.mime)}
              onPress={() => onAsset(image.assetId, { mime: image.mime, bytes: image.bytes, label: image.label, ...(sourceAttributes.has(image.assetId) ? { sourceAttributes: sourceAttributes.get(image.assetId)! } : {}) })}>
              <Preview url={resolveAsset?.(image.assetId) ?? resolveUpload(image.assetId) ?? undefined} glyph="image" />
            </Tile>)}
          </Section>
        ) : null}
        {browse ? own.map(source => <OwnPacks key={source.kind} browse={browse} source={source} query={query.trim()} place={place} onPick={onPick} />) : null}
        {!images.length && needle && !own.length ? <Empty title={say('plugins.design.ui.noUploadsMatch', 'No uploads match')} body={say('plugins.design.ui.nothingHereIsCalledTry', 'Nothing here is called “{trim}”. Try a shorter word.', { trim: query.trim() })} /> : null}
      </div>
    </>
  );
}

/** The desktop tool pill offers the panel's shapes in place, while the dock stays available for browsing. */
export function DesignQuickInsert({ panelOpen, onOpen, onShape }: { panelOpen: boolean; onOpen(): void; onShape: DesignInsertCommands['shape'] }) {
  return (
    <DesignMenu label={say('plugins.design.ui.insert', 'Insert')} triggerClassName="tb" side="above" canStayOpen={panelOpen} onOpen={onOpen}
      trigger={<span className="dce-crumbw" title={say('plugins.design.ui.insertI', 'Insert  I')}><DesignIcon name="plus" /></span>}>
      {close => SHAPES.map(([kind, icon, label, key], index) => (
        <button key={kind} type="button" className="dce-mi2" role="menuitem" autoFocus={index === 0}
          onClick={() => { close(); onShape(kind); }}>
          <DesignIcon name={icon} />
          <span className="t">{label}</span>
          {key ? <span className="dce-kbd">{key}</span> : null}
        </button>
      ))}
    </DesignMenu>
  );
}

/* ───────── the panel ───────── */

export function DesignInsertPanel(props: {
  placement: 'dock' | 'sheet';
  focusSearchOnOpen?: boolean;
  category: DesignInsertCategory;
  onCategory: (category: DesignInsertCategory) => void;
  replace?: DesignInsertReplace | undefined;
  sources: DesignInsertSources;
  commands: DesignInsertCommands;
  library?: DesignLibraryControls | undefined;
  work: DesignWorkV1;
  media?: OwnMedia | undefined;
  resolveAsset?: ((assetId: string) => string | null) | undefined;
  /** The last step was taken back, so what the panel said it added is gone. */
  undone?: boolean | undefined;
  onClose: () => void;
}): JSX.Element {
  const { sources, commands, replace, work, undone, onClose } = props;
  const { browse } = sources;
  const replacing = Boolean(replace);
  const categories = designInsertCategories(sources, commands, replacing);
  const category = categories.find(([id]) => id === props.category)?.[0] ?? categories[0]![0];
  const title = CATEGORIES.find(([id]) => id === category)![2];
  const ids = useId();
  const panel = useRef<HTMLDivElement>(null);
  const chooser = useRef<HTMLInputElement>(null);
  const [focusSearch, setFocusSearch] = useState(props.focusSearchOnOpen ?? true);
  const [pending, setPending] = useState<string | null>(null);
  const [note, setNote] = useState<Readonly<{ tone: 'done' | 'failed'; text: string }> | null>(null);
  useEffect(() => { if (undone) setNote(current => current?.tone === 'done' ? null : current); }, [undone]);
  const [policy, setPolicy] = useState<ReturnType<typeof sourcePolicy> | null>(null);
  const dock = props.placement === 'dock';
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const mounted = useRef(true);
  // Closing hands focus back to what opened the panel, when the panel still holds it. A layout cleanup runs before the
  // panel leaves the page; after that the browser has already moved focus to the body, outside the editor's keys.
  useLayoutEffect(() => {
    mounted.current = true;
    const opener = document.activeElement;
    const node = panel.current;
    return () => {
      mounted.current = false;
      if (opener instanceof HTMLElement && opener.isConnected && node?.contains(document.activeElement)) opener.focus();
    };
  }, []);
  const place: Place = {
    pending,
    run(key, label, act) {
      if (pending !== null) return;
      setPending(key);
      setNote(null);
      void act().then(result => {
        if (!mounted.current) return;
        setPending(null);
        if (result === false) return;
        // A phone sheet covers the canvas and a replacement is one choice: both hand back the design with its new layer.
        if (!dock || replacing) closeRef.current();
        else setNote({ tone: 'done', text: say('plugins.design.ui.added3', 'Added {label}.', { label }) });
      }, (error: unknown) => {
        if (!mounted.current) return;
        setPending(null);
        setNote({ tone: 'failed', text: errorMessage(error, say('plugins.design.ui.couldNotBeAdded', '{label} could not be added.', { label })) });
      });
    },
  };
  const onFoot = useCallback((next: ReturnType<typeof sourcePolicy> | null) => setPolicy(next), []);
  const pick = (source: DesignMediaSource, item: DesignMediaItem) => {
    if (browse && commands.media) place.run(`${source.sourceId}:${item.itemRef}`, item.label,
      async () => {
        const acquired = await acquireDesignMedia(browse, source, item);
        return replacing && !mounted.current ? false : commands.media!(acquired);
      });
  };
  const upload = commands.file ? () => chooser.current?.click() : undefined;
  const shapes = category === 'icons' && !replacing ? (
    <Section title={say('plugins.design.ui.shapes', 'Shapes')} count={SHAPES.length} grid="shapes">
      {SHAPES.map(([kind, icon, label, key]) => (
        <button key={kind} type="button" className="dci-shape" aria-label={label} title={key ? `${label}  ${key}` : label}
          onClick={() => { commands.shape(kind); if (!dock) onClose(); else setNote({ tone: 'done', text: say('plugins.design.ui.added3', 'Added {label}.', { label }) }); }}>
          <DesignIcon name={icon} size={20} />
        </button>
      ))}
    </Section>
  ) : null;
  const moveTab = (event: ReactKeyboardEvent) => {
    const step = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1 : event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const at = categories.findIndex(([id]) => id === category);
    const next = categories[(at + step + categories.length) % categories.length]![0];
    choose(next, false);
    panel.current?.querySelector<HTMLElement>(`[data-category="${next}"]`)?.focus();
  };
  const choose = (next: DesignInsertCategory, focus = true) => { setFocusSearch(focus); setNote(null); props.onCategory(next); };
  let pane: ReactNode;
  switch (category) {
    case 'templates': pane = sources.templates && commands.template
      ? <TemplatesPane templates={sources.templates} place={place} onInsert={commands.template} autoFocus={dock && focusSearch} /> : null; break;
    case 'components': pane = props.library?.insert && commands.block ? <ComponentsPane insert={props.library.insert} behind={props.library.behind}
      work={work} place={place} onInsert={commands.block} autoFocus={dock && focusSearch} /> : null; break;
    case 'textures': pane = (
      <div className="dci-scroll">
        <Section title={say('plugins.design.ui.textures', 'Textures')} count={DESIGN_TEXTURES.length} grid="two">
          {DESIGN_TEXTURES.map(texture => <Tile key={texture.id} label={texture.label} pending={pending === texture.id} disabled={pending !== null}
            onPress={() => place.run(texture.id, texture.label, () => commands.media!({ mime: 'image/svg+xml', label: texture.label,
              bytes: designTextureBytes(texture, 1600, 1200), svgMode: 'keep-original', size: 'cover' }))}>
            <i className="tex" style={{ backgroundImage: designTextureUrl(texture) }} /></Tile>)}
        </Section>
      </div>
    ); break;
    case 'uploads': pane = <UploadsPane work={work} media={props.media} resolveAsset={props.resolveAsset} loadUploads={sources.checkoutUploads} browse={browse} place={place} onPick={pick}
      onAsset={(assetId, item) => place.run(assetId, item.label, () => commands.media!(item, assetId))} upload={upload!}
      importAssets={replacing ? undefined : commands.importAssets} replacing={replacing} />; break;
    default: pane = browse && commands.media ? <MediaPane key={category} category={category} browse={browse} place={place} onPick={pick} lead={shapes}
      upload={upload} autoFocus={dock && focusSearch} onFoot={onFoot} /> : <div className="dci-scroll">{shapes}</div>;
  }
  const foot = note?.tone === 'failed' ? null : category === 'components'
    ? { glyph: 'component' as const, text: say('plugins.design.ui.placedComponentsStayLinkedTo', 'Placed components stay linked to their library.') }
    : category === 'templates' ? { glyph: 'copy' as const, text: say('plugins.design.ui.copiedIntoThisDesignAs', 'Copied into this design as new frames. The original stays as it is.') }
      : category === 'textures' ? { glyph: 'copy' as const, text: say('plugins.design.ui.coversTheWholeFrameChange', 'Covers the whole frame. Change its opacity or blend in Style.') } : policy;
  return (
    // Focusable by pointer only, so a click on the panel's own background keeps focus inside the editor and its keys.
    <div ref={panel} className={`dci ${props.placement}`} role={dock ? 'complementary' : undefined} aria-label={dock ? replacing ? say('plugins.design.ui.replaceImage', 'Replace image') : say('plugins.design.ui.insert', 'Insert') : undefined}
      tabIndex={-1} onKeyDown={event => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}>
      <div className="dci-rail" role="tablist" aria-label={say('plugins.design.ui.insertCategories', 'Insert categories')} aria-orientation={dock ? 'vertical' : 'horizontal'} onKeyDown={moveTab}>
        {categories.map(([id, icon, label]) => (
          <button key={id} type="button" role="tab" id={`${ids}-${id}`} data-category={id} aria-selected={id === category} aria-controls={`${ids}-pane`}
            tabIndex={id === category ? 0 : -1} className={id === category ? 'on' : ''} onClick={() => choose(id)}>
            <DesignIcon name={icon} size={19} /><span>{label}</span>
          </button>
        ))}
      </div>
      <div className="dci-pane" role="tabpanel" id={`${ids}-pane`} aria-labelledby={`${ids}-${category}`}>
        <div className="dci-head">
          {replace ? <span className="x"><b>{say('plugins.design.ui.replaceImage', 'Replace image')}</b><span>{replace.layer} · {replace.frame}</span></span> : <b className="x">{title}</b>}
          {dock ? <button type="button" className="dce-ib" aria-label={replacing ? say('plugins.design.ui.cancelReplace', 'Cancel replace') : say('plugins.design.ui.closeInsert', 'Close insert')}
            title={replacing ? say('plugins.design.ui.cancelReplace', 'Cancel replace') : say('plugins.design.ui.closeInsert', 'Close insert')} onClick={onClose}><DesignIcon name="x" /></button> : null}
        </div>
        {pane}
        {note?.tone === 'failed' ? <p className="dci-foot" role="alert"><DesignIcon name="alert" size={14} /><span>{note.text}</span></p> : null}
        {note?.tone !== 'failed' && (foot || note) ? <p className="dci-foot"><DesignIcon name={note ? 'check' : foot!.glyph} size={14} />
          <span><span role="status">{note ? `${note.text} ` : ''}</span>{foot?.text}</span></p> : null}
        {replacing ? <div className="dci-keep"><span>{say('plugins.design.ui.focalPointAltTextAnd', 'Focal point, alt text and bindings are kept. One Undo.')}</span>
          <button type="button" className="dce-btn ghost" onClick={onClose}>{say('plugins.design.ui.cancel', 'Cancel')}</button></div> : null}
      </div>
      {commands.file ? <input ref={chooser} type="file" hidden aria-label={replacing ? say('plugins.design.ui.replaceImageFile', 'Replace image file') : say('plugins.design.ui.insertImage', 'Insert image')}
        accept={DESIGN_IMAGE_MIME_TYPES.join(',')} onChange={event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file) place.run('upload', file.name, () => commands.file!(file));
        }} /> : null}
    </div>
  );
}

/** The docked panel's width: one value for its CSS and for the Studio's budget of what fits beside the canvas. */
const INSERT_DOCK_PX = 404;
const INSERT_DOCK_SHARE = 0.42;
export const designInsertDockWidth = (windowWidth: number) => Math.min(INSERT_DOCK_PX, windowWidth * INSERT_DOCK_SHARE);

export const DESIGN_INSERT_CSS = `
.dci{display:flex;min-height:0;background:var(--dce-base);font-size:var(--dce-body-size);line-height:var(--dce-body-line)}
.dci:focus{outline:none}
.dci.dock{flex:none;width:min(${INSERT_DOCK_PX}px,${INSERT_DOCK_SHARE * 100}vw);border-right:1px solid var(--dce-divider)}
.dce-details .dci.dock{position:absolute;inset:0 auto 0 0;z-index:20;width:min(360px,100%);box-shadow:var(--dce-rim)}
.dci.sheet{flex:1;flex-direction:column;margin:0 -16px;background:transparent}
.dci-rail{flex:none;width:88px;display:flex;flex-direction:column;gap:2px;padding:8px 6px;border-right:1px solid var(--dce-divider);overflow-y:auto;scrollbar-width:none}
.dci-rail button{flex:none;display:flex;flex-direction:column;align-items:center;gap:3px;padding:8px 2px;border-radius:8px;font-size:11px;line-height:13px;color:var(--dce-text2);text-align:center;transition:background-color 120ms var(--dce-ease),color 120ms var(--dce-ease)}
.dci-rail button:hover{color:var(--dce-text);background:color-mix(in srgb,var(--dce-text) 4%,transparent)}
.dci-rail button.on{background:var(--dce-row-sel);color:var(--dce-text);font-weight:var(--dce-medium)}
.dci.sheet .dci-rail{width:auto;flex-direction:row;padding:0 6px 6px;border-right:0;border-bottom:1px solid var(--dce-divider);overflow:auto hidden}
/* Five tabs share the phone's width, as the lab draws them; the rest scroll in. A tab never gets narrower than its longest word. */
.dci.sheet .dci-rail button{flex:0 0 calc((100% - 8px) / 5);min-width:min-content;min-height:48px}
.dci-pane{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column;gap:10px;padding:12px 12px 0}
.dci.sheet .dci-pane{padding:10px 16px 0}
.dci-head{flex:none;display:flex;align-items:center;gap:8px;min-height:28px}
.dci-head .x{flex:1;min-width:0;font-size:var(--dce-label-size);line-height:var(--dce-label-line);font-weight:var(--dce-semi)}
.dci-head span.x{display:flex;flex-direction:column}
.dci-head span.x span{font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);font-weight:var(--dce-regular);color:var(--dce-text2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dci .dce-seg{flex:none}
.dci .dce-seg.dci-many{overflow-x:auto;scrollbar-width:none}
.dci .dce-seg.dci-many button{flex:none}
.dci-search{flex:none;display:flex;align-items:center;gap:8px;height:32px;padding:0 10px;border-radius:var(--dce-control-r);background:var(--dce-field);color:var(--dce-text3)}
@media (forced-colors:active){.dci-search:focus-within{outline:var(--dce-focus-w) solid var(--dce-sel);outline-offset:var(--dce-focus-gap)}}
.dci-search input{flex:1;min-width:0;height:100%;border:0;padding:0;background:none;outline:none;font:inherit;color:var(--dce-text);user-select:text}
.dci-search input::placeholder{color:var(--dce-text3)}
.dci.sheet .dci-search{height:40px}
.dci.sheet .dci-search input{font-size:16px}
.dci-scroll{flex:1;min-height:0;overflow:hidden auto;overscroll-behavior:contain;display:flex;flex-direction:column;gap:14px;margin:0 -12px;padding:2px 12px 16px}
.dci-scroll>*{flex:none}
.dci-results{display:flex;flex-direction:column;gap:14px}
.dci-sec{display:flex;flex-direction:column;gap:6px}
.dci-sub{display:flex;align-items:center;gap:6px;min-height:20px;font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);font-weight:var(--dce-semi);color:var(--dce-text2)}
.dci-sub em{font-style:normal;font-weight:var(--dce-regular);color:var(--dce-text3);font-variant-numeric:tabular-nums}
.dci-sub i,.dci-sub a{margin-left:auto;padding:0 6px;border-radius:5px;background:color-mix(in srgb,var(--dce-text) 6%,transparent);font-style:normal;font-size:10.5px;line-height:18px;font-weight:var(--dce-medium);color:var(--dce-text2);text-decoration:none;white-space:nowrap}
.dci-sub a:hover{color:var(--dce-text)}
.dci-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px 8px}
.dci-grid.three{grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
.dci-grid.icons{grid-template-columns:repeat(6,minmax(0,1fr));gap:2px}
.dci-grid.shapes{grid-template-columns:repeat(8,minmax(0,1fr));gap:5px}
.dci.sheet .dci-grid.shapes{grid-template-columns:repeat(4,minmax(0,1fr));gap:6px}
.dci-cell{min-width:0;display:grid}
.dci-tile{min-width:0;display:flex;flex-direction:column;gap:4px;text-align:left}
.dci-tile .pv{position:relative;display:block;width:100%;aspect-ratio:1.25;border-radius:10px;overflow:hidden;background:color-mix(in srgb,var(--dce-text) 4%,transparent)}
.dci-tile.page .pv{aspect-ratio:1.6}.dci-tile.photo .pv{aspect-ratio:1.1}.dci-tile.square .pv,.dci-tile.icon .pv{aspect-ratio:1}
.dci-tile.icon .pv{border-radius:8px;background:transparent}
.dci-tile .pv::after{content:'';position:absolute;inset:0;border-radius:inherit;box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--dce-text) 7%,transparent);pointer-events:none;transition:box-shadow 120ms var(--dce-ease)}
.dci-tile.icon .pv::after{box-shadow:none}
.dci-tile:hover:not([aria-disabled=true]) .pv::after{box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--dce-text) 26%,transparent)}
.dci-tile.icon:hover:not([aria-disabled=true]) .pv{background:var(--dce-row-sel)}.dci-tile.icon:hover .pv::after{box-shadow:none}
.dci-tile:active:not([aria-disabled=true]) .pv,.dci-shape:active{transform:scale(.98)}
.dci-tile[aria-disabled=true]{cursor:default}
.dci-tile[aria-busy=true] .pv::after{box-shadow:inset 0 0 0 2px var(--dce-text)}
.dce .dci-tile:focus-visible{outline:none}
.dci-tile:focus-visible .pv{outline:var(--dce-focus-w) solid var(--happier-plugin-color-focus,var(--dce-sel));outline-offset:var(--dce-focus-gap)}
.dci-tile img{display:block;width:100%;height:100%;object-fit:contain;padding:8px}
.dci-tile.photo img{object-fit:cover;padding:0}
.dci-tile.icon img{padding:11px}
.dce[data-appearance=dark] .dci-tile.icon img{border-radius:8px;background:color-mix(in srgb,var(--dce-text) 88%,transparent)}
.dci-tile .ink{position:absolute;inset:22%;background:currentColor;mask:center/contain no-repeat}
.dci-tile .tex{position:absolute;inset:0}
.dci-tile .none{position:absolute;inset:0;display:grid;place-items:center;color:var(--dce-text3)}
.dci-tile .frame{position:absolute;inset:0;display:block;pointer-events:none}
.dci-tile b{font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);font-weight:var(--dce-medium);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dci-tile .meta{font-size:var(--dce-micro-size);line-height:14px;color:var(--dce-text2)}
.dci-tile .upd{display:block;color:var(--dce-text);font-weight:var(--dce-medium)}
.dci-tile .bdg{position:absolute;right:5px;top:5px;padding:0 5px;border-radius:5px;background:var(--dce-base);color:var(--dce-text2);font-style:normal;font-size:10px;line-height:16px;font-weight:var(--dce-semi)}
.dci-tile .by{position:absolute;left:6px;right:6px;bottom:6px;width:fit-content;max-width:calc(100% - 12px);padding:0 7px;border-radius:7px;background:rgba(0,0,0,.62);color:#fff;font-size:11px;line-height:20px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;opacity:0;transition:opacity 120ms var(--dce-ease)}
.dci-tile:hover .by,.dci-tile:focus-visible .by,.dci-tile[aria-busy=true] .by,.dci.sheet .dci-tile .by{opacity:1}
.dci-tile .wait{position:absolute;inset:0;display:grid;place-items:center;background:color-mix(in srgb,var(--dce-base) 55%,transparent)}
.dci-shape{display:grid;place-items:center;height:36px;border-radius:9px;background:color-mix(in srgb,var(--dce-text) 4%,transparent);color:var(--dce-text)}
.dci-shape:hover{background:var(--dce-row-sel)}
.dci.sheet .dci-shape{height:48px}
.dci-chips{display:flex;gap:4px;margin:0 -12px;padding:2px 12px;overflow-x:auto;scrollbar-width:none}
.dci-chips button{flex:none;height:28px;padding:0 10px;border-radius:8px;font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text2);white-space:nowrap}
.dci-chips button:hover{color:var(--dce-text)}
.dci-chips button.on{background:var(--dce-row-sel);color:var(--dce-text);font-weight:var(--dce-medium)}
.dci.sheet .dci-chips button{height:40px}
.dci-quiet{display:flex;gap:8px;margin:0;font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text2)}
.dci-quiet svg{flex:none;margin-top:1px;color:var(--dce-text3)}
.dci-empty{display:flex;flex-direction:column;align-items:flex-start;gap:4px;padding:14px 16px;border-radius:12px;background:color-mix(in srgb,var(--dce-text) 3%,transparent);font-size:var(--dce-body-size)}
.dci-empty b{font-weight:var(--dce-semi)}
.dci-empty p{margin:0;color:var(--dce-text2);overflow-wrap:anywhere}
.dci-empty .dce-btn{margin-top:8px}
.dci-more{align-self:center}
.dci-ph{display:block;aspect-ratio:1.25;border-radius:10px;background:color-mix(in srgb,var(--dce-text) 5%,transparent)}
.dci-grid.pages .dci-ph{aspect-ratio:1.6}
.dci-grid.three .dci-ph,.dci-grid.icons .dci-ph{aspect-ratio:1}
.dci-grid.icons .dci-ph{margin:9px;border-radius:6px}
.dci-ph.fill{position:absolute;inset:0;aspect-ratio:auto}
.dci-up{display:flex;align-items:center;gap:12px;padding:10px 12px;border-radius:12px;background:color-mix(in srgb,var(--dce-text) 3%,transparent);color:var(--dce-text2)}
.dci-up:hover{background:var(--dce-row-sel)}
.dci-up>span,.dci-up b,.dci-up span span{display:block}
.dci-up b{color:var(--dce-text);font-weight:var(--dce-medium)}
.dci-up span span{font-size:var(--dce-meta-size);line-height:var(--dce-meta-line)}
.dci-up svg{flex:none;width:16px;height:16px}
.dci-up+.dci-up{margin-top:-8px}
.dci-back{display:flex;align-items:center;gap:6px}
.dci-back b{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:var(--dce-semi)}
.dci-foot{flex:none;display:flex;gap:8px;margin:0 -12px;padding:10px 12px;border-top:1px solid var(--dce-divider);font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text2)}
.dci-foot svg{flex:none;margin-top:1px;color:var(--dce-text3)}
.dci-foot[role=alert]{color:var(--dce-text)}
.dci-foot [role=status]{color:var(--dce-text)}
.dci-keep{flex:none;display:flex;align-items:center;justify-content:space-between;gap:8px;margin:-10px -12px 0;padding:8px 12px;border-top:1px solid var(--dce-divider);font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text2)}
.dci.sheet .dci-foot,.dci.sheet .dci-keep{margin-left:-16px;margin-right:-16px;padding-left:16px;padding-right:16px;padding-bottom:calc(10px + env(safe-area-inset-bottom,0px))}
@media (prefers-reduced-motion:reduce){.dci *{transition:none!important}.dci-tile:active:not([aria-disabled=true]) .pv,.dci-shape:active{transform:none}}
`;
