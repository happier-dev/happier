import * as React from 'react';

import { useSessionViewShellSession } from '@/components/sessions/shell/sessionViewStableSession';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { t } from '@/text';

import { isDeferredSetupItem } from './botSetupStepWords';
import { BotTemplateFinishSetup } from './BotTemplateFinishSetup';

export default function BotForLaterInHeadBody({ sessionId, serverId, onPress }: Readonly<{ sessionId: string; serverId: string; onPress: () => void }>) {
    const session = useSessionViewShellSession(sessionId, serverId);
    return session ? <BotTemplateFinishSetup session={session} serverId={serverId} renderSetup={({ open }) => {
        const count = open.filter(isDeferredSetupItem).length;
        return count > 0 ? <RoundButton testID="bot-for-later-in-head" size="small" display="ghost"
            title={t('botTemplates.setupCountForLater', { count })} onPress={onPress} /> : null;
    }} /> : null;
}
