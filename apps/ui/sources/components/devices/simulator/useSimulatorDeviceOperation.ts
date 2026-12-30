import * as React from 'react';
import { SimulatorDeviceOperationResultV1Schema, type SimulatorDeviceOperationResultV1 } from '@happier-dev/protocol/devices/simulator/operationsV1';

import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { Modal } from '@/modal';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { alertActionFailure } from '@/utils/errors/alertActionFailure';
import type { SimulatorPreviewActions } from '@/sync/domains/devices/simulator/useSimulatorPreview';
import type { SimulatorDeviceOperationRequest } from '@/sync/domains/devices/simulator/types';
import { resolveReasonCopy } from '@/sync/domains/surfaces/copy';
import { t } from '@/text';

export function presentSimulatorActionFailure(error: unknown, alert = Modal.alert): void {
    const failure = readActionFailureEnvelope(error);
    const title = t('simulatorPreview.device.operationFailed');
    if (!failure) {
        alert(title, t('errors.unknownError'));
        return;
    }
    const fallback = resolveReasonCopy({ reasonCode: failure.errorCode, kind: 'simulatorPreview' }).body;
    const presentation = presentActionExecutionFailure(failure, fallback, { closedCodesOnly: true });
    const operation = SimulatorDeviceOperationResultV1Schema.safeParse(failure.details ?? error);
    const diagnosis = operation.success && !operation.data.ok ? operation.data : undefined;
    const context = Object.fromEntries(presentation.technicalDetails.filter(line => line.key !== 'code').map(line => [line.key, line.value]));
    if (diagnosis?.step) context.step = diagnosis.step;
    if (diagnosis?.exitCode !== undefined) context.exitCode = String(diagnosis.exitCode);
    alertActionFailure({ title, reason: diagnosis?.nativeErrorText ?? presentation.reason,
        code: failure.errorCode, requestId: failure.requestId, context }, alert);
}

/**
 * Runs one device operation for a control and tells the person how it ended: the control that
 * started it shows busy while the Action runs, and a typed failure says its cause once. Success
 * needs no extra message; the device (or the Session, for a screenshot) shows the result.
 */
export function useSimulatorDeviceOperation(actions: Partial<SimulatorPreviewActions>): Readonly<{
    pending: string | null;
    runControl: (control: () => void | Promise<void>) => Promise<void>;
    run: (
        key: string,
        simulatorId: string,
        request: SimulatorDeviceOperationRequest,
    ) => Promise<SimulatorDeviceOperationResultV1 | null>;
}> {
    const [pending, setPending] = React.useState<string | null>(null);
    const visibleFailure = React.useRef<Promise<void> | null>(null);
    const runControl = React.useCallback(async (control: () => void | Promise<void>) => {
        try {
            await control();
        } catch (error) {
            if (visibleFailure.current) return;
            presentSimulatorActionFailure(error, (...args) => {
                const dismissal = Modal.alertAsync(...args);
                visibleFailure.current = dismissal;
                void dismissal.then(() => {
                    if (visibleFailure.current === dismissal) visibleFailure.current = null;
                });
            });
        }
    }, []);
    const runDeviceOperation = actions.runDeviceOperation;
    const run = React.useCallback(async (key: string, simulatorId: string, request: SimulatorDeviceOperationRequest) => {
        if (!runDeviceOperation) return null;
        setPending(key);
        try {
            const result = await runDeviceOperation(simulatorId, request);
            if (result && !result.ok) {
                presentSimulatorActionFailure(result);
            }
            return result;
        } catch (error) {
            presentSimulatorActionFailure(error);
            return null;
        } finally {
            setPending((current) => (current === key ? null : current));
        }
    }, [runDeviceOperation]);
    return { pending, run, runControl };
}
