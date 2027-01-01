import { createContext, useContext, useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { Image, View } from 'react-native';
import { Icon, usePluginTheme, usePluginTranslation } from '@happier-dev/plugin-ui';
import type { StoredAttachment } from '../../postRecords.js';
import type { SocialMediaFacts, SocialPartFacts } from '../model.js';

/** A picture kept with the post: the exact stored revision its file was saved as. */
export type ImageReceipt = { artifactId: string; revision: NonNullable<StoredAttachment['artifactRevision']> };
export type ReadPostImage = (receipt: ImageReceipt, signal: AbortSignal) => Promise<string | null>;

export function imageReceipt(media: StoredAttachment): ImageReceipt | undefined {
  return media.artifactId && media.artifactRevision && (media.mimeType === 'image/png' || media.mimeType === 'image/jpeg')
    ? { artifactId: media.artifactId, revision: media.artifactRevision } : undefined;
}

export function imageKey({ artifactId, revision }: ImageReceipt): string {
  return JSON.stringify([artifactId, revision.bodyVersion, revision.headerVersion]);
}

export function mediaFileName(path: string): string {
  return path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);
}

export function mediaKind(media: SocialMediaFacts): 'image' | 'video' {
  return media.kind ?? (/\.(mp4|mov|webm)$/iu.test(media.path) ? 'video' : 'image');
}

type PostImages = Readonly<{ read: (key: string, receipt: ImageReceipt) => Promise<string | null> }>;
const PostImagesContext = createContext<PostImages | null>(null);

/** The host draws an open post's pane outside this page's tree: the pane is given the page's pictures again. */
export const usePagePostImages = (): PostImages | null => useContext(PostImagesContext);
export const PagePostImages = PostImagesContext.Provider;

/** The page's pictures: each stored revision is read once while the page is open, for its card and its open post. */
export function PostImagesProvider(props: Readonly<{ read: ReadPostImage | undefined; children: ReactNode }>): ReactElement {
  const latest = useRef(props.read);
  latest.current = props.read;
  const [controller] = useState(() => new AbortController());
  const [images] = useState<PostImages>(() => {
    const reads = new Map<string, Promise<string | null>>();
    return {
      read: (key, receipt) => {
        const known = reads.get(key);
        if (known) return known;
        const next = (latest.current?.(receipt, controller.signal) ?? Promise.resolve(null)).catch(() => null);
        reads.set(key, next);
        // A picture that did not arrive is asked for again the next time its post is drawn.
        void next.then((uri) => { if (uri === null) reads.delete(key); });
        return next;
      },
    };
  });
  return <PostImagesContext.Provider value={props.read ? images : null}>{props.children}</PostImagesContext.Provider>;
}

/** The pictures of these attachments as they arrive, by attachment. */
export function usePostImages(media: readonly SocialMediaFacts[]): (media: SocialMediaFacts) => string | undefined {
  const images = useContext(PostImagesContext);
  const [uris, setUris] = useState<ReadonlyMap<string, string>>(() => new Map());
  const receipts = media.flatMap((entry) => imageReceipt(entry) ?? []);
  const wanted = receipts.map(imageKey).join('\n');
  useEffect(() => {
    if (images === null) return;
    let current = true;
    for (const receipt of receipts) {
      const key = imageKey(receipt);
      void images.read(key, receipt).then((uri) => {
        if (current && uri) setUris((previous) => previous.has(key) ? previous : new Map([...previous, [key, uri]]));
      });
    }
    return () => { current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the receipts are exactly what their keys name.
  }, [images, wanted]);
  return (entry) => {
    const receipt = imageReceipt(entry);
    return receipt && uris.get(imageKey(receipt));
  };
}

/** One attachment's picture, whole or filling its frame. */
export function PostImage(props: Readonly<{ media: SocialMediaFacts; uri: string; fit: 'cover' | 'contain' }>): ReactElement {
  return <Image source={{ uri: props.uri }} resizeMode={props.fit} style={{ width: '100%', height: '100%' }}
    accessibilityRole="image" accessibilityLabel={props.media.altText || mediaFileName(props.media.path)} />;
}

/** Growth Pack lab `socialHub:unified`, `.gp-mini`: a card's pictures at a glance. */
const TILE = { width: 64, height: 40, radius: 8, gap: 6 } as const;
/** `.gp-receipt .gp-media.sm`: the same picture on a posted part's row. */
const RECEIPT_TILE = { ...TILE, width: 44, height: 28, radius: 6 } as const;

/**
 * What a post carries, drawn small on its card: the picture where Happier keeps it, else a mark for its kind, and in
 * the danger ink the file that is no longer there.
 */
export function PostMediaStrip(props: Readonly<{ parts: readonly SocialPartFacts[]; missingFile?: string; size?: 'receipt' }>): ReactElement | null {
  const t = usePluginTranslation();
  const theme = usePluginTheme();
  const media = props.parts.flatMap((part) => part.media ?? []);
  const imageOf = usePostImages(media);
  if (media.length === 0) return null;
  const tile = props.size === 'receipt' ? RECEIPT_TILE : TILE;
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: tile.gap }}>
      {media.map((entry, index) => {
        const uri = imageOf(entry);
        const missing = props.missingFile !== undefined && mediaFileName(entry.path) === props.missingFile;
        const video = mediaKind(entry) === 'video';
        const name = mediaFileName(entry.path);
        return (
          <View
            key={index}
            {...(uri ? {} : { role: 'img' as const, 'aria-label': missing
              ? t('plugins.social.media.missing', '{file}, missing', { file: name }) : entry.altText || name })}
            style={{
              width: tile.width, height: tile.height, borderRadius: tile.radius, overflow: 'hidden',
              alignItems: 'center', justifyContent: 'center',
              backgroundColor: missing ? undefined : theme.colors.control,
            }}
          >
            {missing ? <View style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: theme.colors.danger, opacity: 0.08 }} /> : null}
            {uri ? <PostImage media={entry} uri={uri} fit="cover" />
              : <Icon name={video ? 'run' : 'image'} size="small" tone={missing ? 'danger' : 'secondary'} />}
            <View pointerEvents="none" style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0,
              borderRadius: tile.radius, borderWidth: 1, borderColor: missing ? theme.colors.danger : theme.colors.divider }} />
          </View>
        );
      })}
    </View>
  );
}
