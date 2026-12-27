import semver from 'semver';

import type { PluginUpdatePolicyV1 } from '@happier-dev/protocol';

import type { NormalizeNpmArtifactRequestInput } from '@/plugins/distribution/npm/types';
import type { PluginStateRecord } from '@/plugins/store/state';

import type { PluginChangeRequest } from './changeContract';
import { DaemonPluginChangePreparationError } from './changeService';

type InstallNpmRequest = Extract<PluginChangeRequest, { kind: 'installNpm' }>;
type InstallArchiveRequest = Extract<PluginChangeRequest, { kind: 'installArchive' }>;
type InstallPathRequest = Extract<PluginChangeRequest, { kind: 'installPath' }>;

export type ResolvedInstalledPluginUpdate =
  | Readonly<{
      kind: 'npm';
      request: InstallNpmRequest & Readonly<{ registryOrigin: string }>;
      updatePolicy: Exclude<PluginUpdatePolicyV1, 'pinned'>;
    }>
  | Readonly<{ kind: 'archive'; request: InstallArchiveRequest }>
  | Readonly<{ kind: 'path'; request: InstallPathRequest }>
  | Readonly<{ kind: 'git'; request: Extract<PluginChangeRequest, { kind: 'installGit' }> }>;

export function projectNpmArtifactRequest(
  request: InstallNpmRequest,
  exactOrigin?: string,
): Omit<NormalizeNpmArtifactRequestInput, 'profiles'> {
  const profileId = request.registryProfileId;
  const registryOrigin = request.expectedMarketplaceListing?.registryOrigin ?? request.registryOrigin;
  // An installed update keeps its admitted profile. A listing without one stays anonymous.
  const origin = exactOrigin ?? (profileId ? undefined : request.expectedMarketplaceListing?.registryOrigin);
  return {
    packageName: request.packageName,
    ...(request.selector ? { selector: request.selector } : {}),
    ...(origin ? { exactRegistry: { origin, ...(profileId ? { profileId } : {}) } } : {
      ...(registryOrigin ? { registryOrigin } : {}),
      ...(profileId ? { explicitProfileId: profileId } : {}),
    }),
  };
}

function installedNpmUpdateSelector(version: string): string {
  const canonicalVersion = semver.valid(version);
  if (canonicalVersion !== version) {
    throw new DaemonPluginChangePreparationError(
      'plugin_update_trust_unavailable',
      `Installed plugin version '${version}' is not a canonical release version`,
    );
  }
  if (semver.prerelease(version) === null) return `>=${version}`;
  const parsed = semver.parse(version);
  if (!parsed) {
    throw new DaemonPluginChangePreparationError(
      'plugin_update_trust_unavailable',
      `Installed plugin version '${version}' is not a canonical release version`,
    );
  }
  return `>=${version} <${parsed.major}.${parsed.minor}.${parsed.patch}`;
}

export function resolveInstalledPluginUpdate(
  pluginId: string,
  record: PluginStateRecord | undefined,
): ResolvedInstalledPluginUpdate {
  if (!record) {
    throw new DaemonPluginChangePreparationError(
      'plugin_not_found',
      `Unknown plugin id: ${pluginId}`,
    );
  }
  const trust = record.install.trust;
  if (!trust || trust.pluginId !== pluginId) {
    throw new DaemonPluginChangePreparationError(
      'plugin_update_trust_unavailable',
      `Plugin '${pluginId}' has no current trusted update channel`,
    );
  }
  const updatePolicy = record.install.updatePolicy ?? 'allowed';
  if (updatePolicy === 'pinned') {
    throw new DaemonPluginChangePreparationError(
      'plugin_update_pinned',
      `Plugin '${pluginId}' is pinned and cannot advance until its update policy changes`,
    );
  }

  switch (trust.distribution.kind) {
    case 'git': {
      const { locator, subdirectory, catalog } = trust.distribution;
      return { kind: 'git', request: { kind: 'installGit', source: catalog ? { kind: 'gitCatalog', ...catalog }
        : { kind: 'git', locator, ...(subdirectory ? { subdirectory } : {}) } } };
    }
    case 'npm':
      return {
        kind: 'npm',
        request: {
          kind: 'installNpm',
          packageName: trust.distribution.packageName,
          selector: installedNpmUpdateSelector(record.install.manifestVersion),
          registryOrigin: trust.distribution.registryOrigin,
          ...(trust.distribution.registryProfileId
            ? { registryProfileId: trust.distribution.registryProfileId }
            : {}),
        },
        updatePolicy,
      };
    case 'archive':
      return {
        kind: 'archive',
        request: {
          kind: 'installArchive',
          locator: trust.distribution.source.kind === 'localFile'
            ? trust.distribution.source.canonicalPath
            : trust.distribution.source.canonicalUrl,
        },
      };
    case 'localPath':
      if (record.source.devWatch === true) {
        throw new DaemonPluginChangePreparationError(
          'plugin_development_update_requires_reload',
          `Development plugin '${pluginId}' advances through its registered source observer`,
        );
      }
      return {
        kind: 'path',
        request: {
          kind: 'installPath',
          locator: trust.distribution.canonicalPath,
        },
      };
  }
}
