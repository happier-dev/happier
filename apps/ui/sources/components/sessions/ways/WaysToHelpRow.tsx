import * as React from 'react';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { t } from '@/text';

/** The way in, in a Session's setup and among a Bot's automations. */
export function WaysToHelpRow({ onChoose }: Readonly<{ onChoose: () => void }>) {
    return <Item testID="ways-to-help-row" icon={<Icon name="eye" />} title={t('waysToHelp.find')} subtitle={t('waysToHelp.findBody')} showChevron={false}
        rightElement={<RoundButton testID="ways-to-help-choose" size="small" display="secondary" title={t('waysToHelp.choose')} onPress={onChoose} />} />;
}
