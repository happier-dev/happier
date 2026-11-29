import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { HealthNoticeSpecimen } from '@/components/dev/inbox/HealthNoticeSpecimen';
import { InboxNoticeDetail } from '@/components/inbox/detail/InboxItemDetail';
import { Modal } from '@/modal';
import { t } from '@/text';

/** Dev-only Inbox notices. `?kind=sign-in` opens the account sign-in specimen. */
export default function HealthNoticeDevScreen() {
    const params = useLocalSearchParams<{ outcome?: string; recovered?: string; machine?: string; kind?: string; eligible?: string }>();
    if (params.kind === 'sign-in') {
        const deviceName = 'Work browser';
        return <InboxNoticeDetail title={t('settingsAccount.deviceSignIns.newSignIn')}
            body={`${deviceName} · ${t('settingsAccount.deviceSignIns.methods.password')}`}
            source={null} createdAt={Date.now() - 60_000} serverId="specimen"
            onDismiss={async () => {}}
            accountSignIn={{ changePassword: false, signOut: async () => {
                await Modal.confirm(t('settingsAccount.deviceSignIns.confirmTitle', { name: deviceName }),
                    t('settingsAccount.deviceSignIns.consequence'),
                    { confirmText: t('settingsAccount.deviceSignIns.signOut'), destructive: true });
            } }} />;
    }
    return <HealthNoticeSpecimen outcome={params.outcome ?? 'opened'} recovered={params.recovered === '1'}
        machineId={params.machine ?? 'machine-specimen'} kind={params.kind === 'sentry' ? 'sentry' : 'service'}
        eligible={params.eligible !== '0'} />;
}
