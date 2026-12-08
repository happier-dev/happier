import { useState } from 'react';
import { Button, ErrorState, Heading, LoadingState, Row, Select, Stack, Text, TextField, Toggle,
  useExecutePluginAction, usePluginHostApi } from '@happier-dev/plugin-ui';
import { SavedSecretChoiceList, type SavedSecretChoiceSelection } from '@happier-dev/plugin-ui/components';
import { SharedSavedSecretReferenceSelectionV1Schema } from '@happier-dev/plugin-sdk';
import { formatSharedSavedSecretRefV1, parseSavedSecretRefV1 } from '@happier-dev/plugin-sdk/protocol';
import { gscServiceRef, SEO_ACTION_IDS, SEO_PLUGIN_ID } from '../seoActionIds.js';
import type { Site } from '../sites.js';
import { errorCode, errorMessage, useSeoRead } from './useSeoRead.js';

type MachineChoice = { machineId: string; serverId: string; label: string };

/** The shape `sites/save` accepts for an IndexNow key; the Action refuses anything else. */
const INDEXNOW_KEY = /^[a-zA-Z0-9-]{8,128}$/u;

/** Where the key file must be served so IndexNow can confirm the site, or null until the URL and key read. */
function indexNowKeyLocation(siteUrl: string, key: string): string | null {
  try {
    return `${new URL(siteUrl.trim()).origin}/${key}.txt`;
  } catch {
    return null;
  }
}

export function SeoSiteForm({ site, onSave, onCancel }: Readonly<{
  site?: Site;
  onSave: (site: Site) => void;
  onCancel: () => void;
}>) {
  const host = usePluginHostApi();
  const save = useExecutePluginAction({ pluginId: SEO_PLUGIN_ID, localId: SEO_ACTION_IDS.siteSave });
  const [name, setName] = useState(site?.displayName ?? '');
  const [url, setUrl] = useState(site?.baseUrl ?? '');
  const [machineId, setMachineId] = useState(site?.homeMachineId ?? '');
  const [gscProperty, setGscProperty] = useState(site?.gscProperty ?? '');
  const [gscAccount, setGscAccount] = useState(site?.gscConnectedAccountId ?? null);
  const [cloudGscSecret, setCloudGscSecret] = useState(site?.cloudGscSecret ?? null);
  const [syncGscDaily, setSyncGscDaily] = useState(site?.syncGscDaily ?? false);
  const [directory, setDirectory] = useState(site?.workspaceTarget?.directory ?? '');
  const [indexNowKey, setIndexNowKey] = useState(site?.indexNowKey ?? '');
  const [failure, setFailure] = useState<{ code: string; message: string } | null>(null);
  const [machines, retryMachines] = useSeoRead(site ? null : signal =>
    host.executeAction('machines.list', { refresh: true }, { signal }) as Promise<{ items: MachineChoice[] }>, [host]);
  const choices = machines.kind === 'ready' ? machines.value.items : [];
  const machine = site ?? choices.find(item => item.machineId === machineId);
  const key = indexNowKey.trim();
  const keyValid = !key || INDEXNOW_KEY.test(key);
  const keyLocation = key && keyValid ? indexNowKeyLocation(url, key) : null;
  const canSave = Boolean(machine && name.trim() && url.trim() && keyValid);

  async function submit() {
    if (!machine || !canSave) return;
    const old = site && (({ createdAt, updatedAt, workflowTriggers, ...settings }) => settings)(site);
    const result = await save.execute({
      ...old, displayName: name.trim(), baseUrl: url.trim(), serverId: machine.serverId, homeMachineId: machineId,
      gscProperty: gscProperty.trim() || null, gscConnectedAccountId: gscAccount,
      ...(cloudGscSecret ? { cloudGscSecret } : {}),
      syncGscDaily,
      indexNowKey: key || null,
      workspaceTarget: directory.trim()
        ? { machineId, directory: directory.trim(), ...(site?.workspaceTarget?.directory === directory.trim()
            && site.workspaceTarget.workspaceRefId ? { workspaceRefId: site.workspaceTarget.workspaceRefId } : {}) }
        : null,
    });
    if (result.status === 'success') onSave((result.result as { site: Site }).site);
  }

  async function chooseSearchAccount() {
    setFailure(null);
    try {
      const selected = await host.openConnectedAccounts({ service: gscServiceRef, ...(gscAccount ? { accountId: gscAccount } : {}) });
      if (selected?.kind === 'connected' || selected?.kind === 'selected') setGscAccount(selected.account.accountId);
    } catch (error) {
      setFailure({ code: errorCode(error), message: errorMessage(error) });
    }
  }

  function chooseCloudSecret(selection: SavedSecretChoiceSelection) {
    if (!SharedSavedSecretReferenceSelectionV1Schema.safeParse(selection).success) {
      setFailure({ code: 'cloud_credential_missing', message: 'Choose a shared Saved Secret for Cloud sync.' });
      return;
    }
    const ref = parseSavedSecretRefV1(selection.ref);
    if (ref.kind !== 'shared_resource') {
      setFailure({ code: 'cloud_credential_missing', message: 'Choose a shared Saved Secret for Cloud sync.' });
      return;
    }
    setFailure(null);
    setCloudGscSecret({ resourceId: ref.resourceId, revision: selection.resourceRevision });
  }

  const execution = save.execution;
  const pending = execution.status === 'pending';
  return (
    <Stack gap="medium">
      <Heading value={site ? 'Edit site' : 'Add a site'} />
      <TextField label="Site name" value={name} onChange={setName} required />
      <TextField label="Site URL" value={url} onChange={setUrl} keyboardType="url" required />
      {!site && (machines.kind === 'loading' ? <LoadingState title="Reading Machines" rows={2} />
        : machines.kind === 'failed' ? <ErrorState title={machines.message} details={machines.code} onRetry={retryMachines} />
        : <Select label="History Machine" options={choices.map(item => ({ value: item.machineId, label: item.label }))}
            value={machineId} onChange={value => setMachineId(String(value))} />)}
      <TextField label="Project directory" value={directory} onChange={setDirectory} />
      <TextField label="Search Console property" value={gscProperty} onChange={setGscProperty} />
      <Button title={gscAccount ? 'Change Search Console account' : 'Choose Search Console account'} variant="secondary" onPress={chooseSearchAccount} />
      <Toggle label="Sync Search Console daily" value={syncGscDaily} onChange={setSyncGscDaily} testID="seo-gsc-daily" />
      {syncGscDaily ? <Stack gap="xsmall">
          <Text value="For Cloud daily sync, choose a Saved Secret you permit this Home to read and use while your devices are offline. Revoke that permission in Saved Secrets to stop Cloud use." tone="secondary" />
          <SavedSecretChoiceList testIDPrefix="seo-gsc-cloud-secret"
            selectedRef={cloudGscSecret ? formatSharedSavedSecretRefV1(cloudGscSecret.resourceId) : null}
            onSelect={chooseCloudSecret} />
        </Stack> : null}
      <Stack gap="xsmall">
        <TextField label="IndexNow key" value={indexNowKey} onChange={setIndexNowKey}
          autoCapitalize="none" autoCorrect={false} />
        <Text variant="meta" tone={keyValid ? 'secondary' : 'danger'} value={!keyValid
          ? 'Use 8 to 128 letters, digits or dashes.'
          : keyLocation
            ? `Serve the key at ${keyLocation} so IndexNow can confirm the site is yours.`
            : 'Tells Bing and others which pages changed after each deploy. Leave it empty to keep IndexNow off.'} />
      </Stack>
      {failure ? <ErrorState title={failure.message} details={failure.code} /> : null}
      {execution.status === 'error' || execution.status === 'outcomeUnknown'
        ? <ErrorState title={execution.message} details={execution.code} /> : null}
      <Row gap="small">
        <Button title="Cancel" variant="plain" onPress={onCancel} disabled={pending} />
        <Button title="Save site" onPress={submit} disabled={!canSave} busy={pending} />
      </Row>
    </Stack>
  );
}
