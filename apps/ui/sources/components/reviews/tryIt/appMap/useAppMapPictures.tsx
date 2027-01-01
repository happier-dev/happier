import * as React from 'react';
import type { ReviewTryItRecordingV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';

import type { FilePreviewSource } from '@/components/ui/media/useFilePreviewSource';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { useTryItRecordingMedia } from '../ReviewTryItPlayer';
import type { AppFeatureCover } from './appFeatureEvidence';
import { renderAppFeatureCover } from './renderAppFeatureCover';

type Film = { uri: Promise<string>; arrive: (uri: string) => void; fail: () => void; queue: Promise<unknown> };

function openFilm(): Film {
    let arrive: Film['arrive'] = () => {};
    let fail: Film['fail'] = () => {};
    const uri = new Promise<string>((resolve, reject) => { arrive = resolve; fail = () => reject(new Error('recordingUnavailable')); });
    // Whoever draws a picture of it hears that it failed; without a picture nobody has to.
    uri.catch(() => undefined);
    return { uri, arrive, fail, queue: Promise.resolve() };
}

/** Holds one recording of the round, read by the Review's own reader, while pictures are taken out of it. */
function FilmSource(props: Readonly<{ recording: ReviewTryItRecordingV1; lifetime: ServerAccountScopeLifetime; film: Film; onFailed: (recordingId: string) => void }>) {
    const { film, lifetime, onFailed, recording } = props;
    const { failed, uri } = useTryItRecordingMedia(recording, lifetime, true);
    React.useEffect(() => { if (uri) film.arrive(uri); }, [film, uri]);
    React.useEffect(() => { if (failed) { film.fail(); onFailed(recording.recordingId); } }, [failed, film, onFailed, recording.recordingId]);
    return null;
}

/**
 * The pictures out of the round's recordings: `sourceOf` for the screen and `bytesOf` for the project are the same frame
 * and the same crop. Pictures of one recording are taken one after another.
 */
export function useAppMapPictures(lifetime: ServerAccountScopeLifetime | null, recordings: readonly ReviewTryItRecordingV1[]) {
    const films = React.useRef(new Map<string, Film>());
    const sources = React.useRef(new Map<string, FilePreviewSource>());
    const [failed, setFailed] = React.useState<ReadonlySet<string>>(() => new Set());
    const onFailed = React.useCallback((id: string) => setFailed(current => new Set(current).add(id)), []);
    const filmOf = React.useCallback((id: string) => {
        let film = films.current.get(id);
        if (!film) films.current.set(id, film = openFilm());
        return film;
    }, []);
    const bytesOf = React.useCallback(async (cover: AppFeatureCover, signal: AbortSignal): Promise<Uint8Array> => {
        const film = filmOf(cover.recording.recordingId);
        const uri = await film.uri;
        const picture = film.queue.then(async () => {
            signal.throwIfAborted();
            return renderAppFeatureCover(uri, cover, signal);
        });
        film.queue = picture.catch(() => undefined);
        const result = await picture;
        if (!result.ok) throw new Error(result.reason);
        return result.png;
    }, [filmOf]);
    const sourceOf = React.useCallback((cover: AppFeatureCover): FilePreviewSource | null => {
        if (!lifetime) return null;
        const { atMs, crop, recording } = cover;
        const id = JSON.stringify(['app-map-cover', lifetime.scope.serverId, lifetime.scope.accountId, recording.sessionId, recording.recordingId, atMs, crop]);
        let source = sources.current.get(id);
        if (!source) sources.current.set(id, source = { kind: 'resource', id, name: 'picture.png', lifetime, readBytes: async signal => ({ bytes: await bytesOf(cover, signal), mimeType: 'image/png' }) });
        return source;
    }, [bytesOf, lifetime]);
    const holders = lifetime ? recordings.map(recording => <FilmSource key={recording.recordingId} recording={recording} lifetime={lifetime} film={filmOf(recording.recordingId)} onFailed={onFailed} />) : null;
    return { holders, failed, sourceOf, bytesOf };
}
