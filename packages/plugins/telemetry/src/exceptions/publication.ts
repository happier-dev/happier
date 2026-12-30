import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { admitCheckpointedPluginEventObservationV1 } from '@happier-dev/plugin-sdk/events';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import {
  buildTriageEntryRouteSegmentV1,
  TriageIssueTransitionV1Schema,
  TriageReadConfiguredSourceInstancesResultV1Schema,
  TRIAGE_SOURCES_READ_CONFIGURED_ACTION_REF_V1,
} from '@happier-dev/triage-protocol/v1';
import {
  publishTriageIssueTransitionV1,
  TRIAGE_ISSUE_EVENT_LOCAL_ID_V1,
} from '@happier-dev/triage-sources/runtime';
import type { ExceptionIssuePublicationBatch } from './issueWriter.js';
import {
  exceptionLocalRefV1,
  isTelemetryExceptionInstanceV1,
  TELEMETRY_EXCEPTION_SOURCE_V1,
} from './source.js';

export const TELEMETRY_EXCEPTION_EVENT_REF_V1 = Object.freeze({
  pluginId: TELEMETRY_EXCEPTION_SOURCE_V1.pluginId,
  localId: TRIAGE_ISSUE_EVENT_LOCAL_ID_V1,
});
const DISPLAY_NAME = 'Happier exceptions';

/**
 * Post-commit publication for the collector's single issue writer (M10).
 * Each committed lifecycle transition becomes one AE observation (AE owns
 * matching and dedupe) and then goes through the shared Triage transition
 * publisher that vendor observers use. Count or last-seen changes never reach
 * here. Without a configured Happier exceptions source in this Account there is
 * nothing to address, so nothing is published; the record stays readable.
 */
export function createExceptionIssuePublisher(
  context: PluginInvocationContext,
): ExceptionIssuePublicationBatch {
  async function readActiveInstances() {
    const listing = TriageReadConfiguredSourceInstancesResultV1Schema.parse(
      await context.services.actions.execute(
        TRIAGE_SOURCES_READ_CONFIGURED_ACTION_REF_V1,
        { v: 1, source: TELEMETRY_EXCEPTION_SOURCE_V1 },
        { signal: context.signal },
      ),
    );
    if (listing.kind !== 'read') return [];
    return listing.instances.filter(
      (record) =>
        record.lifecycle === 'active' &&
        isTelemetryExceptionInstanceV1(record.configured),
    );
  }
  return () => {
    // A committed ingest batch or replay page shares one demand read, and
    // count-only batches never look up configured sources.
    let activeInstances: ReturnType<typeof readActiveInstances> | undefined;
    return async ({ phase, row }) => {
      activeInstances ??= readActiveInstances();
      const entryRef = {
        source: TELEMETRY_EXCEPTION_SOURCE_V1,
        ...exceptionLocalRefV1(row.rowId, undefined, row.value.environmentId),
      };
      const issueRef = buildTriageEntryRouteSegmentV1(entryRef);
      const instances = await activeInstances;
      await Promise.all(instances.map(async (record) => {
        const sourceInstanceId = record.configured.instance.sourceInstanceId;
        const transition = TriageIssueTransitionV1Schema.parse({
          phase,
          sourceInstanceId,
          issueFingerprint: row.rowId,
          issueRef,
          providerUpdatedAt: row.value.updatedAtMs,
          // App-derived (redacted) text travels only as alert evidence, which the handoff frames as data.
          evidence: {
            v: 1,
            items: [
              {
                source: { kind: 'alert', label: DISPLAY_NAME },
                author: { kind: 'unknown' },
                text: row.value.title,
              },
            ],
          },
        });
        // The committed revision identifies this transition; a replay rejoins the same AE occurrence.
        const occurrenceId = `${sourceInstanceId}:${row.rowId}:${row.revision}`;
        await admitCheckpointedPluginEventObservationV1(
          {
            eventRef: TELEMETRY_EXCEPTION_EVENT_REF_V1,
            sourceInstanceId,
            sourceContractVersion: 1,
            occurrenceId,
            occurredAt: row.value.updatedAtMs,
            observationReceivedAt: Date.now(),
            observedDelta: 1,
            payload: projectNativeJsonValueForTransport(transition),
          },
          context,
        );
        await publishTriageIssueTransitionV1(context, {
          providerDisplayName: DISPLAY_NAME,
          sourceInstanceId,
          transition,
          occurrenceId,
          entryRef,
          title: row.value.title,
          sourceLabel: record.configured.locator?.displayLabel,
        });
      }));
    };
  };
}
