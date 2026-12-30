export function isRemotePluginArchiveLocator(value: string): boolean {
  try {
    const url = new URL(value.trim());
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return /^https?:/iu.test(value.trim());
  }
}

export function canonicalizeRemotePluginArchiveUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new Error('Invalid remote plugin archive source URL');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash) {
    throw new Error('Invalid remote plugin archive source URL');
  }
  // The reviewed URL is also the explicit Update source. Preserve query bytes,
  // ordering, and duplicates: dropping any parameter can select another archive.
  return url.toString();
}

/** The archive address as shown to people and Agents: a download address can carry its own permission after the `?`. */
export function displayPluginArchiveLocator(locator: string): string {
  return isRemotePluginArchiveLocator(locator) ? locator.split('?', 1)[0]! : locator;
}
