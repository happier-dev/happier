import { isDeepStrictEqual } from 'node:util';

import type { HomeConnectionDescriptorV1 } from '@happier-dev/protocol';

import { isLoopbackHttpServerUrl } from './serverUrlClassification';

type HomeEndpoint = HomeConnectionDescriptorV1['endpoints'][number];

// A Home republishes its direct addresses whenever it restarts or its network changes. They are
// route hints; the endpoint id and relays are what make it the known endpoint.
const withoutDirectAddresses = (endpoint: HomeEndpoint) => ({ ...endpoint, directAddresses: undefined });

export function isSameHomeEndpoint(left: HomeEndpoint, right: HomeEndpoint): boolean {
  return isDeepStrictEqual(withoutDirectAddresses(left), withoutDirectAddresses(right));
}

/** Whether a connection made with one descriptor is still the right one for the other. */
export function isSameHomeRoute(
  left: HomeConnectionDescriptorV1,
  right: HomeConnectionDescriptorV1,
  reachedApplicationOrigin?: string,
): boolean {
  // A verified connection at the Home's canonical loopback address does not use
  // its advertised application endpoint. Keep comparing the identity and Iroh routes.
  const usesCanonicalLoopback = reachedApplicationOrigin !== undefined
    && reachedApplicationOrigin === left.canonicalServerUrl && reachedApplicationOrigin === right.canonicalServerUrl
    && isLoopbackHttpServerUrl(reachedApplicationOrigin);
  const route = (descriptor: HomeConnectionDescriptorV1) => ({
    ...descriptor,
    revision: undefined,
    endpoints: descriptor.endpoints
      .filter(endpoint => !usesCanonicalLoopback || endpoint.kind !== 'https')
      .map(withoutDirectAddresses),
  });
  return isDeepStrictEqual(route(left), route(right));
}
