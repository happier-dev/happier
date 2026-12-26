import * as React from 'react';
import { isCurrentManagedDataLinkV1, readPlatformResourceName, type DeploymentDataServiceReadItemV1, type DeploymentEnvironmentReadDetailV1, type DeploymentReadControllerV1 } from '@happier-dev/deployments';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';
import { requestOpenExternalUrl } from '@/utils/url/requestOpenExternalUrl';

import type { DeploymentReceiptDetailV1 } from '@happier-dev/deployments/contracts/v1';
import { databaseEngineTitle, readImageDatabaseEngine } from './databasePresentation';
import { readDeploymentComposeServiceFacts } from './deploymentPreflightWarnings';
import { useDeploymentTargetLinkChoices } from './useDeploymentTargetLinkChoices';
import { projectDeploymentEnvironmentTabResult, useDeploymentCollection } from './useDeploymentReads';

type DeployedImages = NonNullable<DeploymentReceiptDetailV1['content']>['images'];

/**
 * Stored Compose text or the serving receipt can identify database services.
 * When the definition is redacted, an image match identifies a service but cannot establish an empty roster.
 */
function useComposeDatabases(
  content: DeploymentEnvironmentReadDetailV1['content'],
  images: DeployedImages | undefined,
  discovered: DeploymentDataServiceReadItemV1['databaseTargets'] | undefined,
) {
  const definition = content?.definition;
  const document = definition?.kind === 'stored' ? definition.document : null;
  const [read, setRead] = React.useState<Readonly<{ document: string; images: ReadonlyMap<string, string> }> | null>(null);
  React.useEffect(() => {
    if (document === null) return;
    let current = true;
    void readDeploymentComposeServiceFacts(document).then(facts => facts.serviceImages, () => new Map<string, string>())
      .then(serviceImages => { if (current) setRead({ document, images: serviceImages }); });
    return () => { current = false; };
  }, [document]);
  return React.useMemo(() => {
    if (definition && definition.kind !== 'stored' && !definition.compose) return [];
    const running: ReadonlyMap<string, string> | null = definition?.kind === 'stored' ? read?.document === document ? read.images : null
      : images ? new Map(images.map(image => [image.service, image.registryReference ?? image.requestedReference ?? ''])) : null;
    if (!running) return null;
    const known = new Set(content?.template?.data?.map(data => data.service));
    for (const { target } of discovered ?? []) {
      if (target.kind === 'deployment_service') known.add(target.serviceId);
    }
    const selected = definition?.kind === 'stored' ? definition.services : [];
    const rows = [...running].flatMap(([service, image]) => {
      const engine = readImageDatabaseEngine(image);
      return engine && !known.has(service) && (!selected.length || selected.includes(service)) ? [{ service, engine }] : [];
    });
    return content === null && rows.length === 0 ? null : rows;
  }, [content, definition, discovered, document, images, read]);
}

/** Cross-Environment references name an export, which identifies the underlying service. */
function useReferencedDatabases(detail: DeploymentEnvironmentReadDetailV1, controller: DeploymentReadControllerV1 | undefined, presented: boolean) {
  const { id } = detail.environment;
  const bindings = detail.content?.bindings;
  const exportsByEnvironment = React.useMemo(() => {
    const references = new Map<string, Set<string>>();
    for (const binding of bindings ?? []) {
      if (binding.purpose !== 'variable' || binding.source.kind !== 'reference' || binding.source.environmentId === id) continue;
      const { environmentId, export: key } = binding.source;
      const keys = references.get(environmentId);
      if (keys) keys.add(key);
      else references.set(environmentId, new Set([key]));
    }
    return references;
  }, [bindings, id]);
  const reader = exportsByEnvironment.size > 0 ? controller ?? null : null;
  const { snapshot, refresh } = useDeploymentCollection(reader, {
    mounted: true, visible: presented, focused: presented,
  }, { environmentIds: [...exportsByEnvironment.keys()], allPages: true });
  const environments = snapshot.value?.items;
  const rows = React.useMemo(() => (environments ?? []).flatMap(({ environment, title, databaseExports }) => {
    const keys = exportsByEnvironment.get(environment.id);
    if (!keys || !databaseExports) return [];
    const services = new Set<string>();
    return databaseExports.flatMap(database => {
      if (!keys.has(database.key) || services.has(database.service)) return [];
      services.add(database.service);
      return [{ ...database, environmentId: environment.id, environmentTitle: title }];
    });
  }), [environments, exportsByEnvironment]);
  return reader ? projectDeploymentEnvironmentTabResult(snapshot, rows, refresh, snapshot.value?.coverage) : null;
}

export function DeploymentDataCard(props: Readonly<{
  scope: Readonly<{ serverId: string; accountId: string }>;
  detail: DeploymentEnvironmentReadDetailV1;
  lifetime?: ServerAccountScopeLifetime | null;
  controller?: DeploymentReadControllerV1;
  presented?: boolean;
  onAdd?: () => void;
  onBackups?: () => void;
  /** Where the template's database runs (its Machine), named after its service; null when not known. */
  place?: string | null;
  /** Undefined means the roster is unavailable. Existing pages remain addressable in that case. */
  deployedServices?: readonly string[];
  /** What the serving deployment runs. Undefined means nothing is deployed yet, or it can't be read. */
  images?: DeployedImages;
  /** Opens the service or data target in this Environment, or the referenced database's Environment. */
  onOpen?: (database: string, environmentId?: string) => void;
  /** Custodian-discovered native data services when Environment content is redacted (Q020). */
  discoveredDatabases?: DeploymentDataServiceReadItemV1['databaseTargets'];
  discoveredState?: Readonly<{ kind: 'loading' } | { kind: 'failed'; code: string; onRetry: () => void }>;
}>) {
  const databases = props.detail.content?.template?.data;
  const referenced = useReferencedDatabases(props.detail, props.controller, props.presented !== false);
  const discovered = props.discoveredDatabases ?? [];
  const redacted = props.detail.content === null;
  const fromCompose = useComposeDatabases(props.detail.content, props.images, props.discoveredDatabases);
  const composePending = fromCompose === null;
  const hasData = (databases?.length ?? 0) > 0 || discovered.length > 0 || (fromCompose?.length ?? 0) > 0;
  const targets = React.useMemo(() => props.detail.targetLinks.filter(link => link.targetLink.role === 'data'), [props.detail.targetLinks]);
  const { choices, retry } = useDeploymentTargetLinkChoices({ lifetime: props.lifetime ?? null,
    environmentId: props.detail.environment.id, targets, presented: props.presented !== false });
  const openedById = new Map(choices.rows.map(row => [row.targetLink.id, row]));
  // An unlinked database is no longer this Environment's; one Happier created stays reachable, to be deleted.
  const shown = targets.filter(link => isCurrentManagedDataLinkV1(link.targetLink)
    || (openedById.get(link.targetLink.id)?.content ?? link.content)?.providerResourceOrigin !== undefined);
  const id = 'project-deployments.environment.data';
  const hasRows = hasData || shown.length > 0 || (referenced?.items.length ?? 0) > 0;
  const loading = (targets.length > 0 && choices.kind === 'loading') || props.discoveredState?.kind === 'loading'
    || referenced?.status === 'loading';
  const discoveredFailed = props.discoveredState?.kind === 'failed' ? props.discoveredState : null;
  return (
    <ItemGroup testID={id} title={t('projects.deployments.dataTitle')}
      description={redacted ? undefined : t('projects.deployments.overviewStatus.dataDescription')}
      // An empty card's one next action is its empty state's; a filled card adds from the header.
      action={props.onAdd && hasRows ? <SectionActionButton testID={`${id}.add`} title={t('projects.deployments.dataAdd')}
        destination onPress={props.onAdd} /> : undefined}>
      {databases?.map(data => <Item key={data.service} title={databaseEngineTitle(data)}
        subtitle={[data.port === undefined ? data.service
          : t('projects.deployments.dataService', { service: data.service, port: data.port }),
          ...(props.deployedServices?.length && !props.deployedServices.includes(data.service) ? [t('projects.deployments.overviewStatus.dataNotRunning')]
            : props.place && props.deployedServices?.length ? [props.place] : [])].join(' · ')}
        {...(props.onOpen && props.deployedServices?.includes(data.service) !== false ? { testID: `${id}.database.${data.service}`, onPress: () => props.onOpen?.(data.service) } : { mode: 'info' as const })} />)}
      {/* Facts only: Happier's database page needs the connection a template saves. Its service row opens under What runs. */}
      {fromCompose?.map(data => <Item key={`compose:${data.service}`} title={databaseEngineTitle(data)} mode="info"
        subtitle={redacted ? data.service : t('projects.deployments.overviewStatus.dataFromCompose', { service: data.service })} subtitleLines={0} />)}
      {discovered.map(descriptor => {
        if (descriptor.target.kind !== 'deployment_service') return null;
        const serviceId = descriptor.target.serviceId;
        const engine = descriptor.engine === 'postgresql' ? 'postgres'
          : descriptor.engine === 'mysql' || descriptor.engine === 'redis' || descriptor.engine === 'sqlite'
            ? descriptor.engine : 'other';
        return <Item key={serviceId} title={databaseEngineTitle({ engine })} subtitle={serviceId}
          {...(props.onOpen ? { testID: `${id}.database.${serviceId}`, onPress: () => props.onOpen?.(serviceId) } : { mode: 'info' as const })} />;
      })}
      {referenced?.items.map(data => <Item key={JSON.stringify([data.environmentId, data.service])}
        title={databaseEngineTitle(data)} subtitle={data.environmentTitle}
        {...(props.onOpen ? { testID: `${id}.database.${data.environmentId}.${data.service}`,
          onPress: () => props.onOpen?.(data.service, data.environmentId) } : { mode: 'info' as const })} />)}
      {shown.map(link => {
        const opened = openedById.get(link.targetLink.id);
        const data = opened?.content.data ?? link.content?.data;
        const providerConsole = data?.providerConsole;
        return <React.Fragment key={link.targetLink.id}>
          <Item title={data ? databaseEngineTitle(data) : link.targetLink.targetKind}
            // Two linked databases of one engine differ by the name their provider gave them.
            subtitle={readPlatformResourceName(opened?.content ?? link.content ?? undefined) ?? undefined}
            {...(props.onOpen ? { testID: `${id}.database.${link.targetLink.id}`, onPress: () => props.onOpen?.(link.targetLink.id) } : { mode: 'info' as const })} />
          {providerConsole ? <Item testID={`${id}.providerConsole.${link.targetLink.id}`} title={providerConsole.label}
            onPress={() => requestOpenExternalUrl(providerConsole.url, { serverId: props.scope.serverId, expectedAccountId: props.scope.accountId })} /> : null}
        </React.Fragment>;
      })}
      {loading ? <SurfaceStateCard testID={`${id}.loading`} size="line" kind="loading"
        title={t('common.loading')} /> : null}
      {choices.kind === 'failed' ? <SurfaceStateCard testID={`${id}.failed`} size="line" kind="error"
        title={t('projects.deployments.environmentErrorTitle')} diagnosticCode={choices.code}
        action={{ label: t('common.retry'), onPress: retry }} /> : null}
      {discoveredFailed ? <SurfaceStateCard testID={`${id}.failed`} size="line" kind="error"
        title={t('projects.deployments.environmentErrorTitle')} diagnosticCode={discoveredFailed.code}
        action={{ label: t('common.retry'), onPress: discoveredFailed.onRetry }} /> : null}
      {referenced?.status === 'unavailable' ? <SurfaceStateCard testID={`${id}.referenceFailed`} size="line" kind="error"
        title={t('projects.deployments.environmentErrorTitle')} diagnosticCode={referenced.reason}
        action={referenced.retryable ? { label: t('common.retry'), onPress: referenced.retry } : undefined} /> : null}
      {!hasRows && !(composePending && props.detail.content?.definition.kind === 'stored') && (targets.length === 0 || choices.kind === 'ready')
        && !loading && !discoveredFailed && referenced?.status !== 'unavailable' ? <SurfaceStateCard testID={`${id}.empty`} size="line" kind="empty"
        title={t(composePending
          ? (redacted ? 'common.unavailable' : 'projects.deployments.overviewStatus.dataComposePending')
          : 'projects.deployments.dataEmptyShort')}
        {...(props.onAdd ? { action: { label: t('projects.deployments.dataAdd'), onPress: props.onAdd } } : {})} /> : null}
      {hasData && props.detail.content?.backup && props.onBackups ? <Item testID={`${id}.backups`}
        title={t('projects.deployments.dataBackups')} onPress={props.onBackups} /> : null}
    </ItemGroup>
  );
}
