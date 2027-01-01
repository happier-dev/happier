/**
 * What the Insert panel browses: the host's media sources (`browseMedia`), read as one page the panel can keep on
 * screen while the next answer arrives, and one item turned into the Work's own media intake.
 */
import { decodeBase64 } from '@happier-dev/plugin-sdk/protocol';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { useCallback, useEffect, useRef, useState } from 'react';

import { DESIGN_IMAGE_MIME_TYPES, type DesignMediaSourceIntakeItem } from '../../artifacts/designMediaImport.js';
import { errorMessage } from '../designMessages.js';
import { say } from '../designText.js';

export type DesignBrowseMedia = NonNullable<PluginUiHostApi['browseMedia']>;
type BrowseResult = Awaited<ReturnType<DesignBrowseMedia>>;
export type DesignMediaSource = Extract<BrowseResult, { kind: 'sources' }>['sources'][number];
export type DesignMediaKind = DesignMediaSource['kind'];
type MediaPage = Extract<BrowseResult, { kind: 'results' }>;
export type DesignMediaItem = MediaPage['items'][number];
export type DesignMediaCollection = NonNullable<MediaPage['collections']>[number];

/** A source's own words first; a bare code becomes one plain sentence. */
function refusalMessage(refusal: Extract<BrowseResult, { kind: 'refused' }>, source: string): string {
  if ('message' in refusal && refusal.message) return refusal.message;
  if (refusal.code === 'media_source_unavailable') return say('plugins.design.ui.isNoLongerAvailableHere', '{source} is no longer available here.', { source });
  if (refusal.code === 'pack_asset_unavailable') return say('plugins.design.ui.thisItemIsNoLonger', 'This item is no longer in its pack.');
  return say('plugins.design.ui.didNotAnswer', '{source} did not answer.', { source });
}

/** The Home has no Unsplash key. Only its operator changes that, so the same search can't succeed on a second try. */
const SOURCE_NOT_CONFIGURED = 'unsplash_unavailable';

/** The admitted sources for some kinds of media; `sources` is absent until the first answer. */
export function useDesignMediaSources(browse: DesignBrowseMedia | undefined, kinds: readonly DesignMediaKind[]) {
  const [state, setState] = useState<Readonly<{ sources?: readonly DesignMediaSource[]; error?: string }>>({});
  const [attempt, setAttempt] = useState(0);
  const wanted = kinds.join(' ');
  useEffect(() => {
    if (!browse || !wanted) {
      setState({ sources: [] });
      return;
    }
    const request = new AbortController();
    setState({});
    void browse({ op: 'sources', kinds: wanted.split(' ') as DesignMediaKind[] }, { signal: request.signal }).then(result => {
      if (!request.signal.aborted && result.kind === 'sources') setState({ sources: result.sources });
    }).catch((error: unknown) => {
      if (!request.signal.aborted) setState({ error: errorMessage(error, say('plugins.design.ui.theMediaSourcesCouldNot', 'The media sources could not be listed.')) });
    });
    return () => request.abort();
  }, [browse, wanted, attempt]);
  return { ...state, retry: useCallback(() => setAttempt(value => value + 1), []) };
}

/** Online providers meter requests, so a search leaves once typing rests. Offline sources answer each key. */
const ONLINE_SEARCH_REST_MS = 300;

type SearchState = Readonly<{
  /** The source these results came from: another source's results never show under a new heading. */
  sourceKey?: string;
  query: string;
  items: readonly DesignMediaItem[];
  collections: readonly DesignMediaCollection[];
  nextCursor?: string;
  settled: boolean;
  loading: boolean;
  error?: string;
  /** The code of a refused read, beside the words in `error`. */
  refusal?: string;
}>;
const EMPTY_SEARCH: SearchState = { query: '', items: [], collections: [], settled: false, loading: false };

const sourceKeyOf = (source: DesignMediaSource | undefined) => source && `${source.kind}:${source.sourceId}`;

/** One source's results for a query. The previous page stays on screen until the next one arrives. */
export function useDesignMediaSearch(browse: DesignBrowseMedia | undefined, source: DesignMediaSource | undefined,
  query: string, collection: string | undefined) {
  const [state, setState] = useState<SearchState>(EMPTY_SEARCH);
  const sourceKey = sourceKeyOf(source);
  const active = useRef<AbortController>(undefined);
  const sourceRef = useRef(source);
  sourceRef.current = source;
  const read = useCallback(async (request: AbortController, cursor?: string) => {
    const target = sourceRef.current;
    if (!browse || !target) return;
    setState(current => ({ ...(current.sourceKey === sourceKey ? current : EMPTY_SEARCH), sourceKey, settled: current.sourceKey === sourceKey && current.items.length > 0 && current.settled, nextCursor: cursor, loading: true, error: undefined, refusal: undefined }));
    const failed = (error: string, refusal?: string) => setState(current => ({ ...current, loading: false, settled: true, error, refusal }));
    try {
      const result = await browse({ op: 'search', sourceId: target.sourceId, kind: target.kind, query,
        ...(collection ? { collection } : {}), ...(cursor ? { cursor } : {}) }, { signal: request.signal });
      if (request.signal.aborted) return;
      if (result.kind === 'refused') return failed(refusalMessage(result, target.name), result.code);
      if (result.kind !== 'results') return;
      setState(current => ({
        sourceKey, query, loading: false, settled: true,
        items: cursor ? [...current.items, ...result.items] : result.items,
        collections: result.collections ?? current.collections,
        ...(result.nextCursor ? { nextCursor: result.nextCursor } : {}),
      }));
    } catch (error) {
      if (!request.signal.aborted) failed(errorMessage(error, say('plugins.design.ui.didNotAnswer2', '{name} did not answer.', { name: target.name })));
    }
  }, [browse, sourceKey, query, collection]);
  useEffect(() => {
    if (!sourceKey) return;
    const request = new AbortController();
    active.current = request;
    const rest = query && !sourceRef.current?.offline ? ONLINE_SEARCH_REST_MS : 0;
    if (rest) setState(current => ({ ...current, nextCursor: undefined, error: undefined }));
    const timer = rest ? setTimeout(() => void read(request), rest) : undefined;
    if (!rest) void read(request);
    return () => {
      clearTimeout(timer);
      request.abort();
    };
  }, [read, sourceKey]);
  const shown = state.sourceKey === sourceKey ? state : EMPTY_SEARCH;
  const continueSearch = () => {
    if (!shown.loading && active.current && !active.current.signal.aborted) void read(active.current, shown.nextCursor);
  };
  return { ...shown, more: continueSearch, retry: shown.refusal === SOURCE_NOT_CONFIGURED ? undefined : continueSearch };
}

/** Acquires one item as the Work's media intake: exact bytes with their credit, or a linked photo with its offline copy. */
export async function acquireDesignMedia(browse: DesignBrowseMedia, source: Pick<DesignMediaSource, 'sourceId' | 'kind' | 'name'>,
  item: Pick<DesignMediaItem, 'itemRef' | 'label'>): Promise<DesignMediaSourceIntakeItem> {
  const result = await browse({ op: 'acquire', sourceId: source.sourceId, kind: source.kind, itemRef: item.itemRef });
  if (result.kind === 'refused') throw new Error(refusalMessage(result, source.name));
  if (result.kind === 'linked_image') {
    const { imageUrl, credit, mimeType, bytesBase64 } = result.image;
    return { mime: mimeType, bytes: decodeBase64(bytesBase64), label: item.label, unsplashPhoto: { imageUrl, credit } };
  }
  if (result.kind === 'link') throw new Error(say('plugins.design.ui.thisSourceOnlySuppliesA', 'This source only supplies a link. Choose a source that supplies an image file.'));
  if (result.kind !== 'bytes') throw new Error(say('plugins.design.ui.didNotAnswer2', '{name} did not answer.', { name: source.name }));
  const mime = DESIGN_IMAGE_MIME_TYPES.find(type => type === result.mediaType);
  if (!mime) throw new Error(say('plugins.design.ui.chooseAPngJpegWebp', 'Choose a PNG, JPEG, WebP, GIF, or SVG image.'));
  return {
    mime, bytes: decodeBase64(result.contentBase64), label: item.label, providerId: source.sourceId,
    // Icons and illustrations arrive as layers a person can recolour; photos and stickers stay one picture.
    ...(mime === 'image/svg+xml' && (source.kind === 'icon' || source.kind === 'illustration') ? { svgMode: 'editable' as const, size: source.kind } : {}),
    credit: result.credit,
    rights: result.rights,
  };
}
