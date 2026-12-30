import * as React from 'react';

import type { NewSessionPromptStore } from '@/components/sessions/new/hooks/screenModel/newSessionPromptStore';
import { ComposerAuxiliaryFrame } from '@/components/sessions/shell/view/ComposerAuxiliaryFrame';
import { WarningActionBanner } from '@/components/sessions/shell/view/WarningActionBanner';
import type { useHomeCloudConsent } from '@/components/settings/connectedServices/account/useHomeCloudConsent';
import { t } from '@/text';

/** The question a refused Home cloud Start asks before the Home may use the chosen account. */
export function HomeCloudConsentNotice({ consent, account, vendor, refusalReason, promptStore, isHeldDraft, onAllowed, onUseComputer, onDismiss }: Readonly<{
    consent: ReturnType<typeof useHomeCloudConsent>;
    account: string;
    vendor: string;
    refusalReason: string;
    promptStore: NewSessionPromptStore;
    /** Whether the draft shown is still the one whose Start was refused. */
    isHeldDraft: () => boolean;
    onAllowed: () => void;
    onUseComputer: () => void;
    onDismiss: () => void;
}>) {
    const startsHeldDraft = React.useSyncExternalStore(promptStore.subscribe, isHeldDraft, isHeldDraft);
    const reading = !consent.snapshot && consent.mode.status !== 'unavailable';
    const asks = consent.canGrant || reading;
    const allowLabel = t(startsHeldDraft
        ? 'connectedServicesSettings.homeCloudConsentAllowAndStart' : 'connectedServicesSettings.homeCloudConsentAllow');
    const useComputerLabel = t('connectedServicesSettings.homeCloudConsentUseComputer');
    const notNowLabel = t('connectedServicesSettings.notNow');
    return (
        <ComposerAuxiliaryFrame>
            <WarningActionBanner
                testID="home-cloud-consent"
                floating
                tone={asks && !consent.encrypted ? 'neutral' : 'warning'}
                iconName={consent.encrypted ? 'lock-open' : 'cloud'}
                actionsPlacement="title"
                title={asks && consent.encrypted
                    ? t('connectedServicesSettings.homeCloudConsentEncryptedTitle', { vendor })
                    : t('connectedServicesSettings.homeCloudConsentTitle')}
                body={!asks ? refusalReason : consent.encrypted
                    ? consent.snapshot?.broker
                        ? t('connectedServicesSettings.homeCloudConsentBrokerDisclosure', { home: consent.home, vendor })
                        : t('connectedServicesSettings.homeCloudConsentEncryptedDisclosure', { home: consent.home, account, vendor })
                    : t('connectedServicesSettings.homeCloudConsentDisclosure', { home: consent.home })}
                actionTestID="home-cloud-consent-action"
                actionLabel={allowLabel}
                onActionPress={asks ? () => { void consent.change('grant').then(granted => { if (granted) onAllowed(); }); } : undefined}
                disabled={!consent.canGrant || consent.pending}
                actionBusy={consent.pending}
                secondaryActions={[
                    { key: 'use-computer', testID: 'home-cloud-consent-use-computer', label: useComputerLabel,
                        accessibilityLabel: useComputerLabel, onPress: onUseComputer },
                    { key: 'not-now', testID: 'home-cloud-consent-not-now', label: notNowLabel,
                        accessibilityLabel: notNowLabel, variant: 'quiet', onPress: onDismiss },
                ]}
            />
        </ComposerAuxiliaryFrame>
    );
}
