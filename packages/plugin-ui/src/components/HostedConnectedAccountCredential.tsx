import { useCallback, useEffect, useRef } from 'react';
import { SHARED_HOSTED_CREDENTIAL_LIST_ACTION_V1 } from '@happier-dev/plugin-sdk/actions';
import type { QualifiedConnectedAccountRef } from '@happier-dev/plugin-sdk/connected-accounts';
import type { HostedWorkerSecretPurposeV1 } from '@happier-dev/plugin-sdk/secrets';

import { isPluginActionConfirmationDeclined, useExecutePluginAction } from '../hostApi/executeAction.js';
import { ActionFailure } from './ActionFailure.js';
import { Button } from './Button.js';
import { Select } from './Form.js';
import { Stack } from './Layout.js';
import { useSurfaceContext } from './PluginUiProvider.js';
import { LoadingState } from './State.js';
import { Text } from './Text.js';

export type HostedConnectedAccountCredentialPin = Readonly<{ resourceId: string; revision: number }>;

type Props = Readonly<{
  account: QualifiedConnectedAccountRef;
  purpose: HostedWorkerSecretPurposeV1;
  value: HostedConnectedAccountCredentialPin | null;
  onChange: (pin: HostedConnectedAccountCredentialPin | null) => void;
  disabled?: boolean;
  label: string;
  allowLabel: string;
  encryptedLoginMessage: string;
  testID: string;
}>;

/** Selects an existing Home credential or asks the mounted host to grant one use of a connected login. */
export function HostedConnectedAccountCredential(props: Props) {
  const { account, purpose } = props;
  const { accountScope, accountEncryptionMode } = useSurfaceContext();
  return <CredentialForAccount
    key={JSON.stringify([accountScope?.serverId, accountScope?.accountId, accountEncryptionMode,
      account.service.pluginId, account.service.localId, account.accountId, purpose])}
    {...props} encrypted={accountEncryptionMode === 'e2ee'} />;
}

function CredentialForAccount({ account: { service, accountId }, purpose, value, onChange, label, allowLabel,
  encryptedLoginMessage, testID, encrypted, disabled = false }: Props & Readonly<{ encrypted: boolean }>) {
  const read = useExecutePluginAction(SHARED_HOSTED_CREDENTIAL_LIST_ACTION_V1);
  const grant = useExecutePluginAction('secrets.shared.create');
  const lifetime = useRef<AbortController | null>(null);
  const executeRead = read.execute;
  const { pluginId, localId } = service;
  const load = useCallback((signal?: AbortSignal) => {
    void executeRead({ purpose, ref: { service: { pluginId, localId }, accountId } }, { signal });
  }, [executeRead, purpose, pluginId, localId, accountId]);

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    load(controller.signal);
    return () => {
      controller.abort();
      lifetime.current = null;
    };
  }, [load]);

  const created = grant.execution.status === 'success' ? grant.execution.result : null;
  const resources = read.execution.status === 'success' ? read.execution.result.resources : undefined;
  const choices = resources && (created
    ? [...resources.filter(choice => choice.resourceId !== created.resourceId), { ...created, displayName: label }]
    : resources);
  const selected = choices?.find(choice => choice.resourceId === value?.resourceId)
    ?? (choices?.length === 1 ? choices[0] : undefined);
  const resourceId = selected?.resourceId;
  const revision = selected?.revision;

  useEffect(() => {
    if (!resources) return;
    if (resourceId !== value?.resourceId || revision !== value?.revision) {
      onChange(resourceId === undefined || revision === undefined ? null : { resourceId, revision });
    }
  }, [resources, resourceId, revision, value?.resourceId, value?.revision, onChange]);

  async function allow() {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted) return;
    // The host asks for confirmation and, when needed, accepts the Cloud terms before completing this Action.
    const name = label.slice(0, 100);
    await grant.execute({
      resourceId: globalThis.crypto.randomUUID(),
      displayName: name,
      kind: 'token',
      encryptionMode: 'plain',
      storedContent: { t: 'plain', v: {
        v: 3, name, kind: 'token',
        source: { kind: 'qualified-connected-account', ref: { service, accountId } },
        hostedWorkerConsents: [{ service: 'always_on', purpose }],
      } },
    }, { signal });
  }

  if (!choices) {
    return read.execution.status === 'idle' || read.execution.status === 'pending'
      ? <LoadingState layout="line" title={label} />
      : <ActionFailure execution={read.execution} onRetry={() => load(lifetime.current?.signal)} />;
  }
  if (choices.length) {
    return <Select presentation="field" label={label} testID={testID} disabled={disabled}
      options={choices.map(choice => ({ value: choice.resourceId, label: choice.displayName }))}
      value={resourceId ?? ''}
      onChange={id => {
        if (disabled) return;
        const choice = choices.find(item => item.resourceId === id);
        if (choice) onChange({ resourceId: choice.resourceId, revision: choice.revision });
      }} />;
  }
  if (encrypted) return <Text variant="meta" tone="secondary" value={encryptedLoginMessage} />;
  return <Stack gap="xsmall">
    <Button title={allowLabel} variant="secondary" size="small" testID={`${testID}.allow`}
      busy={grant.execution.status === 'pending'} disabled={disabled} onPress={allow} />
    {!isPluginActionConfirmationDeclined(grant.execution)
      && !(grant.execution.status === 'error' && grant.execution.code === 'terms_acceptance_declined')
      && <ActionFailure execution={grant.execution} />}
  </Stack>;
}
