import { Item, ItemGroup, usePluginTranslation } from '@happier-dev/plugin-ui';
import { CountedDisclosureItem } from '@happier-dev/plugin-ui/components';

import type { DatabaseTargets } from '../models.js';

/** Where discovery looked: a folded row in the section's sheet that opens in place (lab dbFind-notFound, notFoundOpen). */
export function TargetDiscoveryDisclosure({ discovery, dotenvUnavailable }: Pick<DatabaseTargets, 'dotenvUnavailable'> & Readonly<{
  /** Empty checkout catalogue. A populated catalogue only shows any binding refusals. */
  discovery?: Pick<DatabaseTargets, 'looked' | 'dotenvDiscovery'>;
}>) {
  const translate = usePluginTranslation();
  const hasRefusals = Boolean(dotenvUnavailable?.length);
  if (!discovery && !hasRefusals) return null;
  const search = discovery?.dotenvDiscovery;
  const missingFiles = search?.kind === 'checked' ? search.missingFiles : [];
  const checkedCount = (discovery?.looked.length ?? 0) + missingFiles.length;
  // Skipped checks and an older daemon's silence have nothing to count.
  const discoveryCount = !hasRefusals && checkedCount > 0 ? checkedCount : undefined;
  const refusedFiles = new Set(dotenvUnavailable?.map(({ details }) => details.file));
  const readOutcome = hasRefusals
    ? translate('plugins.database.find.read', 'Read')
    : translate('plugins.database.find.noAddress', 'No database address');
  const missingOutcome = translate('plugins.database.find.fileMissing', 'No file');
  const emptyReason = search?.kind === 'skipped'
    ? search.reason === 'no_declared_config'
      ? translate('plugins.database.find.noDeclaredConfig', '.env files weren’t checked: this project’s setup declares no variables')
      : translate('plugins.database.find.workspaceMissing', 'This checkout’s folder is missing')
    : translate('plugins.database.find.noDiscoveryDetails', 'Happier can’t tell which files were checked');
  return (
    <CountedDisclosureItem
      testID={discovery ? 'database-find-looked' : 'database-find-unavailable'}
      title={discovery
        ? translate('plugins.database.find.looked', 'Where Happier looked')
        : translate('plugins.database.find.bindingUnavailable', 'Unavailable database bindings')}
      count={discovery ? discoveryCount : dotenvUnavailable?.length}
      showDivider
    >
      <ItemGroup surface="none">
        {discovery?.looked.filter(file => !refusedFiles.has(file)).map(file => <Item key={file} title={file} detail={readOutcome} />)}
        {missingFiles.map(file => <Item key={file} title={file} detail={missingOutcome} />)}
        {dotenvUnavailable?.map(({ code, details }) => (
          <Item key={JSON.stringify(details)} title={[details.file, details.name].filter(Boolean).join(' · ')}
            subtitle={code} detail={details.code} />
        ))}
        {discovery && checkedCount === 0 && !hasRefusals ? <Item title={emptyReason} /> : null}
      </ItemGroup>
    </CountedDisclosureItem>
  );
}
