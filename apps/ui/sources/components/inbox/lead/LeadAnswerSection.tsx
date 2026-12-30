import * as React from 'react';

import type { LeadAnswers } from '@/activity/leadAnswers/leadAnswerTypes';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { t } from '@/text';
import { describeLeadAnswerFailure, describeLeadAnswerRule } from './leadAnswerPresentation';

/** The way to Let my lead answer above what was decided: an offer while it is off, the rule itself while it is on. */
export function LeadAnswerSection(props: Readonly<{ lead: LeadAnswers | null; reading?: boolean; onOpen?: () => void; onReadAgain: () => void }>) {
    const { lead } = props;
    const unavailable = lead?.status === 'unavailable';
    const rule = lead && describeLeadAnswerRule(lead);
    return (
        <ItemGroup>
            <Item
                testID="lead-answers.open"
                leftElement={<Icon name="robot" size={20} />}
                title={rule ?? t('inbox.work.lead.offer')}
                titleLines={2}
                subtitle={unavailable ? describeLeadAnswerFailure(lead.failure) : rule ? t('inbox.work.lead.restIsYours') : t('inbox.work.lead.offerDescription')}
                subtitleLines={0}
                loading={props.reading}
                showChevron={!unavailable}
                rightElement={unavailable && !props.reading ? <RoundButton testID="lead-answers.retry" size="small" display="secondary" title={t('common.retry')} onPress={props.onReadAgain} /> : undefined}
                onPress={unavailable ? undefined : props.onOpen}
            />
        </ItemGroup>
    );
}
