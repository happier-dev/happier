import { Item, ItemGroup, usePluginTranslation } from '@happier-dev/plugin-ui';
import { CountedDisclosureItem } from '@happier-dev/plugin-ui/components';

import type { DatabaseTargets } from '../models.js';

/** Where discovery looked: a folded row in the section's sheet that opens in place (lab dbFind-notFound, notFoundOpen). */
export function TargetDiscoveryDisclosure({ looked }: Readonly<{ looked: DatabaseTargets['looked'] }>) {
  const translate = usePluginTranslation();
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
