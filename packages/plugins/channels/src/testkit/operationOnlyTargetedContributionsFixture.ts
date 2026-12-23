import type {
  TargetedContributionSnapshot,
  TargetedContributionsService,
  DefinedPluginManifest,
} from '@happier-dev/plugin-sdk';
import type { TargetedContributionPointRef } from '@happier-dev/plugin-sdk/contributions';
import type { PluginTestkit } from '@happier-dev/plugin-sdk/testing';

import { CHANNELS_PROVIDER_POINT_REF } from '../manifest.js';

function addressesPoint(target: unknown, point: TargetedContributionPointRef<unknown>): boolean {
  return typeof target === 'object' && target !== null && 'pluginId' in target && 'pointId' in target
    && target.pluginId === point.targetPluginId && target.pointId === point.id;
}

/**
 * Explicit adapter for operation-only test composition, defaulting to Channels
 * V1. Descriptor admission is covered by the production CLI owner; these tests
 * do not consume provider presentation. The public testkit does not install this as a normal
 * service: production cold admission remains covered by the CLI owner, while
 * these operation-composition tests consume only the structural operation
 * handles the testkit can honestly issue.
 */
export function channelsOperationOnlyTargetedContributionsFixture(
  target: PluginTestkit,
  expectedPoint: TargetedContributionPointRef<unknown> = CHANNELS_PROVIDER_POINT_REF,
  descriptorContributors: readonly DefinedPluginManifest[] = [],
): TargetedContributionsService {
  return Object.freeze({
    observeForSelf<TContribution>(
      point: TargetedContributionPointRef<TContribution>,
      _options: Readonly<{ onInvalidated: () => void }>,
    ) {
      if (point.targetPluginId !== expectedPoint.targetPluginId
        || point.id !== expectedPoint.id
        || point.protocol.id !== expectedPoint.protocol.id
        || point.protocol.version !== expectedPoint.protocol.version) {
        throw new TypeError('The structural fixture only supports its selected operation-only point.');
      }
      return Object.freeze({
        dispose() {},
        async readCurrent(options?: Readonly<{ signal?: AbortSignal }>) {
          options?.signal?.throwIfAborted();
          const snapshot = target.readTargetedContributionFixture(expectedPoint);
          options?.signal?.throwIfAborted();
          // Supply descriptors from the real contributor declarations when the
          // consumer needs native facts; full cold host admission stays external.
          return { ...snapshot, contributions: snapshot.contributions.map(entry => {
            const contributor = descriptorContributors.find(manifest => manifest.id === entry.contributor.pluginId);
            const declaration = contributor?.contributes.targetedPluginContributions?.find(candidate =>
              candidate.id === entry.contributor.contributionId && addressesPoint(candidate.target, point));
            return declaration ? { ...entry, descriptor: declaration.descriptor } : entry;
          }) } as unknown as TargetedContributionSnapshot<TContribution>;
        },
      });
    },
  });
}

/** Host metadata boundary for consumers that never invoke a provider operation. */
export function channelsProviderDescriptorFixture(manifest: DefinedPluginManifest): TargetedContributionsService {
  return { observeForSelf<TContribution>(point: TargetedContributionPointRef<TContribution>) {
    return { dispose() {}, async readCurrent(): Promise<TargetedContributionSnapshot<TContribution>> {
      const sourceCustody = { kind: 'development', registeredRootId: 'channels-provider-descriptor-fixture' } as const;
      const contributions = (manifest.contributes.targetedPluginContributions ?? [])
        .filter(entry => addressesPoint(entry.target, point))
        .map(entry => ({ contributor: { pluginId: manifest.id, contributionId: entry.id,
          occurrenceId: 'descriptor-fixture', sourceCustody }, protocol: entry.protocol, descriptor: entry.descriptor,
          operations: {} }));
      // Operations are intentionally absent at this host boundary: these readers
      // consume only real declaration facts, not fabricated executable handles.
      return { occurrenceId: 'descriptor-fixture', sourceCustody, contributions: contributions as unknown as readonly TContribution[] };
    } };
  } };
}

export function channelsTargetedContributionServices(
  target: PluginTestkit,
  descriptorContributors: readonly DefinedPluginManifest[] = [],
): Readonly<{ targetedContributions: TargetedContributionsService }> {
  return Object.freeze({
    targetedContributions: channelsOperationOnlyTargetedContributionsFixture(target, CHANNELS_PROVIDER_POINT_REF, descriptorContributors),
  });
}
