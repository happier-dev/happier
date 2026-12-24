import type { RegistrySourceDescriptorV1 } from './registrySourcesV1.js';
import type { RegistryFormatAdapterV1 } from './formats/registryFormatAdapterV1.js';
import { readGitHubRepositoryV1 } from './formats/github.js';

export function isUserGitHubRegistrySourceV1(source: RegistrySourceDescriptorV1): boolean {
  return source.origin.kind === 'user' && 'url' in source && readGitHubRepositoryV1(source.url) !== null;
}

/** D13/R4's single placement decision; the host only executes this ordered plan. */
export function resolveRegistryFetchPlanV1(input: Readonly<{ host: 'web' | 'native' | 'node';
  adapter: RegistryFormatAdapterV1; source: RegistrySourceDescriptorV1; op?: 'list' | 'read' | 'files'; themeContent?: true }>): readonly ('direct' | 'daemon')[] {
  if (input.host === 'node') return ['direct'];
  if ('packageContent' in input.source) return ['daemon'];
  // GitHub answers at another address than the registry's own, so its token stays on a computer.
  if (input.source.token && readGitHubRepositoryV1(input.source.url)) return ['daemon'];
  // IR-99: platform HTTP cannot read non-GitHub repositories, including
  // retained 0.2 SSH/git/local sources. Their SCM reader lives on the daemon.
  if (input.source.format === 'git' && !input.adapter.browserFetchable(input.source)) return ['daemon'];
  if (isUserGitHubRegistrySourceV1(input.source)) return ['direct', 'daemon'];
  if (input.host === 'native') {
    if (input.source.format === 'open-vsx' && input.themeContent) return ['daemon'];
    // A private registry may answer only inside the network a computer is in.
    return input.source.token ? ['direct', 'daemon'] : ['direct'];
  }
  const browserFetchable = input.adapter.browserFetchable(input.source)
    || input.source.format === 'skills-sh' && input.op !== undefined && input.op !== 'list';
  if (!browserFetchable) return ['daemon'];
  return input.source.origin.kind === 'user' || input.source.origin.kind === 'organization' ? ['direct', 'daemon'] : ['direct'];
}
