import { Item, ItemGroup, usePluginTranslation } from '@happier-dev/plugin-ui';
import { CountedDisclosureItem } from '@happier-dev/plugin-ui/components';

import type { DatabaseTargets } from '../models.js';

/** Where discovery looked: a folded row in the section's sheet that opens in place (lab dbFind-notFound, notFoundOpen). */
export function TargetDiscoveryDisclosure({ looked, dotenvUnavailable }: Pick<DatabaseTargets, 'looked' | 'dotenvUnavailable'>) {
  const translate = usePluginTranslation();
  if (dotenvUnavailable?.length) return (
    <CountedDisclosureItem
      testID="database-find-unavailable"
      title={translate('plugins.database.find.bindingUnavailable', 'Unavailable database bindings')}
      count={dotenvUnavailable.length}
      showDivider
    >
      <ItemGroup surface="none">
        {dotenvUnavailable.map(({ code, details }) => (
          <Item key={JSON.stringify(details)} title={[details.file, details.name].filter(Boolean).join(' · ')}
            subtitle={code} detail={details.code} />
        ))}
      </ItemGroup>
    </CountedDisclosureItem>
  );
  if (looked.length === 0) return null;
  const outcome = translate('plugins.database.find.noAddress', 'No database address');
  return (
    <CountedDisclosureItem
      testID="database-find-looked"
      title={translate('plugins.database.find.looked', 'Where Happier looked')}
      count={looked.length}
      showDivider
    >
      <ItemGroup surface="none">
        {looked.map(file => <Item key={file} title={file} detail={outcome} />)}
      </ItemGroup>
    </CountedDisclosureItem>
  );
}
