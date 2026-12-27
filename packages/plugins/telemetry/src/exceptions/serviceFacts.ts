import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { defineProtocolJsonValue } from '@happier-dev/plugin-sdk/protocol';
import type { PluginDynamicResourceInvocationOptionsV1, PluginDynamicResourceRuntime } from '@happier-dev/plugin-sdk/resources';
import { PluginServiceListFieldResourceInputV1Schema, type PluginServiceListFieldResourceResultV1 } from '@happier-dev/plugin-sdk/ui';

import { TELEMETRY_EXCEPTION_ISSUES_COLLECTION_V1, TELEMETRY_EXCEPTION_ENVIRONMENT_INDEX } from './issueRecord.js';
import { TELEMETRY_ENVIRONMENT_ISSUE_FACTS_READ, TELEMETRY_LAST_ISSUE_SEEN_FACT_ID, TELEMETRY_LATEST_ISSUE_ENTRY_FACT_ID, TELEMETRY_OPEN_ISSUES_FIELD } from './serviceFactIds.js';
import { environmentFactsResult, TELEMETRY_ACCOUNT_EXECUTION, TELEMETRY_EXCEPTION_SOURCE_ACTIONS } from './sourceActions.js';
import { telemetryAccountRegressionActions } from '../accountRegression.js';
import { telemetryCaptureRequestDataActions } from '../captureRequestData.js';

const actionFailureDetails = defineProtocolJsonValue();

function environmentIssueDemand(options: PluginDynamicResourceInvocationOptionsV1) {
    if (options.context.kind !== 'surface') throw new PluginError({ code: 'plugin_resource_demand_unavailable' });
    if (!options.accountStorage) throw new PluginError({ code: 'plugin_account_storage_unavailable' });
    const { environmentIds } = PluginServiceListFieldResourceInputV1Schema.parse(options.context.launchInput);
    const ids = [...new Set(environmentIds)];
    return {
        issues: options.accountStorage.collection(TELEMETRY_EXCEPTION_ISSUES_COLLECTION_V1),
        environmentIds: ids,
        query: { index: TELEMETRY_EXCEPTION_ENVIRONMENT_INDEX, order: 'asc', prefixes: ids.map(id => [id]) } as const,
    };
}

const issueResource: PluginDynamicResourceRuntime = {
    async read(options) {
        const { environmentIds } = environmentIssueDemand(options);
        if (!environmentIds.length) return JSON.stringify({ items: [] });
        const result = await options.readAction(TELEMETRY_ENVIRONMENT_ISSUE_FACTS_READ, { environmentIds }, { signal: options.signal });
        if (!result.ok) {
            const details = actionFailureDetails.safeParse(result.details);
            throw new PluginError({ code: result.errorCode, message: result.error,
                ...(result.failureCause === undefined ? {} : { failureCause: result.failureCause }),
                ...(result.effectAttempted === undefined ? {} : { effectAttempted: result.effectAttempted }),
                ...(details.success ? { details: details.data } : {}) });
        }
        return JSON.stringify({ items: environmentFactsResult.parse(result.result).map(({ environmentId, openCount, complete, latest }) => ({
            environmentId, value: null, facts: {
                // A zero requires a complete read. A partial read can still report known open issues.
                ...(openCount > 0 || complete ? { [TELEMETRY_OPEN_ISSUES_FIELD.id]: { value: openCount } } : {}),
                [TELEMETRY_LAST_ISSUE_SEEN_FACT_ID]: { value: latest?.seenAtMs ?? null },
                ...(latest ? { [TELEMETRY_LATEST_ISSUE_ENTRY_FACT_ID]: { value: latest.entryRoute } } : {}),
            },
        })) } satisfies PluginServiceListFieldResourceResultV1);
    },
    observe(invalidate, options) {
        // The reader’s own retained records can invalidate this Resource while the collector is offline.
        const { issues, environmentIds, query } = environmentIssueDemand(options);
        return environmentIds.length ? issues.watch(query, () => invalidate()) : { dispose() {} };
    },
};

export const TELEMETRY_SERVICE_ISSUE_RESOURCES = {
    [TELEMETRY_OPEN_ISSUES_FIELD.source.resource]: {
        source: 'dynamic', kind: 'config', contentType: 'application/json', scope: 'surface', hostAccess: ['account-storage'],
        execution: TELEMETRY_ACCOUNT_EXECUTION,
        runtime: issueResource,
    },
} as const;

export const TELEMETRY_ACCOUNT_DEFINITION = {
    id: 'happier.telemetry', version: '0.0.0', displayName: { key: 'plugin.telemetry.name', fallback: 'Telemetry' },
    hostAccess: { required: [{ id: 'account-storage', capability: 'storage.account', reason: 'Read the Project capture preference and keep native exception issues.', scope: { enabled: true } }], optional: [] },
    actions: { ...TELEMETRY_EXCEPTION_SOURCE_ACTIONS, ...telemetryAccountRegressionActions, ...telemetryCaptureRequestDataActions },
    resources: TELEMETRY_SERVICE_ISSUE_RESOURCES,
} as const;
