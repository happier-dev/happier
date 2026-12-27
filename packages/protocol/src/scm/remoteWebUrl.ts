/**
 * A remote's browsable page, read from the URL git reports for it (`fetchUrl`/`pushUrl`).
 *
 * Only network remotes have one: `https://host/path`, `ssh://[user@]host[:port]/path` and the scp-like
 * `user@host:path`. A web remote keeps its own port; credentials, an SSH port and a trailing `.git` never
 * reach the page URL. Local paths,
 * `file://` URLs and anything else return `null`, so a caller never offers a link that leads nowhere.
 */
export type ScmRemoteWebLink = Readonly<{ url: string; path: string }>;

const SCP_LIKE = /^[^\s/@:]+@([^\s/:]+):(?!\/)(.+)$/;

export function resolveScmRemoteWebLink(
  remoteUrl: string,
): ScmRemoteWebLink | null {
  const value = remoteUrl.trim();
  let origin: string;
  let rawPath: string;
  const scp = SCP_LIKE.exec(value);
  if (scp) {
    origin = `https://${scp[1]!}`;
    rawPath = scp[2]!;
  } else {
    let parsed: URL;
    try {
      parsed = new URL(value);
    } catch {
      return null;
    }
    if (
      parsed.protocol !== 'https:' &&
      parsed.protocol !== 'http:' &&
      parsed.protocol !== 'ssh:' &&
      parsed.protocol !== 'git:'
    )
      return null;
    if (!parsed.hostname) return null;
    origin = parsed.port && parsed.protocol.startsWith('http')
      ? `${parsed.protocol}//${parsed.host}` : `https://${parsed.hostname}`;
    rawPath = parsed.pathname;
  }
  const path = rawPath.replace(/^\/+|\/+$/g, '').replace(/\.git$/, '');
  if (!path || !path.includes('/')) return null;
  return { url: `${origin}/${path}`, path };
}
