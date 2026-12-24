import { encodeBase64 } from '@/encryption/base64';
import { withHomeCertificateFetch } from '@/sync/http/withHomeCertificateFetch';
import { isHomeClientCertificateConnected } from '@/sync/runtime/homeClientCertificates/runtime';
import { LruMap } from '@/utils/cache/lruMap';

/** The address of a stored Home picture never changes its bytes, so a face in a list is read once while it is in recent use. */
const pictures = new LruMap<string, Promise<string | null>>({ maxEntries: 64 });

/** The platform's picture loader can't present a client certificate. True when it would certainly be refused. */
export function needsHomeCertificateForImage(uri: string): boolean {
    return uri.startsWith('https:') && isHomeClientCertificateConnected(uri);
}

/** Reads a picture with the certificate this device chose for its Home; null when there is none or no picture. */
export function loadHomeCertificateImage(uri: string): Promise<string | null> {
    if (!uri.startsWith('https:')) return Promise.resolve(null);
    let picture = pictures.get(uri);
    if (!picture) {
        picture = readPicture(uri).catch(() => null);
        pictures.set(uri, picture);
        void picture.then(loaded => { if (!loaded) pictures.delete(uri); });
    }
    return picture;
}

async function readPicture(uri: string): Promise<string | null> {
    return await withHomeCertificateFetch(uri, undefined, async request => {
        if (!request) return null;
        const response = await request(uri);
        const type = response.headers.get('content-type');
        if (!response.ok || !type?.startsWith('image/')) return null;
        return `data:${type};base64,${encodeBase64(new Uint8Array(await response.arrayBuffer()))}`;
    });
}
