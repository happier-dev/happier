import * as React from 'react';
import type { PluginUiResourceError } from '@happier-dev/plugin-ui/hostApi';
import { useMachineServiceResource } from '@/components/machines/resources/useMachineServiceResource';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import {
  TelemetryCaptureTransportContext,
  readTelemetryCaptureStatusSnapshot,
  telemetryCaptureFailure,
  type TelemetryCaptureReads,
} from './telemetryCaptureReads';

const CAPTURE_STATUS_PROJECTION = {
  decode: ({ bytes }: Readonly<{ bytes: Uint8Array }>) => readTelemetryCaptureStatusSnapshot(bytes),
};

export function captureResourceFailure(error: PluginUiResourceError | undefined) {
  return error ? telemetryCaptureFailure({ ...error, ok: false,
    errorCode: error.code ?? 'telemetry_unavailable', error: error.message }) : null;
}

/** One collector's status, for readers that don't open the Telemetry tab's panel. */
export function useTelemetryCaptureStatus(
  lifetime: ServerAccountScopeLifetime | null,
  reads: TelemetryCaptureReads | null,
  active: boolean,
  options?: Readonly<{ follow?: boolean; admissionKey?: string; refreshOnReveal?: boolean }>,
) {
  const { createResourceClient } = React.useContext(TelemetryCaptureTransportContext);
  const reference = React.useMemo(() => reads?.statusReference() ?? null, [reads]);
  const resource = useMachineServiceResource({
    accountLifetime: lifetime,
    reference,
    targetMachineId: reads?.targetMachineId,
    active,
    follow: options?.follow ?? false,
    retainSettledFinite: !options?.follow && !options?.refreshOnReveal,
    admissionKey: options?.admissionKey,
    projection: CAPTURE_STATUS_PROJECTION,
    createClient: createResourceClient,
  });
  return { resource, failure: captureResourceFailure(resource?.error) };
}
