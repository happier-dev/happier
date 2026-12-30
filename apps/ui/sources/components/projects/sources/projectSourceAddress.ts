import {
  normalizeProjectSourceSubdirV1,
  type ProjectSourceRepositorySelectorV1,
  type ProjectSourceV1,
} from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { t } from '@/text';
import { formatMoment } from '@/utils/datetime/formatMoment';

/**
 * The repository address a person reads and types on a Source ("github.com/happier-dev/happier").
 *
 * A Source stores a resolved repository selector (forge deployment + owner/name). This is the one
 * text form of it: the rail's subtitle, the detail's meta line and the Address field all format
 * through here. Address resolution belongs to the Machine's SCM hosting provider registry.
 */
type ProviderValue = ProjectSourceRepositorySelectorV1['provider'];

function readDeploymentHost(baseUrl: string): string | null {
  try {
    const base = new URL(baseUrl);
    return `${base.host}${base.pathname.replace(/\/+$/u, '')}`;
  } catch { return null; }
}

function readProviderHost(provider: ProviderValue): string | null {
  return readDeploymentHost(provider.baseUrl);
}

/**
 * Whether typed text reads as a repository link — a web address, a host path like this file's own
 * "github.com/owner/name", or an scp-style "git@host:owner/name" — rather than search words. Only such text
 * is sent to a Machine's hosting owner, which alone decides what it names.
 */
export function isRepositoryAddressCandidate(text: string): boolean {
  const value = text.trim();
  if (!value || /\s/u.test(value)) return false;
  return /^[a-z][a-z0-9+.-]*:\/\/[^/]+\/[^/]+\/[^/]+/iu.test(value)
    || /^[^@/:]+@[^/:]+\.[^/:]+:[^/]+\/[^/]+/u.test(value)
    || /^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?::\d+)?\/[^/]+\/[^/]+/iu.test(value);
}

/** The repository name used for catalog search from a link or an owner/name shorthand. */
export function readRepositoryAddressName(text: string): string | null {
  const value = text.trim();
  const segments = value.replace(/^[a-z][a-z0-9+.-]*:\/\//iu, '').replace(/^([^@/:]+@[^/:]+):(?!\d+\/)/u, '$1/')
    .replace(/[?#].*$/u, '').split('/');
  const name = isRepositoryAddressCandidate(value) ? segments[2]
    : /^[\w.-]+\/[\w.-]+$/u.test(value) ? segments[1] : undefined;
  return name?.replace(/\.git$/iu, '') || null;
}

/** "github.com/happier-dev/happier", or the owner/name alone when the deployment is unknown. */
export function formatProjectSourceAddress(
  selector: ProjectSourceRepositorySelectorV1,
): string {
  const host = readProviderHost(selector.provider);
  const name = selector.repository.nameWithOwner;
  return host ? `${host}/${name}` : name;
}

/**
 * The same text form for a checkout whose repository the SCM owner already resolved (its accepted ref's
 * `repositoryIdentity`), so saving that checkout as a Source starts on its own address. Null when the
 * forge deployment is not a readable web address.
 */
export function formatRepositoryIdentityAddress(
  identity: Readonly<{ deployment: string; repository: string }>,
): string | null {
  const host = readDeploymentHost(identity.deployment);
  return host ? `${host}/${identity.repository}` : null;
}

/** "github.com/happier-dev/happier" for a repository Source, or "Stored in Happier" when repository-less (P40-R45). */
export function formatProjectSourceLocation(
  source: Pick<ProjectSourceV1, 'repository'>,
): string {
  return source.repository ? formatProjectSourceAddress(source.repository) : t('projects.sources.storedInHappier');
}

/**
 * "happier-dev/happier · v0.3 · apps/ios": the facts a list row needs to tell Sources apart. The whole
 * repository is the quiet default and stays unsaid; a folder is named only when one is chosen.
 *
 * The row's title is already the name. A Source without a repository presents "Stored in Happier" (P40-R45)
 * alongside when it was added (telling same-named Sources apart) and a Team owner when present.
 */
export function describeProjectSourceRow(
  source: Pick<ProjectSourceV1, 'repository' | 'defaultRef' | 'subdir'> & Partial<Pick<ProjectSourceV1, 'owner' | 'createdAt'>>,
  options?: Readonly<{ team?: string | null }>,
): string {
  // The Team it is shared with comes last, so a narrow row shortens it before the facts that tell Sources apart;
  // a named Team replaces the unnamed "Owned by the Team".
  const team = options?.team ? t('projects.sources.sharedWithTeam', { team: options.team }) : null;
  if (!source.repository) {
    return [
      t('projects.sources.storedInHappier'),
      source.createdAt === undefined
        ? null
        : t('projects.sources.addedAt', { time: formatMoment(source.createdAt, Date.now()) }),
      team ?? (source.owner?.kind === 'team' ? t('projects.sources.ownedByTeam') : null),
    ]
      .filter(Boolean)
      .join(' · ');
  }
  return [
    source.repository.repository.nameWithOwner,
    source.defaultRef,
    normalizeProjectSourceSubdirV1(source.subdir),
    team,
  ]
    .filter(Boolean)
    .join(' · ');
}
