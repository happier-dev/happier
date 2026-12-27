/** Recognizes placeholders emitted by this redactor, including URL-encoded segments. */
export function isRedactedPublicShareCapabilityUrl(rawUrl: string): boolean {
  try {
    return /(?:^|\/):(?:lookup|artifact|token)(?:\/|$)/.test(decodeURIComponent(new URL(rawUrl).pathname));
  } catch {
    return false;
  }
}

/**
 * Returns a log-safe representation of a URL that may contain a public-share,
 * invitation, native-auth, webhook, or browser Artifact bearer capability.
 */
export function redactPublicShareCapabilityUrl(rawUrl: string): string {
  const storedContentRedacted = rawUrl.replace(/(\/share\/artifact\/)([^/?#\s]+)(?:[?#][^\s]*)?/g, '$1:lookup').replace(
    /(\/s\/)([^/?#\s]+)(?:[?#][^\s]*)?/g,
    '$1:lookup',
  ).replace(/(\/a\/)([^/?#\s]+)(?:[?#][^\s]*)?/g, '$1:artifact')
    .replace(/(\/v1\/public-shares\/)([^/?#\s]+)(\/(?:content|comments|visual))(?=[/?#\s]|$)/g, '$1:lookup$3')
    .replace(/(\/v1\/artifact-signed-in-links\/)([^/?#\s]+)(\/join)(?=[/?#\s]|$)/g, '$1:lookup$3');
  const publicShareRedacted = storedContentRedacted.replace(
    /(\/(?:v1\/public-share|v1\/plugins\/webhooks|share(?!\/artifact\/)|join)\/)([^/?#\s]+)/g,
    '$1:token',
  );
  const nativeAuthRedacted = publicShareRedacted.replace(
    /(\/auth\/(?:email\/verify|password\/reset)\/)([^/?#\s]+)/g,
    '$1:token',
  );
  return nativeAuthRedacted.replace(
    /(\/v1\/plugins\/availability\/ui-artifacts\/browser\/)([^/?#\s]+)((?:\/[^?#\s]*)?)(?:[?#][^\s]*)?/g,
    '$1:token$3',
  );
}
