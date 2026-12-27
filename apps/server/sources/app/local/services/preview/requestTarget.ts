export const LOCAL_SERVICE_PUBLIC_ROUTE_PREFIX = '/v1/local-services/public/';

/** Slice the wire target using the admitted HTTP route or the public upgrade's route prefix. */
export function readLocalServiceRequestTarget(
    rawUrl: string | undefined,
    tokenField: 'previewToken' | 'publicToken',
    publicRoute?: 'matched' | 'detect',
): Readonly<{ path: string; search: string; encodedExposureId?: string }> {
    // Fastify also accepts absolute-form requests. Their authority is separate from the app target.
    const target = (rawUrl ?? '').replace(/^https?:\/\/[^/?#]+/iu, '');
    const queryStart = target.search(/[?#]/u);
    let path = queryStart === -1 ? target : target.slice(0, queryStart);
    let encodedExposureId: string | undefined;
    if (publicRoute) {
        const prefix = /^(\/[^/]*\/[^/]*\/[^/]*\/)([^/]*)/u.exec(path);
        if (prefix) {
            try {
                if (publicRoute === 'matched' || decodeURI(prefix[1]) === LOCAL_SERVICE_PUBLIC_ROUTE_PREFIX) {
                    encodedExposureId = prefix[2];
                    path = path.slice(prefix[0].length);
                }
            } catch {
                // A malformed escape cannot spell the public route prefix.
            }
        }
    }

    let search = '';
    if (queryStart !== -1) {
        const fields = target.slice(queryStart + 1).split('&').filter((field) => {
            const equals = field.indexOf('=');
            const name = equals === -1 ? field : field.slice(0, equals);
            if (!name.includes('%')) return name !== tokenField;
            try {
                return decodeURIComponent(name) !== tokenField;
            } catch {
                return true;
            }
        });
        if (fields.length > 0) search = `?${fields.join('&')}`;
    }
    return { path: path || '/', search, encodedExposureId };
}
