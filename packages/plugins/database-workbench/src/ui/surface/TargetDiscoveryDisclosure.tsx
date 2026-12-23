import * as React from 'react';
import type { DatabaseTargetsListInputV1, DatabaseTargetsListResultV1 } from '@happier-dev/plugin-sdk/database';
import { Item, ItemGroup, LoadingState, usePluginTranslation } from '@happier-dev/plugin-ui';
import { CountedDisclosureItem } from '@happier-dev/plugin-ui/components';
import { usePluginHostApi } from '@happier-dev/plugin-ui/hostApi';

import type { DatabaseTargets } from '../models.js';
import { createResource } from '../resource.js';
import { useResource } from '../resourceHooks.js';
import { createHostTargetCatalogueClient } from './hostClient.js';

/** An empty checkout list: the files it read, and the checkout to ask for the rest. */
type EmptyDiscovery = Pick<DatabaseTargets, 'looked'> & Pick<DatabaseTargetsListInputV1, 'scope'>;

/** Where discovery looked: a folded row in the section's sheet that opens in place (lab dbFind-notFound, notFoundOpen). */
export function TargetDiscoveryDisclosure({ discovery, dotenvUnavailable }: Pick<DatabaseTargets, 'dotenvUnavailable'> & Readonly<{
  /** Empty checkout catalogue. A populated catalogue only shows any binding refusals. */
  discovery?: EmptyDiscovery;
}>) {
  const translate = usePluginTranslation();
  if (!discovery && !dotenvUnavailable?.length) return null;
  return (
    <CountedDisclosureItem
      testID={discovery ? 'database-find-looked' : 'database-find-unavailable'}
      title={discovery
        ? translate('plugins.database.find.looked', 'Where Happier looked')
        : translate('plugins.database.find.bindingUnavailable', 'Unavailable database bindings')}
      count={discovery ? undefined : dotenvUnavailable?.length}
      showDivider
    >
      <ItemGroup surface="none">
        {discovery ? <LookedFiles {...discovery} dotenvUnavailable={dotenvUnavailable} /> : null}
        {dotenvUnavailable?.map(({ code, details }) => (
          <Item key={JSON.stringify(details)} title={[details.file, details.name].filter(Boolean).join(' · ')}
            subtitle={code} detail={details.code} />
        ))}
      </ItemGroup>
    </CountedDisclosureItem>
  );
}

/**
 * The files discovery read or did not find, or why it checked none. Read when the row opens, apart from the list:
 * an earlier daemon refuses the request, and then the files the list itself named stand alone.
 */
function LookedFiles({ looked, scope, dotenvUnavailable }: EmptyDiscovery & Pick<DatabaseTargets, 'dotenvUnavailable'>) {
  const translate = usePluginTranslation();
  const host = usePluginHostApi();
  const scopeKey = JSON.stringify(scope);
  const resource = React.useMemo(() => createResource<DatabaseTargetsListResultV1>(signal =>
    createHostTargetCatalogueClient(host).targets({ scope, include: 'dotenvDiscovery' }, signal)),
  // The same checkout arrives as a new object with each launch, and is the same read.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [host, scopeKey]);
  const details = useResource(resource);
  if (details.status === 'loading') return <LoadingState layout="line" rows={1} />;
  const search = details.data?.dotenvDiscovery;
  const read = details.data?.dotenvFilesRead ?? looked;
  const missing = search?.kind === 'checked' ? search.missingFiles : [];
  const refused = new Set(dotenvUnavailable?.map(({ details: { file } }) => file));
  if (read.length + missing.length + refused.size === 0) return <Item title={search?.kind === 'skipped'
    ? search.reason === 'no_declared_config'
      ? translate('plugins.database.find.noDeclaredConfig', 'Happier checks .env files only for variables this project’s setup declares as config, and it declares none')
      : translate('plugins.database.find.workspaceMissing', 'This checkout’s folder is missing')
    : translate('plugins.database.find.noDiscoveryDetails', 'Happier can’t tell which files were checked')} />;
  return <>
    {read.filter(file => !refused.has(file)).map(file => <Item key={file} title={file} detail={refused.size > 0
      ? translate('plugins.database.find.read', 'Read')
      : translate('plugins.database.find.noAddress', 'No database address')} />)}
    {missing.map(file => <Item key={file} title={file} detail={translate('plugins.database.find.fileMissing', 'No file')} />)}
  </>;
}
