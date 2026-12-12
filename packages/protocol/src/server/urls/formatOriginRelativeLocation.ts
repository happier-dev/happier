/** Serialize an HTTP(S) URL as a Location relative to its origin. */
export function formatOriginRelativeLocation(url: URL): string {
  // Keep the original pathname while making the reference unambiguously relative.
  const path = url.pathname.startsWith('//') ? `/.${url.pathname}` : url.pathname;
  return `${path}${url.search}${url.hash}`;
}
