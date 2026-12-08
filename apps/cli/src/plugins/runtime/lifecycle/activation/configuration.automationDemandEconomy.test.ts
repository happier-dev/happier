import { describe, expect, it, vi } from 'vitest';
import type { AutomationEventSourcesInvalidatedHostEventV1 } from '@happier-dev/protocol/plugins/events/hostReferencesV1';

import { observePluginConfigurationActivation } from './configuration';
import type { ActivationTarget } from './targets';

function createAutomationEventTarget(pluginId: string): ActivationTarget {
  return {
    provenance: 'first_party',
    source: { kind: 'bundled' },
    pluginId,
    manifestPath: `/virtual/${pluginId}/plugin.json`,
    daemonEntryPath: `/virtual/${pluginId}/daemon.js`,
    sourceSpec: { kind: 'package', locator: pluginId, trustPolicy: 'local_trusted', installPolicy: 'copy' },
    activationEvents: [],
    registrationRights: [{ family: 'events', localId: 'issue-created' }],
    manifest: {
      id: pluginId,
      activation: {
        events: [],
        configuration: { automationEventSources: true },
      },
    },
  } as unknown as ActivationTarget;
}

describe('observePluginConfigurationActivation automation event source demand economy', () => {
  it('skips redundant stored-definitions demand reads on definitionsChanged=false wakes while keeping real invalidations live', async () => {
    const controller = new AbortController();
    const listeners: Array<(event: AutomationEventSourcesInvalidatedHostEventV1) => void> = [];
    const readAutomationEventSourceDemand = vi.fn(async () => false);
    const activate = vi.fn(async () => undefined);

    const observer = await observePluginConfigurationActivation({
      targets: [
        createAutomationEventTarget('happier.posthog'),
        createAutomationEventTarget('happier.scm.github'),
        createAutomationEventTarget('happier.sentry'),
      ],
      accountStorage: {
        readCollectionPresence: vi.fn(),
      } as never,
      readAutomationEventSourceDemand,
      readArtifactKindDemand: vi.fn(async () => false),
      subscribeArtifactKinds: () => () => {},
      subscribeAutomationEventSources: (listener) => {
        listeners.push(listener);
        return () => {};
      },
      activate,
      isActivated: () => false,
      isTargetCurrent: () => true,
      readOccurrenceId: () => 'occ-1',
      isCurrent: () => true,
      signal: controller.signal,
    });

    try {
      // Initial startup check probes each configured plugin once.
      expect(readAutomationEventSourceDemand).toHaveBeenCalledTimes(3);

      // Account settings / connected-services wakes carry definitionsChanged: false -> 0 extra probes.
      for (const listener of listeners) {
        listener({ definitionsChanged: false });
        listener({ definitionsChanged: false, pluginIds: ['happier.scm.github'] });
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(readAutomationEventSourceDemand).toHaveBeenCalledTimes(3);

      // A real targeted invalidation probes only the named plugin.
      for (const listener of listeners) {
        listener({ pluginIds: ['happier.scm.github'] });
      }
      await vi.waitFor(() => expect(readAutomationEventSourceDemand).toHaveBeenCalledTimes(4));
      expect(readAutomationEventSourceDemand).toHaveBeenLastCalledWith('happier.scm.github', controller.signal);

      // A real broadcast invalidation probes all unactivated automationEventSources plugins.
      for (const listener of listeners) {
        listener({ definitionsChanged: true });
      }
      await vi.waitFor(() => expect(readAutomationEventSourceDemand).toHaveBeenCalledTimes(7));
    } finally {
      observer.dispose();
    }
  });
});
