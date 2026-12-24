import { useMemo, useState } from 'react';
import { Button, ErrorState, Field, FlowSheet, LoadingState, ModalCardFooterActions, Row, Select, Stack, TextField, Toggle,
  useExecutePluginAction, usePluginHostApi, usePluginResource } from '@happier-dev/plugin-ui';
import { SavedSecretChoiceList, type SavedSecretChoiceSelection } from '@happier-dev/plugin-ui/components';
import { SharedSavedSecretReferenceSelectionV1Schema } from '@happier-dev/plugin-sdk';
import { TELEMETRY_ANALYTICS_SCHEMAS_V1 } from '@happier-dev/plugin-sdk/database';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { formatSharedSavedSecretRefV1, GROWTH_INDEXNOW_KEY_PATTERN, parseSavedSecretRefV1 } from '@happier-dev/plugin-sdk/protocol';
import { gscServiceRef, SEO_ACTION_IDS, SEO_PLUGIN_ID } from '../seoActionIds.js';
import type { Site } from '../sites.js';
import { errorCode, errorMessage, useSeoRead } from './useSeoRead.js';

const environmentDecoder = new TextDecoder();
type EnvironmentRead = Readonly<{ items: ReadonlyArray<Readonly<{
  environment: { id: string };
  title: string;
  projectSourceName?: string | null;
}>> }>;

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
  const [conversionGoal, setConversionGoal] = useState(site?.conversionGoalEvent ?? '');
  const [environmentId, setEnvironmentId] = useState(site?.environmentId ?? null);
  const [crawlAfterDeploy, setCrawlAfterDeploy] = useState(site?.crawlAfterDeploy ?? false);
  const [failure, setFailure] = useState<{ code: string; message: string } | null>(null);
  const [machines, retryMachines] = useSeoRead(site ? null : async signal => {
    const { options } = await host.executeAction('action.options.resolve', { optionsSourceId: 'host-input:machine' }, { signal });
    return options.map(({ value, label }) => {
      if (typeof value !== 'object' || value === null || !('serverId' in value) || typeof value.serverId !== 'string'
        || !('machineId' in value) || typeof value.machineId !== 'string') {
        throw new PluginError({ code: 'invalid_action_output', message: 'The Home returned an invalid Machine choice.' });
      }
      return { serverId: value.serverId, machineId: value.machineId, label };
    });
  }, [host]);
  const choices = machines.kind === 'ready' ? machines.value : [];
  const machine = site ?? choices.find(item => item.machineId === machineId);
  const home = machine?.serverId;
  const { resource: environments, refresh: retryEnvironments } = usePluginResource({
    hostRead: 'deployments.environments.list', input: { serverId: home ?? '' },
  }, { enabled: Boolean(home) });
  const environmentBytes = environments.value?.bytes;
  const environmentOptions = useMemo(() => {
    if (!environmentBytes) return [];
    const { items } = JSON.parse(environmentDecoder.decode(environmentBytes)) as EnvironmentRead;
    return items.map(({ environment, title, projectSourceName }) => ({
      id: environment.id,
      label: [projectSourceName, title].filter(Boolean).join(' · ') || environment.id,
    }));
  }, [environmentBytes]);
  const key = indexNowKey.trim();
  const keyValid = !key || GROWTH_INDEXNOW_KEY_PATTERN.test(key);
  const keyLocation = key && keyValid ? indexNowKeyLocation(url, key) : null;

  const goal = conversionGoal.trim();
  const goalValid = !environmentId || !goal || TELEMETRY_ANALYTICS_SCHEMAS_V1.referralChannels.conversionGoalEvent.safeParse(goal).success;

  async function submit() {
    if (!machine || !canSave) return;
    const old = site && (({ createdAt, updatedAt, workflowTriggers, keywordAttachments, latestLearningArtifactId, ...settings }) => settings)(site);
    const result = await save.execute({
      ...old, displayName: name.trim(), baseUrl: url.trim(), serverId: machine.serverId, homeMachineId: machineId,
      gscProperty: gscProperty.trim() || null, gscConnectedAccountId: gscAccount,
      ...(cloudGscSecret ? { cloudGscSecret } : {}),
      syncGscDaily,
      indexNowKey: key || null,
      environmentId, crawlAfterDeploy: wantsDeployCrawl,
      conversionGoalEvent: environmentId ? goal || null : null,
      workspaceTarget: directory.trim()
        ? { machineId, directory: directory.trim(), ...(site?.workspaceTarget?.directory === directory.trim()
            && site.workspaceTarget.workspaceRefId ? { workspaceRefId: site.workspaceTarget.workspaceRefId } : {}) }
        : null,
    });
    if (result.status === 'success') onSave((result.result as { site: Site }).site);
  }

  async function openMachineSetup() {
    setFailure(null);
    try {
      await host.executeAction('workspace.tabs.open', { href: '/settings/machines/add' });
    } catch (error) {
      setFailure({ code: errorCode(error), message: errorMessage(error) });
    }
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
  const refusal = failure ?? (execution.status === 'error' || execution.status === 'outcomeUnknown'
    ? { code: execution.code, message: execution.code === 'seo_deploy_watcher_unavailable'
      ? 'This Machine cannot watch the selected Environment for deploys.' : execution.message } : null);
  const wantsDeployCrawl = Boolean(environmentId && crawlAfterDeploy);
  const missing = !name.trim() ? 'Name the site to add it.'
    : !url.trim() ? 'Enter the site\u2019s address to add it.'
    : !machine ? 'Choose the Machine that keeps its history.'
    : !keyValid ? 'Fix the IndexNow key to save.'
    : !goalValid ? 'Enter a valid conversion event name.'
    : !directory.trim() && wantsDeployCrawl ? 'Enter the project directory to crawl after each deploy.'
    : !directory.trim() && syncGscDaily ? 'Enter the project directory to sync Search Console daily.'
    : syncGscDaily && (!gscAccount || !gscProperty.trim()) ? 'Choose a Search Console account and enter its property to sync daily.'
    : null;
  const canSave = missing === null;
  return (
    <FlowSheet
      open
      onOpenChange={open => { if (!open && !pending) onCancel(); }}
      title={site ? 'Edit site' : 'Add a site'}
      subtitle={site ? site.baseUrl : 'Any site works. Its history stays on the Machine you choose.'}
      testID="seo-site-form"
      footer={
        <ModalCardFooterActions
          cancel={{ onPress: onCancel, disabled: pending }}
          note={refusal?.message ?? missing}
          noteTone={refusal ? 'danger' : 'secondary'}
          noteTestID="seo-site-form-note"
        >
          <Button title={site ? 'Save changes' : 'Add site'} variant="primary" onPress={submit}
            disabled={!canSave} busy={pending} testID="seo-site-form-save" />
        </ModalCardFooterActions>
      }
    >
      <Stack gap="medium">
        <TextField label="Site URL" value={url} onChange={setUrl} keyboardType="url" placeholder="https://example.com"
          autoCapitalize="none" autoCorrect={false} required />
        <TextField label="Site name" value={name} onChange={setName} placeholder="Example" required />
        {!site && (machines.kind === 'loading' ? <LoadingState title="Reading Machines" rows={1} />
          : machines.kind === 'failed' ? <ErrorState title={machines.message} details={machines.code} onRetry={retryMachines} />
          : choices.length === 0 ? <Field label="History Machine" description="Add a Machine, then refresh this list to select it.">
            <Row gap="small" align="center" wrap>
              <Button title="Add a machine" variant="secondary" size="small" onPress={openMachineSetup} />
              <Button title="Refresh machines" variant="plain" size="small" onPress={retryMachines} />
            </Row>
          </Field>
          : <Select label="History Machine" presentation="field" options={choices.map(item => ({ value: item.machineId, label: item.label }))}
              value={machineId} onChange={value => setMachineId(String(value))} />)}
        {home && (environments.error ? <ErrorState title="Environments could not be read" details={environments.error.code} onRetry={() => void retryEnvironments()} />
          : !environments.value ? <LoadingState title="Reading deployment Environments" rows={1} />
          : environmentId || environmentOptions.length ? <Select label="Deployment Environment" presentation="field"
            options={[{ value: '', label: 'None' },
              ...(environmentId && !environmentOptions.some(item => item.id === environmentId)
                ? [{ value: environmentId, label: 'Current Environment' }] : []),
              ...environmentOptions.map(item => ({ value: item.id, label: item.label })),
            ]}
            value={environmentId ?? ''} onChange={value => {
              const next = String(value) || null;
              if (next === environmentId) return;
              setEnvironmentId(next);
              setConversionGoal(next === site?.environmentId ? site?.conversionGoalEvent ?? '' : '');
            }} /> : null)}
        {environmentId ? <Field label="Conversion goal event"
          description="Enter the exact custom event name sent to Happier Analytics."
          issue={goalValid ? undefined : 'Enter a valid conversion event name.'}>
          <TextField label="Conversion goal event" value={conversionGoal} onChange={setConversionGoal}
            autoCapitalize="none" autoCorrect={false} />
        </Field> : null}
        {environmentId ? <Field label="Crawl after each deploy">
          <Toggle label="Crawl after each deploy" value={crawlAfterDeploy} onChange={setCrawlAfterDeploy} />
        </Field> : null}
        <TextField label="Project directory" value={directory} onChange={setDirectory} placeholder="~/code/example"
          autoCapitalize="none" autoCorrect={false} />
        <Field label="Search Console property"
          description={gscAccount ? 'Reads clicks and queries for the property below.' : 'Optional. Adds clicks and queries to the crawl.'}>
          <Stack gap="small">
            <TextField label="Search Console property" value={gscProperty} onChange={setGscProperty}
              placeholder="sc-domain:example.com" autoCapitalize="none" autoCorrect={false} />
            <Row gap="small" align="center">
              <Button title={gscAccount ? 'Change account' : 'Choose account'} variant="secondary" size="small" onPress={chooseSearchAccount} />
            </Row>
          </Stack>
        </Field>
        <Field label="Sync Search Console daily"
          description={syncGscDaily ? 'For Cloud daily sync, choose a Saved Secret you permit this Home to read and use while your devices are offline. Revoke that permission in Saved Secrets to stop Cloud use.' : undefined}>
          <Toggle label="Sync Search Console daily" value={syncGscDaily} onChange={setSyncGscDaily} testID="seo-gsc-daily" />
        </Field>
        {syncGscDaily ? <SavedSecretChoiceList testIDPrefix="seo-gsc-cloud-secret"
            selectedRef={cloudGscSecret ? formatSharedSavedSecretRefV1(cloudGscSecret.resourceId) : null}
            onSelect={chooseCloudSecret} /> : null}
        <Field label="IndexNow key" issue={keyValid ? undefined : 'Use 8 to 128 letters, digits or dashes.'}
          description={keyLocation
            ? `Serve the key at ${keyLocation} so IndexNow can confirm the site is yours.${wantsDeployCrawl ? ' Changed pages are submitted after each deploy.' : ''}`
            : 'Tells Bing and others which pages changed after each deploy. Leave it empty to keep IndexNow off.'}>
          <TextField label="IndexNow key" value={indexNowKey} onChange={setIndexNowKey}
            autoCapitalize="none" autoCorrect={false} />
        </Field>
      </Stack>
    </FlowSheet>
  );
}
