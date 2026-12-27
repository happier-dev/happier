import * as React from 'react';

import type { AuthenticationProblem, CertificateAuthenticationFailure } from '@/auth/flows/executeHomeAuthentication';
import { StepActions, StepProblemHeading } from '@/components/onboarding/unauthShell/UnauthenticatedStep';
import { StepPrimaryButton, useStepBackOverride } from '@/components/onboarding/unauthShell/stepBack';
import { StepForm } from '@/components/onboarding/unauthShell/StepFormParts';
import { describeHomeCertificateFailure } from '@/components/homes/add/homeClientCertificatePresentation';
import { t } from '@/text';

import { describeAccountServiceFailure } from './accountServiceFailurePresentation';

function describeCertificateFailure(outcome: CertificateAuthenticationFailure): Readonly<{ title: string; body?: string }> {
    switch (outcome.reason) {
        case 'certificate_required':
            return { title: t('homesJourneys.certificate.requiredTitle'), body: t('welcome.certificateRequiredBody') };
        case 'certificate_rejected':
            return { title: t('homesJourneys.certificate.rejectedTitle'), body: t('homesJourneys.certificate.rejectedBody') };
        case 'method_off':
            return { title: t('welcome.certificateOffTitle'), body: t('welcome.certificateOffBody') };
        case 'restore_required':
            return { title: t('welcome.certificateUnlockTitle'), body: t('welcome.certificateUnlockBody') };
        case 'consent_required':
            return { title: t('welcome.signInWithCertificate') };
        case 'transport_failed':
            return describeHomeCertificateFailure(outcome.code) ?? notFinished();
        case 'request_failed':
            return outcome.message ? { title: t('welcome.signInWithCertificate'), body: outcome.message } : notFinished();
        case 'no_https_address':
            return { title: t('welcome.signInWithCertificate'), body: t('welcome.certificateDestinationMissingBody') };
        case 'destination_unavailable':
            return notFinished();
    }
}

function notFinished() {
    return describeAccountServiceFailure({ source: 'oauth_callback', code: 'not_finished' });
}

/** The problem step of a sign-in: what did not happen, and one way on. */
export function AuthenticationProblemStep(props: Readonly<{
    outcome: AuthenticationProblem;
    onRetry: () => void;
    onRestore?: () => void;
    retryDisabled?: boolean;
    onBack?: () => void;
}>) {
    const { outcome } = props;
    useStepBackOverride(props.onBack);
    const restore = outcome.kind === 'certificate_failed' && outcome.reason === 'restore_required' ? props.onRestore : undefined;
    const consent = outcome.kind === 'certificate_failed' && outcome.reason === 'consent_required';
    const { title, body } = outcome.kind === 'sign_in_failed' ? outcome : describeCertificateFailure(outcome);
    return <StepForm>
        <StepProblemHeading iconName={outcome.kind === 'sign_in_failed' ? 'sign-in' : restore || consent ? 'shield-check' : 'warning-circle'} title={title} subtitle={body} testID="home-auth-certificate-outcome" />
        <StepActions onBack={props.onBack}>
            <StepPrimaryButton
                testID="home-auth-certificate-retry"
                title={restore || consent ? t('common.continue') : t('common.retry')}
                onPress={restore ?? props.onRetry}
                disabled={props.retryDisabled}
            />
        </StepActions>
    </StepForm>;
}
