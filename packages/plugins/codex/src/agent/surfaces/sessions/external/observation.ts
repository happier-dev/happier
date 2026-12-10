import { join } from 'node:path';

import type {
  AgentExternalSessionObservationContribution,
  AgentExternalSessionsResolvedIdentity,
} from '@happier-dev/plugin-sdk/sessions/external';
import {
  createExternalSessionFileActivityFacts,
  createExternalSessionObservationFailureFacts,
  createExternalSessionObservationKey,
} from '@happier-dev/plugin-sdk/sessions/external';

import {
  resolveConfiguredCodexHomePath,
  homeEntries,
} from '../../../rollout/discovery/homeEntries.js';
import {
  inventoryCodexRootSessionRolloutFiles,
  CodexRolloutObservationInventory,
  CodexRolloutObservationInventories,
  codexRolloutObservationInventories,
  type CodexRolloutFile,
} from '../../../rollout/discovery/sessionsForHome.js';
import {
  validateCodexExternalSessionsSourcePolicy,
} from './sourceValidation.js';
import {
  projectAgentExternalSessionSourceToCodex,
  type CodexExternalSessionSource,
} from './models.js';
import { readExactCodexProviderSessionId } from '../../../../protocol/runtimeDescriptorV1.js';

const RESOURCE_KEY_PREFIX = 'codex-rollout-set-resource-v1:';
const LINK_KEY_PREFIX = 'codex-rollout-set-link-v1:';
const MAX_REMOTE_SESSION_ID_LENGTH = 2_000;

type ResolvedCodexObservationIdentity = Readonly<{
  codexHome: string;
  remoteSessionId: string;
  source: CodexExternalSessionSource;
}>;


function readOptionalString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0
    ? value.trim()
    : null;
}

function isSafeConnectedServiceId(raw: unknown): raw is string {
  return typeof raw === 'string'
    && /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/u.test(raw.trim());
}

function toCodexExternalSessionSource(
  identity: AgentExternalSessionsResolvedIdentity,
): CodexExternalSessionSource {
  const source = projectAgentExternalSessionSourceToCodex(identity.source);
  if (!source) throw new Error('provider/source mismatch');
  return source;
}

function resolveIdentity(
  identity: AgentExternalSessionsResolvedIdentity,
  env: NodeJS.ProcessEnv,
): ResolvedCodexObservationIdentity {
  // Codex minted this id; observation keys and rollout matching use its exact
  // bytes, and the length ceiling stays a bound on that raw value.
  const remoteSessionId = readExactCodexProviderSessionId(identity.remoteSessionId);
  if (
    !remoteSessionId
    || remoteSessionId.length > MAX_REMOTE_SESSION_ID_LENGTH
  ) {
    throw new Error('Codex observation requires a bounded native session id');
  }
  const requestedSource = toCodexExternalSessionSource(identity);
  const configuredCodexHomePath = resolveConfiguredCodexHomePath(env);
  const validation = validateCodexExternalSessionsSourcePolicy({
    source: requestedSource,
    configuredCodexHomePath,
    canonicalRequestedHomePath: readOptionalString(requestedSource.homePath),
    isSafeConnectedServiceId,
  });
  if (!validation.ok || validation.source.kind !== 'codexHome') {
    throw new Error(validation.ok ? 'provider/source mismatch' : validation.error);
  }
  const codexHome = readOptionalString(validation.source.homePath);
  if (!codexHome) {
    throw new Error('Codex observation requires a canonical home path');
  }
  return {
    codexHome,
    remoteSessionId,
    source: validation.source,
  };
}

function describeResolvedIdentityFromInventory(
  resolved: ResolvedCodexObservationIdentity,
  inventory: Readonly<{
    sourceGeneration: readonly string[];
    files: readonly Pick<CodexRolloutFile, 'filePath'>[];
  }>,
): Readonly<{
  resourceKey: string;
  linkKey: string;
  changeObservation: 'watch_file_changes';
  watchFileChanges: Readonly<{
    files: string[];
    topologyDirectories: string[];
  }>;
}> {
  const { resourceKey, linkKey } = groupResolvedIdentity(resolved);
  const files = inventory.files
    .map(({ filePath }) => filePath)
    .sort((left, right) => left.localeCompare(right));
  if (files.length === 0 || files.length > 32) {
    throw new Error(
      'Codex observation requires a complete bounded rollout file set',
    );
  }
  const topologyDirectories = Array.from(new Set([
    join(resolved.codexHome, 'sessions'),
    join(resolved.codexHome, 'archived_sessions'),
  ])).sort((left, right) => left.localeCompare(right));
  if (topologyDirectories.length !== 2) {
    throw new Error(
      'Codex observation requires two distinct bounded topology roots',
    );
  }
  return {
    resourceKey,
    linkKey,
    changeObservation: 'watch_file_changes',
    watchFileChanges: { files, topologyDirectories },
  };
}

function groupResolvedIdentity(
  resolved: ResolvedCodexObservationIdentity,
): Readonly<{ resourceKey: string; linkKey: string }> {
  return {
    resourceKey: createExternalSessionObservationKey(RESOURCE_KEY_PREFIX, JSON.stringify([resolved.codexHome])),
    linkKey: createExternalSessionObservationKey(LINK_KEY_PREFIX, JSON.stringify([resolved.codexHome, resolved.remoteSessionId])),
  };
}

function clampObservationTime(nowMs: number): number {
  if (!Number.isFinite(nowMs)) return 0;
  return Math.max(
    0,
    Math.min(Number.MAX_SAFE_INTEGER, Math.trunc(nowMs)),
  );
}

export function createCodexExternalSessionObservationContribution(params: Readonly<{
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  inventories?: CodexRolloutObservationInventories;
}> = {}): AgentExternalSessionObservationContribution {
  const readEnv = () => params.env ?? process.env;
  const now = params.now ?? Date.now;
  const inventories = params.inventories ?? new CodexRolloutObservationInventories();

  return Object.freeze({
    describeResource(request) {
      return groupResolvedIdentity(resolveIdentity(request, readEnv()));
    },

    observeResource(request) {
      request.signal.throwIfAborted();
      if (!request.resourceKey.startsWith(RESOURCE_KEY_PREFIX)) {
        throw new Error('Codex observation resource key is invalid');
      }
      // The activation facet cannot consume the host-owned fileFollow service.
      // Reconciliation remains useful without coupling status to transcript
      // follow or creating a second watcher, timer, registry, or currentness owner.
      return Object.freeze({ dispose() {} });
    },

    async reconcileResource(request) {
      request.signal.throwIfAborted();
      if (!request.resourceKey.startsWith(RESOURCE_KEY_PREFIX)) {
        throw new Error('Codex observation resource key is invalid');
      }
      if (request.links.length === 0) {
        throw new Error(
          'Codex observation reconciliation requires a current link',
        );
      }
      const observedAtMs = clampObservationTime(now());
      const resolvedLinks = request.links.map((link) => {
        try {
          return {
            link,
            resolved: resolveIdentity(link.linkedSource, readEnv()),
          } as const;
        } catch {
          return { link, resolved: null } as const;
        }
      });
      request.signal.throwIfAborted();

      const qualifiedLinks = await Promise.all(resolvedLinks.map(
        async ({ link, resolved }) => {
          if (!resolved) return { link, resolved, home: null } as const;
          try {
            const homes = await homeEntries({
              source: resolved.source,
              env: readEnv(),
            });
            request.signal.throwIfAborted();
            return {
              link,
              resolved,
              home: homes[0] ?? null,
            } as const;
          } catch (error) {
            if (request.signal.aborted) throw error;
            return { link, resolved, home: null } as const;
          }
        },
      ));
      request.signal.throwIfAborted();
      const firstQualified = qualifiedLinks.find(
        (entry) => entry.resolved !== null && entry.home !== null,
      );
      if (!firstQualified?.resolved || !firstQualified.home) {
        return request.purpose === 'resource_descriptors'
          ? {
            purpose: 'resource_descriptors',
            outcomes: request.links.map((link) => ({
              kind: 'unavailable' as const,
              linkKey: link.linkKey,
            })),
          }
          : {
            purpose: 'observation_evidence',
            outcomes: request.links.map((link) => ({
              linkKey: link.linkKey,
              facts: createExternalSessionObservationFailureFacts(observedAtMs),
            })),
          };
      }
      // homeEntries is the canonical source boundary and returns exactly one
      // qualified user/profile/group home. It may realpath a platform alias
      // such as /var -> /private/var, so consume its verified path directly.
      const firstResolved = firstQualified.resolved;
      const home = firstQualified.home;

      const lifetime = request.observation?.lifetime;
      lifetime?.throwIfAborted();
      const observationInventory = lifetime
        ? inventories.observe(home.codexHome, lifetime)
        : new CodexRolloutObservationInventory();

      const inventory = await inventoryCodexRootSessionRolloutFiles({
        observationInventory,
        codexHome: home.codexHome,
        remoteSessionIds: qualifiedLinks.flatMap(({ resolved, home: linkHome }) => (
          resolved?.codexHome === firstResolved.codexHome
          && linkHome?.codexHome === home.codexHome
            ? [resolved.remoteSessionId]
            : []
        )),
        signal: request.signal,
        ...(request.observation?.changedFiles ? { changedFiles: request.observation.changedFiles } : {}),
      });
      const filesByRemoteSessionId = new Map(
        inventory.requested.map(({ remoteSessionId, files }) => [
          remoteSessionId,
          files,
        ]),
      );
      const expectedResourceKey = groupResolvedIdentity(firstResolved).resourceKey;
      if (request.purpose === 'resource_descriptors') {
        const outcomes = qualifiedLinks.map(({ link, resolved, home: linkHome }) => {
          const files = (
            resolved?.codexHome === firstResolved.codexHome
            && linkHome?.codexHome === home.codexHome
          )
            ? filesByRemoteSessionId.get(resolved.remoteSessionId) ?? []
            : [];
          if (!resolved || !linkHome) {
            return {
              kind: 'unavailable' as const,
              linkKey: link.linkKey,
            };
          }
          try {
            const descriptor = describeResolvedIdentityFromInventory(
              resolved,
              {
                sourceGeneration: inventory.sourceGeneration,
                files,
              },
            );
            if (
              resolved.codexHome !== firstResolved.codexHome
              || linkHome.codexHome !== home.codexHome
              || descriptor.linkKey !== link.linkKey
            ) {
              return {
                kind: 'unavailable' as const,
                linkKey: link.linkKey,
              };
            }
            return {
              kind: 'described' as const,
              descriptor,
            };
          } catch {
            return {
              kind: 'unavailable' as const,
              linkKey: link.linkKey,
            };
          }
        });
        request.signal.throwIfAborted();
        return {
          purpose: 'resource_descriptors',
          outcomes,
        };
      }

      const outcomes = qualifiedLinks.map(({ link, resolved, home: linkHome }) => {
        const files = (
          resolved?.codexHome === firstResolved.codexHome
          && linkHome?.codexHome === home.codexHome
        )
          ? filesByRemoteSessionId.get(resolved.remoteSessionId) ?? []
          : [];
        const expectedLinkKey = resolved
          ? groupResolvedIdentity(resolved).linkKey
          : null;
        if (
          !resolved
          || !linkHome
          || resolved.codexHome !== firstResolved.codexHome
          || linkHome.codexHome !== home.codexHome
          || request.resourceKey !== expectedResourceKey
          || link.linkKey !== expectedLinkKey
          || files.length === 0
          || files.length > 32
        ) {
          return {
            linkKey: link.linkKey,
            facts: createExternalSessionObservationFailureFacts(observedAtMs),
          };
        }
        const latestMtimeMs = files.reduce<number | null>(
          (latest, file) => (
            latest === null || file.mtimeMs > latest
              ? file.mtimeMs
              : latest
          ),
          null,
        );
        return {
          linkKey: link.linkKey,
          facts: latestMtimeMs === null
            ? createExternalSessionObservationFailureFacts(observedAtMs)
            : createExternalSessionFileActivityFacts({
              updatedAtMs: latestMtimeMs,
              env: readEnv(),
              nowMs: observedAtMs,
            }),
        };
      });
      request.signal.throwIfAborted();
      return {
        purpose: 'observation_evidence',
        outcomes,
      };
    },
  });
}

export const codexExternalSessionObservationContribution =
  createCodexExternalSessionObservationContribution({ inventories: codexRolloutObservationInventories });
