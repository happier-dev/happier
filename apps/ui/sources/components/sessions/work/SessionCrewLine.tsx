import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';

import type { SessionCrewOffer } from './useSessionCrewOffer';

/** The line at the end of the Agents panel's Crew tree: what this session's list can become, and its one action. */
export function SessionCrewLine({ offer }: Readonly<{ offer: SessionCrewOffer }>) {
    const testID = `session-crew-${offer.kind}`;
    return <Item testID={testID} title={offer.title} subtitle={offer.subtitle} subtitleLines={0} density="compact" mode="info"
        icon={<Icon name={offer.kind === 'updated' ? 'check' : 'users'} />}
        rightElement={offer.kind === 'updated'
            ? <TextLinkButton testID={`${testID}-open`} label={offer.action} onPress={offer.run} />
            : <RoundButton testID={`${testID}-open`} size="small" display="secondary" title={offer.action}
                disabled={!offer.ready} onPress={offer.run} />} />;
}
