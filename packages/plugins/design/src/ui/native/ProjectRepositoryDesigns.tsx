import { useCallback, useEffect, useReducer, useState } from 'react';
import { Badge, EmptyState, ErrorState, Icon, Item, List, LoadingState, Row, Stack, Text, usePluginSurfaceActivity, useProjectRepositoryCatalogChanges } from '@happier-dev/plugin-ui';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';

import { DESIGN_ACTION_IDS } from '../../actions/designActionIds.js';
import { DESIGN_REPO_DIRECTORY, DESIGN_REPO_MANIFEST, DesignRepoListResultSchema, type DesignRepoListResult, type DesignRepoRef } from '../../actions/designRepoContracts.js';
import { designActionFailureWords, designCheckoutOfflineMessage, failureText, isDesignCheckoutOffline, isRestrictedDesignCheckout, readableDesignMessage } from '../designMessages.js';
import type { DesignStudioProject } from '../designStudioRoutes.js';
import { say } from '../designText.js';
import { ProjectDesignGroup } from './ProjectDesignGroup.js';

type RepoWork = DesignRepoListResult['works'][number];
const OFFLINE = Symbol();
type Catalog = Readonly<{ rows: readonly RepoWork[]; error?: string | null | typeof OFFLINE; restricted?: true }>;
const EMPTY: readonly RepoWork[] = [];
const repoWorkKey = (work: RepoWork) => work.ref.path;

function retainRows(previous: readonly RepoWork[], next: readonly RepoWork[]): readonly RepoWork[] {
  const byPath = new Map(previous.map((work) => [work.ref.path, work]));
  const rows = next.map((work) => {
    const prior = byPath.get(work.ref.path);
    if (!prior) return work;
    const same = 'title' in work ? 'title' in prior && prior.title === work.title
      : 'errorCode' in prior && prior.errorCode === work.errorCode;
    return same ? prior : work;
  });
  return rows.length === previous.length && rows.every((row, index) => row === previous[index]) ? previous : rows;
}

export function ProjectRepositoryDesigns({ hostApi, checkout, onOpen }: Readonly<{
  hostApi: PluginUiHostApi;
  checkout: NonNullable<DesignStudioProject['checkout']>;
  onOpen(ref: DesignRepoRef): void;
}>) {
  const { active } = usePluginSurfaceActivity();
  const { machineId, machineName, workspaceId } = checkout;
  const [catalog, setCatalog] = useState<Catalog>();
  const [attempt, refresh] = useReducer((current: number) => current + 1, 0);
  useProjectRepositoryCatalogChanges(DESIGN_REPO_DIRECTORY, DESIGN_REPO_MANIFEST, refresh);

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    void hostApi.executeAction(DESIGN_ACTION_IDS.listRepo, { workspaceId, machineId }, { signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted) return;
        const { works } = DesignRepoListResultSchema.parse(result);
        setCatalog((previous) => {
          const rows = retainRows(previous?.rows ?? EMPTY, works);
          return previous?.rows === rows && previous.error === undefined ? previous : { rows };
        });
      })
      .catch(async (error: unknown) => {
        if (controller.signal.aborted) return;
        const message = isDesignCheckoutOffline(error) ? OFFLINE : await failureText(error, '', async (cause, signal) => {
          // A request reference alone gives the host no recovery to present.
          if (cause.code === 'internal_error' && !readableDesignMessage(cause.data.message)
            && cause.data.remediation === undefined && cause.data.failureCause === undefined
            && Object.keys(cause.details ?? {}).every((key) => key === 'requestId')) {
            return undefined;
          }
          return designActionFailureWords(hostApi, cause, signal);
        }, controller.signal) || null;
        if (controller.signal.aborted) return;
        const restricted = isRestrictedDesignCheckout(error) ? true : undefined;
        setCatalog((previous) => previous?.error === message && previous.restricted === restricted ? previous
          : { rows: previous?.rows ?? EMPTY, error: message, ...(restricted ? { restricted } : {}) });
      });
    return () => controller.abort();
  }, [active, attempt, hostApi, machineId, workspaceId]);

  const lastPath = catalog?.rows.at(-1)?.ref.path;
  const restricted = catalog?.restricted === true;
  const renderWork = useCallback((work: RepoWork) => {
    const where = work.ref.path;
    const divided = where !== lastPath;
    const place = machineName ? <Text variant="meta" tone="secondary" value={machineName} /> : null;
    return 'errorCode' in work ? (
      <Item title={say('plugins.design.failure.design_repo_file_invalid', 'This design file in the repository can’t be read.')}
        subtitle={where} identifier="subtitle" showDivider={divided}>{place}</Item>
    ) : (
      <Item accessibilityLabel={work.title} icon={<Icon name="edit" />} showDivider={divided} showChevron={!restricted} onPress={restricted ? undefined : () => onOpen(work.ref)}>
        <Stack gap="none">
          <Row gap="small" align="center">
            <Text variant="label" value={work.title} />
            <Badge tone="neutral">{say('plugins.design.ui.inRepo', 'In repo')}</Badge>
          </Row>
          <Text variant="code" tone="secondary" value={where} />
          {place}
        </Stack>
      </Item>
    );
  }, [lastPath, machineName, onOpen, restricted]);

  return (
    <ProjectDesignGroup title={say('plugins.design.ui.inRepositoryGroup', 'In repository')} {...(catalog?.rows.length ? { count: catalog.rows.length } : {})}>
      {catalog?.rows.length ? (
        <List
          accessibilityLabel={say('plugins.design.ui.repositoryDesigns', 'Repository designs')}
          items={catalog.rows}
          keyForItem={repoWorkKey}
          renderItem={renderWork}
        />
      ) : null}
      {catalog?.error !== undefined ? (
        <ErrorState layout="line" title={say('plugins.design.ui.repositoryDesignsCouldNotBe', 'Repository designs could not be listed')}
          description={catalog.error === OFFLINE ? designCheckoutOfflineMessage(machineName) : catalog.error ?? undefined} onRetry={restricted ? undefined : refresh} />
      ) : catalog === undefined ? (
        <LoadingState layout="line" title={say('plugins.design.ui.loadingRepositoryDesigns', 'Loading repository designs')} />
      ) : catalog.rows.length === 0 ? (
        <EmptyState layout="line" title={say('plugins.design.ui.noDesignsInThisCheckout', 'No designs in this checkout')}
          description={say('plugins.design.ui.toKeepOneHereOpen', 'To keep one here, open it and choose Save a copy to a repository in the menu beside its name.')} />
      ) : null}
    </ProjectDesignGroup>
  );
}
