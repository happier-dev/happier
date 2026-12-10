import * as React from 'react';
import { pqcWriterActivationEnabled } from '@happier-dev/protocol/crypto/pqcWriterActivation';
import {
    ACCOUNT_CLOUD_MACHINE_DEFAULT_ACCESS_PATH_V1,
    CloudMachineDefaultAccessV1Schema,
    MachineAccessClassV1Schema,
    type MachineAccessClassV1,
} from '@happier-dev/protocol/machines/machineAccessV1';

import { PolicyValueSelect } from '@/components/machines/policy/PolicyValueSelect';
import { SettingRow, SettingSection } from '@/components/settings/shell/SettingRow';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { Modal } from '@/modal';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { serverFetch } from '@/sync/http/client';
import { runWithServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { t } from '@/text';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';
import { MACHINES_DEFAULTS_SETTINGS } from '../machinesDefaultsSettings';

const ROW_ID = 'settings.machineDefaults.cloudAccess';
const accessClassLabels = {
    full: 'machineDetailPage.security.accessClassFull',
    restricted: 'machineDetailPage.security.accessClassRestricted',
} as const satisfies Record<MachineAccessClassV1, string>;

type View = Readonly<{
    account: ActiveServerAccountScopeLifetime;
    value: MachineAccessClassV1 | null;
    status: 'pending' | 'ready' | 'unavailable' | 'failed';
}>;

/** The Home's Account preference selects access for eligible new cloud Machine enrollments. */
export function CloudMachineDefaultAccessSection() {
    const preferenceEnabled = pqcWriterActivationEnabled;
    const presented = useLayoutPresentationActive();
    const account = useActiveServerAccountScopeLifetime();
    usePreferredLanguage();
    const fullDefaultLabel = t('settingsMachines.cloudAccessFullDefault');
    const fullDescription = t('settingsMachines.cloudAccessFullDescription');
    const restrictedLabel = t(accessClassLabels.restricted);
    const restrictedDescription = t('settingsMachines.cloudAccessRestrictedDescription');
    const [view, setView] = React.useState<View | null>(null);
    const request = React.useRef<AbortController | null>(null);
    const choices = React.useMemo(() => MachineAccessClassV1Schema.options.map(id => ({
        id,
        title: id === 'full' ? fullDefaultLabel : restrictedLabel,
        subtitle: id === 'full' ? fullDescription : restrictedDescription,
    })), [fullDefaultLabel, fullDescription, restrictedLabel, restrictedDescription]);

    const update = React.useCallback(async (selection?: Readonly<{ next: MachineAccessClassV1; previous: View }>) => {
        if (!presented || !account?.isCurrent() || request.current) return;
        const controller = new AbortController();
        request.current = controller;
        const { signal } = controller;
        const valueForAccount = (previous: View | null) => previous?.account === account ? previous.value : null;
        setView(previous => ({ account, value: valueForAccount(previous), status: 'pending' }));

        try {
            if (selection?.next === 'full') {
                const confirmed = await Modal.confirm(
                    t('settingsMachines.cloudAccessFullConfirmTitle'),
                    t('settingsMachines.cloudAccessFullConfirmBody'),
                    { cancelText: t('common.cancel'), confirmText: t('settingsMachines.cloudAccessFullConfirmAction'), signal },
                );
                if (signal.aborted || !account.isCurrent()) return;
                if (!confirmed) {
                    setView(selection.previous);
                    return;
                }
            }

            const value = await runWithServerRequestAuthorityForServerAccountScope({
                scope: account.scope, signal, activeRequest: serverFetch,
            }, async authority => {
                if (signal.aborted || !account.isCurrent()) return null;
                const response = await authority.request(ACCOUNT_CLOUD_MACHINE_DEFAULT_ACCESS_PATH_V1,
                    selection === undefined ? { method: 'GET', signal } : {
                        method: 'PUT',
                        signal,
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ cloudMachineDefaultAccess: selection.next }),
                    }, { retry: 'none' });
                if (selection === undefined && (response.status === 404 || response.status === 403)) return null;
                if (!response.ok) throw new Error('Cloud Machine default request failed');
                return CloudMachineDefaultAccessV1Schema.parse(await response.json()).cloudMachineDefaultAccess;
            });
            if (!signal.aborted && account.isCurrent()) {
                setView({ account, value, status: value === null ? 'unavailable' : 'ready' });
            }
        } catch {
            if (!signal.aborted && account.isCurrent()) {
                setView(previous => ({ account, value: valueForAccount(previous), status: 'failed' }));
            }
        } finally {
            if (request.current === controller) request.current = null;
        }
    }, [account, presented]);

    React.useEffect(() => {
        if (!preferenceEnabled || !presented || !account) return;
        const cancel = () => {
            request.current?.abort();
            request.current = null;
        };
        const retirement = account.onRetire(cancel);
        void update();
        return () => {
            retirement.dispose();
            cancel();
        };
    }, [account, preferenceEnabled, presented, update]);

    const select = useEventCallback((id: string) => {
        if (!view || view.account !== account) return;
        const choice = MachineAccessClassV1Schema.safeParse(id);
        if (choice.success && choice.data !== view.value) {
            void update({ next: choice.data, previous: view });
        }
    });
    const retry = useEventCallback(() => { void update(); });

    if (preferenceEnabled) {
        if (!account || view?.account !== account || view.status === 'unavailable') return null;
        if (view.status === 'pending' && view.value === null) return null;
    }
    const value = view?.value;
    const status = view?.status;
    const setting = MACHINES_DEFAULTS_SETTINGS.settings.cloudAccess;
    return (
        <SettingSection section={MACHINES_DEFAULTS_SETTINGS.sectionRefs.access}>
            <ItemGroup>
                {!preferenceEnabled ? (
                    <SettingRow
                        testID={ROW_ID}
                        setting={setting}
                        mode="info"
                        subtitleLines={0}
                        detail={fullDefaultLabel}
                    />
                ) : value ? (
                    <SettingRow
                        testID={ROW_ID}
                        setting={setting}
                        subtitleLines={0}
                        subtitle={status === 'failed' ? t('settingsMachines.cloudAccessSaveFailed') : undefined}
                        accessoryLayout="adaptive"
                        rightElement={<PolicyValueSelect
                            testID={`${ROW_ID}.select`}
                            label={t('settingsMachines.cloudAccessTitle')}
                            value={t(accessClassLabels[value])}
                            choices={choices}
                            selectedId={value}
                            disabled={status === 'pending'}
                            invalid={status === 'failed'}
                            onSelect={select}
                        />}
                    />
                ) : (
                    <SettingRow
                        testID={ROW_ID}
                        setting={setting}
                        subtitleLines={0}
                        subtitle={t('settingsMachines.cloudAccessLoadFailed')}
                        detail={t('common.retry')}
                        onPress={retry}
                    />
                )}
            </ItemGroup>
        </SettingSection>
    );
}
