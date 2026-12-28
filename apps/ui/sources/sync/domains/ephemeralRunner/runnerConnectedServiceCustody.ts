import { ConnectedServiceBindingsV2Schema, type ConnectedServiceBindingsV2 } from '@happier-dev/protocol/connect/connected-service-bindings';
import { classifyRunnerConnectedServiceSelectionV1 } from '@happier-dev/protocol/ephemeralRunner/runnerConnectedServices';

export class RunnerConnectedServiceIncompatibilityError extends Error {
    readonly code = 'runner_connected_service_not_portable' as const;

    constructor(readonly serviceKey: string, readonly source: string) {
        super(`Runner Connected Service '${serviceKey}' requires an unavailable scoped broker`);
        this.name = 'RunnerConnectedServiceIncompatibilityError';
    }
}

/** No Account reads: Lane 10 must supply scoped brokering before selections can travel. */
export async function assertRunnerConnectedServiceSelectionsPortableV1(input: Readonly<{
    bindings: ConnectedServiceBindingsV2;
    signal?: AbortSignal;
}>): Promise<void> {
    input.signal?.throwIfAborted();
    const bindings = ConnectedServiceBindingsV2Schema.parse(input.bindings);
    for (const [serviceKey, selection] of Object.entries(bindings.bindingsByServiceId)) {
        if (classifyRunnerConnectedServiceSelectionV1(selection) === 'not_portable') {
            throw new RunnerConnectedServiceIncompatibilityError(serviceKey, selection.source);
        }
    }
}
