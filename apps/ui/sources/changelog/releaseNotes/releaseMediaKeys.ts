type MediaKeys = { key?: string; posterKey?: string };
type ReleaseMediaCard = Readonly<{ kind: 'list' }> | Readonly<{
    kind: 'image' | 'video';
    media: MediaKeys & Readonly<{ mobile?: MediaKeys; desktop?: MediaKeys }>;
}>;
type ReleaseMedia = Readonly<{ releaseId: string; cards: readonly ReleaseMediaCard[] }>;

function visitReleaseMediaKeys(
    release: ReleaseMedia,
    visit: (media: MediaKeys, field: keyof MediaKeys, key: string) => void,
): void {
    const prefix = `${release.releaseId}/`;
    const qualify = (key: string) => key.startsWith(prefix) ? key : prefix + key;
    for (const card of release.cards) {
        if (card.kind === 'list') continue;
        for (const media of [card.media, card.media.mobile, card.media.desktop]) {
            if (!media) continue;
            const key = media.key;
            if (key) visit(media, 'key', qualify(key));
            const poster = media.posterKey;
            if (card.kind === 'video' && poster) {
                visit(media, 'posterKey', qualify(poster));
            }
        }
    }
}

export function collectReleaseMediaKeys(release: ReleaseMedia): readonly string[] {
    const keys = new Set<string>();
    visitReleaseMediaKeys(release, (_media, _field, key) => keys.add(key));
    return [...keys];
}

/** Qualify the validated manifest copy before cards reach the media resolver. */
export function qualifyReleaseMediaKeys(release: ReleaseMedia): void {
    visitReleaseMediaKeys(release, (media, field, key) => { media[field] = key; });
}
