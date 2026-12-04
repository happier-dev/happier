import { BSKY_DEFAULT_SERVICE, blueskyAdapter, blueskyConstraints } from './providers/bluesky.js';
import { linkedinAdapter, linkedinConstraints } from './providers/linkedin.js';
import { xAdapter, xConstraints } from './providers/x.js';
import { mastodonProvider, mastodonConstraints } from './providers/mastodon.js';
import { devtoProvider, devtoConstraints } from './providers/devto.js';
import { facebookProvider, facebookConstraints, instagramProvider, instagramConstraints, threadsProvider, threadsConstraints } from './providers/meta.js';
import { asObject, field, refusal, type Adapter, type Constraints, type Transport } from './providers/contract.js';
import type { ProviderDescriptor } from './providerProtocol.js';

type Open = (io: Transport, grant: Record<string, unknown>) => Adapter;
const required = (value: unknown) => field(value, 'reconnect_required');
function tokenGrant(grant: Record<string, unknown>) {
    const identity = asObject(grant.identity);
    return { token: required(grant.token), identity: {
        id: required(identity.id), handle: required(identity.handle), displayName: required(identity.displayName),
        profileUrl: typeof identity.profileUrl === 'string' ? identity.profileUrl : '',
    }, scopes: Array.isArray(grant.scopes) ? grant.scopes.filter(value => typeof value === 'string') : [] };
}
function entry(id: string, displayName: string, constraints: Constraints, open: Open,
    { cloudEligible = true, supportsMetrics = false, eligible = () => cloudEligible }: {
        cloudEligible?: boolean; supportsMetrics?: boolean; eligible?: (grant: Record<string, unknown>) => boolean;
    } = {}) {
    const descriptor: ProviderDescriptor = { id, displayName, cloudEligible, supportsMetrics,
        supportsThreads: constraints.threadSupported, supportsVideo: constraints.maxVideoSizeBytes !== 0,
        supportsReplies: constraints.replyReadSupported, maxLength: constraints.maxLength, lengthUnit: constraints.lengthUnit };
    return { descriptor, open, eligible };
}

const builtIns = [
    entry('x', 'X', xConstraints, (io, grant) => xAdapter(io, tokenGrant(grant))),
    entry('linkedin', 'LinkedIn', linkedinConstraints, (io, grant) => linkedinAdapter(io, tokenGrant(grant))),
    entry('bluesky', 'Bluesky', blueskyConstraints, (io, grant) => {
        const session = asObject(grant.session);
        return blueskyAdapter(io, required(grant.serviceUrl), {
            did: required(session.did), handle: required(session.handle),
            accessJwt: required(session.accessJwt), refreshJwt: required(session.refreshJwt),
            ...(typeof session.pdsHost === 'string' ? { pdsHost: session.pdsHost } : {}),
        });
    }, { eligible: grant => grant.serviceUrl === BSKY_DEFAULT_SERVICE }),
    entry('mastodon', 'Mastodon', mastodonConstraints, (io, grant) => mastodonProvider(io, {
        ...tokenGrant(grant), origin: required(grant.origin), configuration: asObject(grant.configuration),
    }), { cloudEligible: false, supportsMetrics: true }),
    entry('devto', 'Dev.to', devtoConstraints, (io, grant) => devtoProvider(io, tokenGrant(grant))),
    entry('instagram', 'Instagram Business or Creator', instagramConstraints, (io, grant) => instagramProvider(io, tokenGrant(grant))),
    entry('facebook-pages', 'Facebook Pages', facebookConstraints, (io, grant) => facebookProvider(io, tokenGrant(grant))),
    entry('threads', 'Threads', threadsConstraints, (io, grant) => threadsProvider(io, tokenGrant(grant))),
];

const providers = new Map(builtIns.map(provider => [provider.descriptor.id, provider]));
export const nativeProviders = builtIns.map(provider => provider.descriptor);

export function openNativeProvider(id: string, material: string, io: Transport, hosted = false) {
    const provider = providers.get(id);
    if (!provider) throw refusal('unsupported_by_provider');
    let grant: Record<string, unknown>;
    try { grant = asObject(JSON.parse(material)); }
    catch { throw refusal('reconnect_required'); }
    if (hosted && !provider.eligible(grant)) throw refusal('unsupported_by_provider');
    return provider.open(io, grant);
}
