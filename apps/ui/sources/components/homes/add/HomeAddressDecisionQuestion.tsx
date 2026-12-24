import * as React from 'react';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SelectionTiles, type SelectionTile } from '@/components/ui/forms/SelectionTiles';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { useHomeClientCertificate } from '@/hooks/home/useHomeClientCertificate';
import { Modal } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import type { CustomModalInjectedProps } from '@/modal/types';
import { toServerUrlDisplay } from '@/sync/domains/server/url/serverUrlDisplay';
import type { CanonicalAddressChoice, HomeAddressCertificateDecision, HomeCertificateReuseChoice } from '@/sync/ops/home/connectHomeAtAddress';
import type { HomeCertificateAttempt } from '@/sync/runtime/homeClientCertificates/selection';
import type { HomeClientCertificateFailure } from '@/sync/runtime/homeClientCertificates/types';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { canChooseHomeAddressCertificate, HomeAddressCertificateLink, HomeAddressCertificatePanel } from './HomeAddressCertificate';
import { describeHomeCertificateFailure } from './homeClientCertificatePresentation';

type Choice = 'entered' | 'suggested' | 'reuse' | 'choose';
type FinishDecision<T> = (readValue: () => T | null) => void;
type ChoiceQuestionProps = CustomModalInjectedProps & Readonly<{
    options: SelectionTile<Choice>[];
    initial: Choice | null;
    finish: FinishDecision<Choice>;
}>;

function ChoiceQuestion({ options, initial, finish, setChrome }: ChoiceQuestionProps) {
    const [choice, setChoice] = React.useState(initial);
    React.useEffect(() => {
        setChrome?.({
            kind: 'card',
            footer: <ModalCardFooterActions cancel={{ testID: 'home-address-decision.cancel', onPress: () => finish(() => null) }}>
                <RoundButton testID="home-address-decision.continue" title={t('common.continue')}
                    onPress={() => finish(() => choice)} disabled={!choice} />
            </ModalCardFooterActions>,
        });
    }, [choice, finish, setChrome]);
    return <SectionContentRow showDivider={false}>
        <SelectionTiles options={options} value={choice} onChange={setChoice} maximumColumns={1} testIdPrefix="home-address-decision" />
    </SectionContentRow>;
}

function awaitDecision<T>(
    signal: AbortSignal | undefined,
    show: (finish: FinishDecision<T>, dismiss: () => void) => string,
): Promise<T | null> {
    if (signal?.aborted) return Promise.resolve(null);
    let resolveReply!: (value: T | null) => void;
    const reply = new Promise<T | null>(resolve => { resolveReply = resolve; });
    let settled = false;
    const settle = (readValue: () => T | null) => {
        if (settled) return false;
        settled = true;
        resolveReply(readValue());
        return true;
    };
    const dismiss = () => settle(() => null);
    const abort = () => {
        if (dismiss()) Modal.hide(id);
    };
    const id = show(readValue => {
        if (settle(readValue)) Modal.hide(id);
    }, dismiss);
    if (!id) return Promise.resolve(null);
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    return reply.finally(() => signal?.removeEventListener('abort', abort));
}

function presentChoices(
    title: string,
    options: SelectionTile<Choice>[],
    initial: Choice | null,
    signal?: AbortSignal,
): Promise<Choice | null> {
    return awaitDecision<Choice>(signal, (finish, dismiss) => Modal.show({
        component: ChoiceQuestion,
        props: { options, initial, finish },
        chrome: { kind: 'card', title, header: 'question', dimensions: { size: 'dialog' }, phonePresentation: 'sheet' },
        onRequestClose: dismiss,
        onHostUnmount: dismiss,
    }));
}

export async function chooseHomeConnectionAddress(choice: CanonicalAddressChoice, signal?: AbortSignal): Promise<boolean> {
    const answer = await presentChoices(t('server.useCanonicalServerUrlTitle'), [
        { id: 'entered', title: toServerUrlDisplay(choice.enteredUrl), subtitle: t('server.enteredServerUrlHint'), icon: 'link' },
        { id: 'suggested', title: toServerUrlDisplay(choice.canonicalUrl), subtitle: t('server.useCanonicalServerUrlHint'), icon: 'house' },
    ], 'entered', signal);
    return answer === 'suggested';
}

async function confirmCertificateReuse({ sourceOrigin, targetOrigin, signal }: HomeCertificateReuseChoice) {
    const answer = await presentChoices(t('homesJourneys.certificate.reuseTitle'), [
        { id: 'reuse', title: t('homesJourneys.certificate.forAddress', { address: toServerUrlDisplay(targetOrigin) }),
            subtitle: t('homesJourneys.certificate.forAddress', { address: toServerUrlDisplay(sourceOrigin) }), icon: 'seal-check' },
        { id: 'choose', title: t('homesJourneys.certificate.chooseOtherCertificate'), icon: 'key' },
    ], null, signal);
    return answer === 'reuse' || answer === 'choose' ? answer : 'keep';
}

type CertificateQuestionProps = CustomModalInjectedProps & Readonly<{
    address: string;
    finish: FinishDecision<HomeCertificateAttempt>;
}>;

function CertificateQuestion({ address, finish, setChrome }: CertificateQuestionProps) {
    const certificate = useHomeClientCertificate({ address, mode: 'connect', enabled: true });
    const onChoose = React.useCallback(() => {
        fireAndForget(certificate.choose(), { tag: 'HomeAddressDecisionQuestion.choose' });
    }, [certificate.choose]);
    const { candidate, phase, takeCertificateAttempt } = certificate;
    React.useEffect(() => {
        setChrome?.({
            kind: 'card',
            footer: <ModalCardFooterActions cancel={{ onPress: () => finish(() => null) }}>
                {candidate && phase === 'idle' ? <RoundButton testID="home-address-decision.use-certificate"
                    title={t('common.continue')} onPress={() => finish(takeCertificateAttempt)} /> : null}
            </ModalCardFooterActions>,
        });
    }, [candidate, finish, phase, setChrome, takeCertificateAttempt]);
    return <SectionContentRow showDivider={false}>
        {canChooseHomeAddressCertificate(certificate)
            ? <HomeAddressCertificateLink onPress={onChoose} testID="home-address-decision.choose-certificate" />
            : <HomeAddressCertificatePanel certificate={certificate} onChoose={onChoose} testID="home-address-decision.certificate" />}
    </SectionContentRow>;
}

export function presentHomeCertificateChoice(input: Readonly<{
    address: string;
    failure?: HomeClientCertificateFailure;
    signal?: AbortSignal;
}>): Promise<HomeCertificateAttempt | null> {
    const { address, failure, signal } = input;
    const problem = failure ? describeHomeCertificateFailure(failure.code) : null;
    return awaitDecision<HomeCertificateAttempt>(signal, (finish, dismiss) => Modal.show({
        component: CertificateQuestion,
        props: { address, finish },
        chrome: {
            kind: 'card', header: 'question', phonePresentation: 'sheet', dimensions: { size: 'dialog' },
            title: problem?.title ?? t('homesJourneys.certificate.use'),
            subtitle: t('homesJourneys.certificate.forAddress', { address: toServerUrlDisplay(address) }),
        },
        onRequestClose: dismiss,
        onHostUnmount: dismiss,
    }));
}

export const homeAddressCertificateDecision: HomeAddressCertificateDecision = {
    confirmCertificateReuse,
    chooseCertificateForCanonicalAddress: presentHomeCertificateChoice,
};
