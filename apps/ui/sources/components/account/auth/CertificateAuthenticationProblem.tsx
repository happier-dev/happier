import * as React from 'react';

import type { CertificateAuthenticationFailure } from '@/auth/flows/executeHomeAuthentication';
import { StepActions, StepProblemHeading } from '@/components/onboarding/unauthShell/UnauthenticatedStep';
import { StepPrimaryButton, useStepBackOverride } from '@/components/onboarding/unauthShell/stepBack';
import { StepForm } from '@/components/onboarding/unauthShell/StepFormParts';
import { describeHomeCertificateFailure } from '@/components/homes/add/homeClientCertificatePresentation';
import { t } from '@/text';

export function CertificateAuthenticationProblem(props: Readonly<{
    outcome: CertificateAuthenticationFailure;
    onRetry: () => void;
    onRestore?: () => void;
    retryDisabled?: boolean;
    onBack?: () => void;
}>) {
    const { outcome } = props;
    useStepBackOverride(props.onBack);
    const restore = outcome.reason === 'restore_required' ? props.onRestore : undefined;
    const transportCopy = outcome.reason === 'transport_failed' ? describeHomeCertificateFailure(outcome.code) : null;
    const title = transportCopy?.title ?? (outcome.reason === 'certificate_required' ? t('welcome.certificateRequiredTitle')
        : outcome.reason === 'certificate_rejected' ? t('welcome.certificateRejectedTitle')
        : outcome.reason === 'method_off' ? t('welcome.certificateOffTitle')
        : outcome.reason === 'restore_required' ? t('settingsAccount.restoreRequiredTitle')
        : t('welcome.signInWithCertificate'));
    const subtitle = transportCopy?.body ?? (outcome.reason === 'certificate_required' ? t('welcome.certificateRequiredBody')
        : outcome.reason === 'certificate_rejected' ? t('welcome.certificateRejectedBody')
        : outcome.reason === 'method_off' ? t('welcome.certificateOffBody')
        : outcome.reason === 'restore_required' ? t('settingsAccount.restoreRequiredBody')
        : outcome.reason === 'consent_required' ? undefined
        : 'message' in outcome && outcome.message ? outcome.message : t('errors.operationFailed'));
    return <StepForm>
        <StepProblemHeading iconName="shield-check" title={title} subtitle={subtitle} testID="home-auth-certificate-outcome" />
        <StepActions onBack={props.onBack}>
            <StepPrimaryButton
                testID="home-auth-certificate-retry"
                title={restore ? t('common.restore') : outcome.reason === 'consent_required' ? t('common.continue') : t('common.retry')}
                onPress={restore ?? props.onRetry}
                disabled={props.retryDisabled}
            />
        </StepActions>
    </StepForm>;
}
