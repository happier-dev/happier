import { randomBytes } from 'node:crypto';
import type { ActionExecutorContext, ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import type { MachinePresetCaptureInputV1, MachinePresetWireInputV1 } from '@happier-dev/protocol/machines/managed/machinePresetActionsV1';
import { executeManagedMachinePresetCaptureV1, prepareManagedMachinePresetAuthoringV1, projectAccountManagedProvisioners,
  readMachinePresetCaptureSetupV1 } from '@happier-dev/cli-common/machines/managed';
import { readCurrentAccountPluginExecutionDeclarations } from '@/plugins/runtime/accountPluginActivationSource';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { sealOwnResourceDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { PairingContentRelinkRequiredError } from '@happier-dev/protocol/crypto/pairingProvisioning';
import { readOwnAccountXWingPublicKey, withResourceContentRoot } from '@/api/encryption/resourceDataKey';
import type { StoredCredentials } from '@/persistence';
import { readAccountEncryptionCurrentnessForRead } from '@/api/client/accountEncryptionCurrentnessObservation';
import { readRequesterAccountActionTransportContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { createManagedPresetHydrator } from './presetHydration';

/** Native and headless Save share the same captured Account custody as preset reads. */
export async function prepareCliManagedMachinePresetAuthoring(
  request: Parameters<NonNullable<ActionExecutorDeps['prepareHostReviewedChildren']>>[0],
  input: Readonly<{ credentials?: StoredCredentials; serverUrl: string }>,
) {
  if (request.actionId !== 'machines.presets.create' && request.actionId !== 'machines.presets.update') return null;
  if ('capture' in readRecord(request.input)) return null;
  const ports = createCliPresetAuthoringPorts(input, request.context.signal);
  return ports ? prepareManagedMachinePresetAuthoringV1(request, ports) : unavailableCustody();
}

const unavailableCustody = () => ({ ok: false as const, errorCode: 'credential_unavailable', error: 'credential_unavailable' });

function createCliPresetAuthoringPorts(input: Readonly<{ credentials?: StoredCredentials; serverUrl: string }>, signal?: AbortSignal):
  Parameters<typeof prepareManagedMachinePresetAuthoringV1>[1] | null {
  const { credentials, serverUrl } = input;
  const accountId = credentials && readAccountIdFromToken(credentials.token);
  if (!credentials || !accountId) return null;
  const hydrator = createManagedPresetHydrator({ credentials, serverUrl });
  return {
    custody: { accountId,
      readXWingPublicKey: () => readOwnAccountXWingPublicKey(credentials),
      sealOwnDataKey: async dataKey => {
        if (!credentials.encryption) return undefined;
        try {
          return withResourceContentRoot(credentials.encryption, contentRoot => encodeBase64(sealOwnResourceDataKeyEnvelopeV1({
            dataKey, contentRoot, purpose: 'machine-preset', randomBytes,
          }), 'base64'));
        } catch (error) {
          if (error instanceof PairingContentRelinkRequiredError) return undefined;
          throw error;
        }
      },
      readWriterMode: async () => (await readAccountEncryptionCurrentnessForRead({ token: credentials.token, credentials,
        serverBaseUrl: serverUrl, signal })).mode,
      open: params => hydrator.openRecipientProjection({ ...params, signal }),
      openE2eeDataKey: hydrator.openE2eeDataKey ? envelope => hydrator.openE2eeDataKey!(envelope, signal) : undefined,
      withE2eeAccountKey: operation => hydrator.withE2eeAccountKey(operation, signal),
      readRecipientCensus: async census => {
        try { return await hydrator.readRecipientCensus(census, signal); } catch {
          signal?.throwIfAborted();
          return null;
        }
      },
    },
    readSelectedProvisioners: async pluginId => {
      const selected = await readCurrentAccountPluginExecutionDeclarations({ credentials, serverUrl,
        family: 'machineProvisioners', pluginId, signal });
      return selected.kind === 'available' ? projectAccountManagedProvisioners(selected.declarations)
        : { ok: false, errorCode: selected.code, error: selected.code };
    }, randomBytes,
  };
}

export async function executeCliManagedMachinePresetCapture(input: MachinePresetCaptureInputV1, context: ActionExecutorContext,
  host: Readonly<{ credentials?: StoredCredentials; serverUrl: string;
    create(input: MachinePresetWireInputV1<'machines.presets.create'>): Promise<unknown> }>) {
  const authorization = context.externalActionExecutionAuthorization;
  const requester = readRequesterAccountActionTransportContext(authorization);
  const credentials = authorization ? requester?.credentials : host.credentials;
  if (!credentials || (requester && !await requester.isCurrent())) return unavailableCustody();
  const serverUrl = requester?.serverHttpBaseUrl ?? host.serverUrl;
  const ports = createCliPresetAuthoringPorts({ credentials, serverUrl }, context.signal);
  if (!ports) return unavailableCustody();
  return executeManagedMachinePresetCaptureV1(input, context, {
    ...ports, create: host.create,
    readCaptureMachineSetup: async machineId => runWithServerHttpBaseUrl(serverUrl, async () => {
      const { ApiClient } = await import('@/api/api');
      return readMachinePresetCaptureSetupV1(await (await ApiClient.create(credentials)).getMachine(machineId, { signal: context.signal }));
    }),
  });
}
