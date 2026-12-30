import * as React from 'react';

import { formatAgentNameListFolded } from '@/components/capabilities/identity/agentNameList';
import { WorkMoment } from '@/components/sessions/stayInCharge/WorkMoment';
import { WorkWentOn, type WorkWentOnRow } from '@/components/sessions/stayInCharge/WorkWentOn';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { t } from '@/text';

/**
 * In the limit card's place once another account was chosen, until everyone was seen at work again. Only those that
 * did not go on are offered again.
 */
export const UsageLimitWentOn = React.memo(function UsageLimitWentOn({ rows, account, onTryAgain, onClose }: Readonly<{
    rows: readonly WorkWentOnRow[];
    account: string;
    onTryAgain: (keys: readonly string[]) => void;
    onClose: () => void;
}>) {
    const refused = rows.filter(row => row.changed === 'refused');
    const stuck = rows.filter(row => row.wentOn === 'not_seen' || row.wentOn === 'stopped');
    const again = refused.length > 0 ? refused : stuck;
    const names = formatAgentNameListFolded(again.map(row => row.title), 4);
    const allOn = rows.length > 0 && rows.every(row => row.wentOn === 'seen');
    const [title, body] = refused.length > 0
        ? [t('stayInCharge.refusedTitle', { names, count: again.length }), t('stayInCharge.refusedBody', { count: again.length })]
        : stuck.length > 0 ? [t('stayInCharge.stuckTitle', { names, count: again.length }),
            again.every(row => row.wentOn === 'not_seen') ? t('stayInCharge.stuckBody', { account }) : t('stayInCharge.stoppedBody')]
            : allOn ? [t('stayInCharge.allOnTitle'), t('stayInCharge.allOnBody')]
                : rows.some(row => row.changed === 'done') ? [t('stayInCharge.setTitle', { account }), t('stayInCharge.setBody')]
                    : [t('stayInCharge.changingTitle', { account }), t('stayInCharge.changingBody')];
    return <WorkMoment testID="session-usageLimit-went-on" title={title} body={body} attention={again.length > 0}
        icon={again.length > 0 ? 'warning-circle' : allOn ? 'check-circle' : 'user-circle'}
        footer={again.length > 0
            ? <RoundButton testID="session-usageLimit-went-on-again" size="normal" title={refused.length > 0 ? t('stayInCharge.tryAgainFor', { names }) : t('stayInCharge.openHelper', { name: stuck[0]!.title })}
                onPress={() => onTryAgain(refused.length > 0 ? refused.map(row => row.key) : [stuck[0]!.key])} />
            : <RoundButton testID="session-usageLimit-went-on-close" size="normal" display="secondary" title={allOn ? t('common.done') : t('common.close')} onPress={onClose} />}>
        <WorkWentOn testID="session-usageLimit-went-on-rows" rows={rows} changedLabel={t('stayInCharge.newAccount')} wentOnLabel={t('stayInCharge.atWorkAgain')} />
    </WorkMoment>;
});
