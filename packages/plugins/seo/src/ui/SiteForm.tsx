import { useMemo, useState } from 'react';
import { Button, ErrorState, Field, FlowSheet, LoadingState, ModalCardFooterActions, Row, Select, Stack, TextField, Toggle,
  useExecutePluginAction, usePluginHostApi, usePluginResource, usePluginTranslation } from '@happier-dev/plugin-ui';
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

/** A saved site as `sites/save` takes it back: everything the owner keeps itself is left out. */
export function siteSettings({ createdAt, updatedAt, workflowTriggers, keywordAttachments, latestLearningArtifactId, ...settings }: Site) {
  return settings;
}

/** Google also has address properties; its domain property covers the whole site, so the person starts from that one. */
function searchConsoleDomainProperty(siteUrl: string): string {
  return `sc-domain:${new URL(siteUrl).hostname.replace(/^www\./u, '')}`;
}

export function SeoSiteForm({ site, connectGscAccount, onSave, onCancel }: Readonly<{
  site?: Site;
  /** The Google account the person just connected; the form then asks which property to read with it. */
  connectGscAccount?: string;
  onSave: (site: Site) => void;
  onCancel: () => void;
}>) {
  const text = usePluginTranslation();
  const host = usePluginHostApi();
  const save = useExecutePluginAction({ pluginId: SEO_PLUGIN_ID, localId: SEO_ACTION_IDS.siteSave });
  const [name, setName] = useState(site?.displayName ?? '');
  const [url, setUrl] = useState(site?.baseUrl ?? '');
  const [machineId, setMachineId] = useState(site?.homeMachineId ?? '');
  const [gscProperty, setGscProperty] = useState(site?.gscProperty ?? (site && connectGscAccount ? searchConsoleDomainProperty(site.baseUrl) : ''));
  const [gscAccount, setGscAccount] = useState(connectGscAccount ?? site?.gscConnectedAccountId ?? null);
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
    const old = site && siteSettings(site);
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
      setFailure({ code: errorCode(error), message: errorMessage(error, text) });
    }
  }

  async function chooseSearchAccount() {
    setFailure(null);
    try {
      const selected = await host.openConnectedAccounts({ service: gscServiceRef, ...(gscAccount ? { accountId: gscAccount } : {}) });
      if (selected?.kind === 'connected' || selected?.kind === 'selected') setGscAccount(selected.account.accountId);
    } catch (error) {
      setFailure({ code: errorCode(error), message: errorMessage(error, text) });
    }
  }

  function chooseCloudSecret(selection: SavedSecretChoiceSelection) {
    if (!SharedSavedSecretReferenceSelectionV1Schema.safeParse(selection).success) {
      setFailure({ code: 'cloud_credential_missing', message: text('plugins.seo.ui.chooseASharedSavedSecret', 'Choose a shared Saved Secret for Cloud sync.') });
      return;
    }
    const ref = parseSavedSecretRefV1(selection.ref);
    if (ref.kind !== 'shared_resource') {
      setFailure({ code: 'cloud_credential_missing', message: text('plugins.seo.ui.chooseASharedSavedSecret', 'Choose a shared Saved Secret for Cloud sync.') });
      return;
    }
    setFailure(null);
    setCloudGscSecret({ resourceId: ref.resourceId, revision: selection.resourceRevision });
  }

  const execution = save.execution;
  const pending = execution.status === 'pending';
  const refusal = failure ?? (execution.status === 'error' || execution.status === 'outcomeUnknown'
    ? { code: execution.code, message: execution.code === 'seo_deploy_watcher_unavailable'
      ? text('plugins.seo.ui.thisMachineCannotWatchThe', 'This Machine cannot watch the selected Environment for deploys.') : execution.message } : null);
  const wantsDeployCrawl = Boolean(environmentId && crawlAfterDeploy);
  const missing = !name.trim() ? text('plugins.seo.ui.nameTheSiteToAdd', 'Name the site to add it.')
    : !url.trim() ? text('plugins.seo.ui.enterTheSitesAddressTo', 'Enter the site’s address to add it.')
    : !machine ? text('plugins.seo.ui.chooseTheMachineThatKeeps', 'Choose the Machine that keeps its history.')
    : !keyValid ? text('plugins.seo.ui.fixTheIndexnowKeyTo', 'Fix the IndexNow key to save.')
    : !goalValid ? text('plugins.seo.ui.enterAValidConversionEvent', 'Enter a valid conversion event name.')
    : !directory.trim() && wantsDeployCrawl ? text('plugins.seo.ui.enterTheProjectDirectoryTo', 'Enter the project directory to crawl after each deploy.')
    : !directory.trim() && syncGscDaily ? text('plugins.seo.ui.enterTheProjectDirectoryToSync', 'Enter the project directory to sync Search Console daily.')
    : syncGscDaily && (!gscAccount || !gscProperty.trim()) ? text('plugins.seo.ui.chooseASearchConsoleAccount', 'Choose a Search Console account and enter its property to sync daily.')
    : null;
  const canSave = missing === null;
  return (
    <FlowSheet
      open
      onOpenChange={open => { if (!open && !pending) onCancel(); }}
      title={site ? text('plugins.seo.ui.editSite', 'Edit site') : text('plugins.seo.ui.addASite', 'Add a site')}
      subtitle={site ? site.baseUrl : text('plugins.seo.ui.anySiteWorksItsHistory', 'Any site works. Its history stays on the Machine you choose.')}
      testID="seo-site-form"
      footer={
        <ModalCardFooterActions
          cancel={{ onPress: onCancel, disabled: pending }}
          note={refusal?.message ?? missing}
          noteTone={refusal ? 'danger' : 'secondary'}
          noteTestID="seo-site-form-note"
        >
          <Button title={site ? text('plugins.seo.ui.saveChanges', 'Save changes') : text('plugins.seo.ui.addSite', 'Add site')} variant="primary" onPress={submit}
            disabled={!canSave} busy={pending} testID="seo-site-form-save" />
        </ModalCardFooterActions>
      }
    >
      <Stack gap="medium">
        <TextField label={text('plugins.seo.ui.siteUrl', 'Site URL')} value={url} onChange={setUrl} keyboardType="url" placeholder="https://example.com"
          autoCapitalize="none" autoCorrect={false} required />
        <TextField label={text('plugins.seo.ui.siteName', 'Site name')} value={name} onChange={setName} placeholder={text('plugins.seo.ui.example', 'Example')} required />
        {!site && (machines.kind === 'loading' ? <LoadingState title={text('plugins.seo.ui.readingMachines', 'Reading Machines')} rows={1} />
          : machines.kind === 'failed' ? <ErrorState title={machines.message} details={machines.code} onRetry={retryMachines} />
          : choices.length === 0 ? <Field label={text('plugins.seo.ui.historyMachine', 'History Machine')} description={text('plugins.seo.ui.addAMachineThenRefresh', 'Add a Machine, then refresh this list to select it.')}>
            <Row gap="small" align="center" wrap>
              <Button title={text('plugins.seo.ui.addAMachine', 'Add a machine')} variant="secondary" size="small" onPress={openMachineSetup} />
              <Button title={text('plugins.seo.ui.refreshMachines', 'Refresh machines')} variant="plain" size="small" onPress={retryMachines} />
            </Row>
          </Field>
          : <Select label={text('plugins.seo.ui.historyMachine', 'History Machine')} presentation="field" options={choices.map(item => ({ value: item.machineId, label: item.label }))}
              value={machineId} onChange={value => setMachineId(String(value))} />)}
        {home && (environments.error ? <ErrorState title={text('plugins.seo.ui.environmentsCouldNotBeRead', 'Environments could not be read')} details={environments.error.code} onRetry={() => void retryEnvironments()} />
          : !environments.value ? <LoadingState title={text('plugins.seo.ui.readingDeploymentEnvironments', 'Reading deployment Environments')} rows={1} />
          : environmentId || environmentOptions.length ? <Select label={text('plugins.seo.ui.deploymentEnvironment', 'Deployment Environment')} presentation="field"
            options={[{ value: '', label: text('plugins.seo.ui.none', 'None') },
              ...(environmentId && !environmentOptions.some(item => item.id === environmentId)
                ? [{ value: environmentId, label: text('plugins.seo.ui.currentEnvironment', 'Current Environment') }] : []),
              ...environmentOptions.map(item => ({ value: item.id, label: item.label })),
            ]}
            value={environmentId ?? ''} onChange={value => {
              const next = String(value) || null;
              if (next === environmentId) return;
              setEnvironmentId(next);
              setConversionGoal(next === site?.environmentId ? site?.conversionGoalEvent ?? '' : '');
            }} /> : null)}
        {environmentId ? <Field label={text('plugins.seo.ui.conversionGoalEvent', 'Conversion goal event')}
          description={text('plugins.seo.ui.enterTheExactCustomEvent', 'Enter the exact custom event name sent to Happier Analytics.')}
          issue={goalValid ? undefined : text('plugins.seo.ui.enterAValidConversionEvent', 'Enter a valid conversion event name.')}>
          <TextField label={text('plugins.seo.ui.conversionGoalEvent', 'Conversion goal event')} value={conversionGoal} onChange={setConversionGoal}
            autoCapitalize="none" autoCorrect={false} />
        </Field> : null}
        {environmentId ? <Field label={text('plugins.seo.ui.crawlAfterEachDeploy', 'Crawl after each deploy')}>
          <Toggle label={text('plugins.seo.ui.crawlAfterEachDeploy', 'Crawl after each deploy')} value={crawlAfterDeploy} onChange={setCrawlAfterDeploy} />
        </Field> : null}
        <TextField label={text('plugins.seo.ui.projectDirectory', 'Project directory')} value={directory} onChange={setDirectory} placeholder="~/code/example"
          autoCapitalize="none" autoCorrect={false} />
        <Field label={text('plugins.seo.ui.searchConsoleProperty', 'Search Console property')}
          description={gscAccount ? text('plugins.seo.ui.readsClicksAndQueriesFor', 'Reads clicks and queries for the property below.') : text('plugins.seo.ui.optionalAddsClicksAndQueries', 'Optional. Adds clicks and queries to the crawl.')}>
          <Stack gap="small">
            <TextField label={text('plugins.seo.ui.searchConsoleProperty', 'Search Console property')} value={gscProperty} onChange={setGscProperty}
              placeholder="sc-domain:example.com" autoCapitalize="none" autoCorrect={false} />
            <Row gap="small" align="center">
              <Button title={gscAccount ? text('plugins.seo.ui.changeAccount', 'Change account') : text('plugins.seo.ui.chooseAccount', 'Choose account')} variant="secondary" size="small" onPress={chooseSearchAccount} />
            </Row>
          </Stack>
        </Field>
        <Field label={text('plugins.seo.ui.syncSearchConsoleDaily', 'Sync Search Console daily')}
          description={syncGscDaily ? text('plugins.seo.ui.forCloudDailySyncChoose', 'For Cloud daily sync, choose a Saved Secret you permit this Home to read and use while your devices are offline. Revoke that permission in Saved Secrets to stop Cloud use.') : undefined}>
          <Toggle label={text('plugins.seo.ui.syncSearchConsoleDaily', 'Sync Search Console daily')} value={syncGscDaily} onChange={setSyncGscDaily} testID="seo-gsc-daily" />
        </Field>
        {syncGscDaily ? <SavedSecretChoiceList testIDPrefix="seo-gsc-cloud-secret"
            selectedRef={cloudGscSecret ? formatSharedSavedSecretRefV1(cloudGscSecret.resourceId) : null}
            onSelect={chooseCloudSecret} /> : null}
        <Field label={text('plugins.seo.ui.indexnowKey', 'IndexNow key')} issue={keyValid ? undefined : text('plugins.seo.ui.use8To128Letters', 'Use 8 to 128 letters, digits or dashes.')}
          description={keyLocation
            ? [text('plugins.seo.ui.serveTheKeyAtSo', 'Serve the key at {url} so IndexNow can confirm the site is yours.', { url: keyLocation }),
              wantsDeployCrawl ? text('plugins.seo.ui.changedPagesAreSubmittedAfter', 'Changed pages are submitted after each deploy.') : null].filter(Boolean).join(' ')
            : text('plugins.seo.ui.tellsBingAndOthersWhichPages', 'Tells Bing and others which pages changed after each deploy. Leave it empty to keep IndexNow off.')}>
          <TextField label={text('plugins.seo.ui.indexnowKey', 'IndexNow key')} value={indexNowKey} onChange={setIndexNowKey}
            autoCapitalize="none" autoCorrect={false} />
        </Field>
      </Stack>
    </FlowSheet>
  );
}
