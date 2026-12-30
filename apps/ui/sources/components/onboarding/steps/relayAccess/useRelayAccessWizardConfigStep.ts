import * as React from 'react';
import type { RelayAccessConfig } from '@happier-dev/cli-common/relayAccess/catalog';
import type { RelayAccessControl } from '@/components/settings/server/relayAccess/useRelayAccessControl';
import { setActiveShareableServerUrl, setServerProfileShareableUrl } from '@/sync/domains/server/serverRuntime';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

export type RelayAccessWizardPrimaryState = Readonly<{
    label: string;
    disabled: boolean;
    onPress: (() => void) | (() => Promise<void>);
}>;

type CreateConfigResult = RelayAccessConfig | null | Promise<RelayAccessConfig | null>;

export type UseRelayAccessWizardConfigStepParams = Readonly<{
    upstreamUrl?: string | null;
    serverProfileId?: string | null;
    onWizardPrimaryChange?: (state: RelayAccessWizardPrimaryState | null) => void;
    onRequestAdvance?: () => void;
    isSaveNeeded: boolean;
    isPrimaryDisabled: boolean;
    createConfig: () => CreateConfigResult;
    control: Pick<RelayAccessControl, 'configure' | 'isBusy' | 'isUnavailable' | 'settledAction' | 'snapshot'>;
}>;

export function useRelayAccessWizardConfigStep(params: UseRelayAccessWizardConfigStepParams) {
    const {
        control,
        createConfig,
        isPrimaryDisabled,
        isSaveNeeded,
        onRequestAdvance,
        onWizardPrimaryChange,
        serverProfileId,
        upstreamUrl,
    } = params;
    const [requestedTaskId, setRequestedTaskId] = React.useState<string | null>(null);
    const requestedAction = control.settledAction?.taskId === requestedTaskId ? control.settledAction : null;
    const snapshot = requestedAction?.configuredSnapshot ?? control.snapshot;

    const handlePrimaryPress = React.useCallback(async () => {
        if (!isSaveNeeded) {
            onRequestAdvance?.();
            return;
        }

        const config = await createConfig();
        if (!config || control.isUnavailable) return;

        setRequestedTaskId(await control.configure({ config }));
    }, [control, createConfig, isSaveNeeded, onRequestAdvance]);

    React.useEffect(() => {
        if (!onWizardPrimaryChange) return;
        onWizardPrimaryChange({
            label: t('common.continue'),
            disabled: control.isBusy || control.isUnavailable || isPrimaryDisabled,
            onPress: handlePrimaryPress,
        });
        return () => onWizardPrimaryChange?.(null);
    }, [control.isBusy, control.isUnavailable, handlePrimaryPress, isPrimaryDisabled, onWizardPrimaryChange]);

    React.useEffect(() => {
        if (!snapshot) {
            return;
        }
        const shareUrl = snapshot.status?.shareUrl ?? null;
        if (serverProfileId) {
            fireAndForget(setServerProfileShareableUrl(serverProfileId, shareUrl, {
                validatedAgainstServerUrl: upstreamUrl ?? null,
            }), { tag: 'useRelayAccessWizardConfigStep.persistShareableUrl' });
            return;
        }
        fireAndForget(setActiveShareableServerUrl(shareUrl, {
            validatedAgainstServerUrl: upstreamUrl ?? null,
        }), { tag: 'useRelayAccessWizardConfigStep.persistActiveShareableUrl' });
    }, [snapshot, serverProfileId, upstreamUrl]);

    React.useEffect(() => {
        if (!requestedAction) return;
        setRequestedTaskId(null);
        if (requestedAction.configuredSnapshot) onRequestAdvance?.();
    }, [onRequestAdvance, requestedAction]);
}
