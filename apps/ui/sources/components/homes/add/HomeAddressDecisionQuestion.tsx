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
import type { DesktopCertificateIdentity, HomeClientCertificateFailure } from '@/sync/runtime/homeClientCertificates/types';
import { t } from '@/text';
import { formatCalendarDate } from '@/utils/datetime/cachedIntlFormatters';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { canChooseHomeAddressCertificate, HomeAddressCertificateLink, HomeAddressCertificatePanel } from './HomeAddressCertificate';
import { describeHomeCertificateFailure } from './homeClientCertificatePresentation';

type FinishDecision<T> = (readValue: () => T | null) => void;
type ChoiceQuestionProps = CustomModalInjectedProps & Readonly<{
    options: SelectionTile<string>[];
    initial: string | null;
    finish: FinishDecision<string>;
}>;

function ChoiceQuestion({ options, initial, finish, setChrome }: ChoiceQuestionProps) {
    const [choice, setChoice] = React.useState(initial);
    React.useEffect(() => {
        setChrome?.({
            kind: 'card',
            footer: <ModalCardFooterActions cancel={{ testID: 'home-address-decision.cancel', onPress: () => finish(() => null) }}>
                {options.length > 0 ? <RoundButton testID="home-address-decision.continue" title={t('common.continue')}
                    onPress={() => finish(() => choice)} disabled={!choice} /> : null}
            </ModalCardFooterActions>,
        });
    }, [choice, finish, options, setChrome]);
    return options.length === 0 ? null : <SectionContentRow showDivider={false}>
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
    options: SelectionTile<string>[],
    initial: string | null,
    signal?: AbortSignal,
    subtitle?: string,
): Promise<string | null> {
    return awaitDecision<string>(signal, (finish, dismiss) => Modal.show({
        component: ChoiceQuestion,
        props: { options, initial, finish },
        chrome: { kind: 'card', title, subtitle, header: 'question', dimensions: { size: 'dialog' }, phonePresentation: 'sheet' },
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

/**
 * A desktop App's own list of the person's identities, where a phone shows the system's. `reference: null` asks for
 * files instead; `null` means nothing was chosen.
 */
export async function chooseDesktopCertificateIdentity({ origin, identities, files, signal }: Readonly<{
    origin: string;
    identities: readonly DesktopCertificateIdentity[];
    files: boolean;
    signal?: AbortSignal;
}>): Promise<Readonly<{ reference: string | null }> | null> {
    const now = Date.now();
    const options = identities.map(({ label, issuer, expiresAt }, index): SelectionTile<string> => {
        const date = formatCalendarDate(expiresAt);
        const validity = expiresAt <= now ? t('homesJourneys.certificate.expiredOn', { date })
            : t('homesJourneys.certificate.validUntil', { date });
        return { id: String(index), title: label || t('homesJourneys.certificate.unnamed'),
            subtitle: issuer ? `${issuer} · ${validity}` : validity, icon: 'seal-check' };
    });
    if (files) options.push({ id: 'file', title: t('homesJourneys.certificate.chooseAnother'), icon: 'file' });
    const answer = await presentChoices(t('homesJourneys.certificate.use'), options, null, signal,
        options.length > 0 ? t('homesJourneys.certificate.forAddress', { address: toServerUrlDisplay(origin) })
            : t('homesJourneys.certificate.installBody'));
    if (answer === null) return null;
    return { reference: answer === 'file' ? null : identities[Number(answer)].reference };
}

type CertificateQuestionProps = CustomModalInjectedProps & Readonly<{
    address: string;
    /** Why the certificate used so far doesn't work. It no longer applies once another one is chosen. */
    problemTitle: string | undefined;
    finish: FinishDecision<HomeCertificateAttempt>;
}>;

function CertificateQuestion({ address, problemTitle, finish, setChrome }: CertificateQuestionProps) {
    const certificate = useHomeClientCertificate({ address, mode: 'connect', enabled: true });
    const onChoose = React.useCallback(() => {
        fireAndForget(certificate.choose(), { tag: 'HomeAddressDecisionQuestion.choose' });
    }, [certificate.choose]);
    const { candidate, phase, takeCertificateAttempt } = certificate;
    React.useEffect(() => {
        setChrome?.({
            kind: 'card',
            title: (candidate ? undefined : problemTitle) ?? t('homesJourneys.certificate.use'),
            footer: <ModalCardFooterActions cancel={{ onPress: () => finish(() => null) }}>
                {candidate && phase === 'idle' ? <RoundButton testID="home-address-decision.use-certificate"
                    title={t('common.continue')} onPress={() => finish(takeCertificateAttempt)} /> : null}
            </ModalCardFooterActions>,
        });
    }, [candidate, finish, phase, problemTitle, setChrome, takeCertificateAttempt]);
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
        props: { address, problemTitle: problem?.title, finish },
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
