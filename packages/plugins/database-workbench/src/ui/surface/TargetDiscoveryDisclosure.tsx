import { useState } from 'react';
import { Item, ItemGroup, Popover, usePluginTranslation } from '@happier-dev/plugin-ui';

import type { DatabaseTargets } from '../models.js';

export function TargetDiscoveryDisclosure({ looked }: Readonly<{ looked: DatabaseTargets['looked'] }>) {
  const translate = usePluginTranslation();
  const [open, setOpen] = useState(false);
  if (looked.length === 0) return null;

  const label = translate('plugins.database.find.looked', 'Where Happier looked');
  const outcome = translate('plugins.database.find.noAddress', 'No database address');
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      triggerAppearance="text"
      triggerSize="small"
      triggerDisclosure
      trigger={label}
      triggerAccessibilityLabel={label}
    >
      <ItemGroup surface="none">
        {looked.map(file => <Item key={file} title={file} subtitle={outcome} />)}
      </ItemGroup>
    </Popover>
  );
}
