import * as React from 'react';
import { isCurrentManagedDataLinkV1, readPlatformResourceName, type DeploymentDataServiceReadItemV1, type DeploymentEnvironmentReadDetailV1 } from '@happier-dev/deployments';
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

type DeployedImages = NonNullable<DeploymentReceiptDetailV1['content']>['images'];

/**
 * The databases a person's own Compose file runs. The stored text names them; a file in a repository or folder is read
 * from what the serving deployment runs. Null while that isn't known.
 */
function useComposeDatabases(content: DeploymentEnvironmentReadDetailV1['content'], images: DeployedImages | undefined) {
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
    if (!definition || definition.kind !== 'stored' && !definition.compose) return [];
    const running: ReadonlyMap<string, string> | null = definition.kind === 'stored' ? read?.document === document ? read.images : null
      : images ? new Map(images.map(image => [image.service, image.registryReference ?? image.requestedReference ?? ''])) : null;
    if (!running) return null;
    const known = new Set(content.template?.data?.map(data => data.service));
    const selected = definition.kind === 'stored' ? definition.services : [];
    return [...running].flatMap(([service, image]) => {
      const engine = readImageDatabaseEngine(image);
      return engine && !known.has(service) && (!selected.length || selected.includes(service)) ? [{ service, engine }] : [];
    });
  }, [content, definition, document, images, read]);
}

/** One presentation of the template's data and linked data targets, without inventing connection or health facts. */
export function DeploymentDataCard(props: Readonly<{
  scope: Readonly<{ serverId: string; accountId: string }>;
  detail: DeploymentEnvironmentReadDetailV1;
  lifetime?: ServerAccountScopeLifetime | null;
  presented?: boolean;
  onAdd?: () => void;
  onBackups?: () => void;
  /** Where the template's database runs (its Machine), named after its service; null when not known. */
  place?: string | null;
  /** Undefined means the roster is unavailable. Existing pages remain addressable in that case. */
  deployedServices?: readonly string[];
  /** What the serving deployment runs. Undefined means nothing is deployed yet, or it can't be read. */
  images?: DeployedImages;
  /** Opens one database's page in place: the template's data service, or a linked data target's id. */
  onOpen?: (database: string) => void;
  /** Custodian-discovered native data services when Environment content is redacted (Q020). */
  discoveredDatabases?: DeploymentDataServiceReadItemV1['databaseTargets'];
  discoveredState?: Readonly<{ kind: 'loading' } | { kind: 'failed'; code: string; onRetry: () => void }>;
}>) {
  const databases = props.detail.content?.template?.data;
  const discovered = props.discoveredDatabases ?? [];
  const fromCompose = useComposeDatabases(props.detail.content, props.images);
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
  const discoveredLoading = props.discoveredState?.kind === 'loading';
  const discoveredFailed = props.discoveredState?.kind === 'failed' ? props.discoveredState : null;
  return (
    <ItemGroup testID={id} title={t('projects.deployments.dataTitle')}
      description={t('projects.deployments.overviewStatus.dataDescription')}
      // An empty card's one next action is its empty state's; a filled card adds from the header.
      action={props.onAdd && (hasData || shown.length > 0) ? <SectionActionButton testID={`${id}.add`} title={t('projects.deployments.dataAdd')}
        destination onPress={props.onAdd} /> : undefined}>
      {databases?.map(data => <Item key={data.service} title={databaseEngineTitle(data)}
        subtitle={[data.port === undefined ? data.service
          : t('projects.deployments.dataService', { service: data.service, port: data.port }),
          ...(props.deployedServices?.length && !props.deployedServices.includes(data.service) ? [t('projects.deployments.overviewStatus.dataNotRunning')]
            : props.place && props.deployedServices?.length ? [props.place] : [])].join(' · ')}
        {...(props.onOpen && props.deployedServices?.includes(data.service) !== false ? { testID: `${id}.database.${data.service}`, onPress: () => props.onOpen?.(data.service) } : { mode: 'info' as const })} />)}
      {/* Facts only: Happier's database page needs the connection a template saves. Its service row opens under What runs. */}
      {fromCompose?.map(data => <Item key={`compose:${data.service}`} title={databaseEngineTitle(data)} mode="info"
        subtitle={t('projects.deployments.overviewStatus.dataFromCompose', { service: data.service })} subtitleLines={0} />)}
      {discovered.map(descriptor => {
        if (descriptor.target.kind !== 'deployment_service') return null;
        const serviceId = descriptor.target.serviceId;
        const engine = descriptor.engine === 'postgresql' ? 'postgres'
          : descriptor.engine === 'mysql' || descriptor.engine === 'redis' || descriptor.engine === 'sqlite'
            ? descriptor.engine : 'other';
        return <Item key={serviceId} title={databaseEngineTitle({ engine })} subtitle={serviceId}
          {...(props.onOpen ? { testID: `${id}.database.${serviceId}`, onPress: () => props.onOpen?.(serviceId) } : { mode: 'info' as const })} />;
      })}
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
      {(targets.length > 0 && choices.kind === 'loading') || discoveredLoading ? <SurfaceStateCard testID={`${id}.loading`} size="line" kind="loading"
        title={t('common.loading')} /> : null}
      {choices.kind === 'failed' ? <SurfaceStateCard testID={`${id}.failed`} size="line" kind="error"
        title={t('projects.deployments.environmentErrorTitle')} diagnosticCode={choices.code}
        action={{ label: t('common.retry'), onPress: retry }} /> : null}
      {discoveredFailed ? <SurfaceStateCard testID={`${id}.failed`} size="line" kind="error"
        title={t('projects.deployments.environmentErrorTitle')} diagnosticCode={discoveredFailed.code}
        action={{ label: t('common.retry'), onPress: discoveredFailed.onRetry }} /> : null}
      {!hasData && !(composePending && props.detail.content?.definition.kind === 'stored') && shown.length === 0 && (targets.length === 0 || choices.kind === 'ready') && !discoveredLoading && !discoveredFailed ? <SurfaceStateCard testID={`${id}.empty`} size="line" kind="empty"
        title={t(composePending ? 'projects.deployments.overviewStatus.dataComposePending' : 'projects.deployments.dataEmptyShort')}
        {...(props.onAdd ? { action: { label: t('projects.deployments.dataAdd'), onPress: props.onAdd } } : {})} /> : null}
      {hasData && props.detail.content?.backup && props.onBackups ? <Item testID={`${id}.backups`}
        title={t('projects.deployments.dataBackups')} onPress={props.onBackups} /> : null}
    </ItemGroup>
  );
}
