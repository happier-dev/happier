import { HealthCheckResultV1ProtocolSchema, createHealthCheckSourceInstanceIdV1,
    type HealthCheckResultV1, type HealthCheckSubjectV1, type JsonValue, type PluginContributionRef } from '@happier-dev/plugin-sdk';
import { HEALTH_CHECK_NOW_ACTION_REF } from './actionIds.js';

export type SavedHealthCheckRunInput = Readonly<{ subject: HealthCheckSubjectV1;
    check: Readonly<{ checkId: string }>; signal: AbortSignal }>;
type Execute = (action: PluginContributionRef, input: JsonValue, options: Readonly<{ signal: AbortSignal }>) => Promise<unknown>;

/** Both Check now controls ask the saved observer to record one immediate observation. */
export async function runSavedHealthCheck(input: SavedHealthCheckRunInput, execute: Execute): Promise<HealthCheckResultV1> {
    input.signal.throwIfAborted();
    return HealthCheckResultV1ProtocolSchema.parse(await execute(HEALTH_CHECK_NOW_ACTION_REF,
        { sourceInstanceId: createHealthCheckSourceInstanceIdV1(input.subject), checkId: input.check.checkId }, { signal: input.signal }));
}
