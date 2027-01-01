import { GITHUB_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugins-scm-github/connected-account-service';
import { useRouter } from 'expo-router';
import * as React from 'react';
import { View } from 'react-native';

import { AgentIcon } from '@/agents/registry/AgentIcon';
import { ConnectedServiceMark } from '@/components/settings/connectedServices/ConnectedServiceMark';
import { presentConnectSheet } from '@/components/settings/connectedServices/setup/ConnectedServiceSetupModal';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ICON_SIZE } from '@/components/ui/icons/Icon';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Modal } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalInjectedProps } from '@/modal/types';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { joinList } from '@/utils/text/joinList';

import { EventSourceApprovalProfile, readEventSourceApprovalChoice } from '../editor/EventSourceApprovalProfile';
import { AssignmentStartForm, OnlyYours, type AssignmentStartSource, type AssignmentStartValue } from './AssignmentStartForm';
import { presentAssignmentOutgoing } from './assignmentOutgoingLine';
import { isGithubAssignmentSource } from './assignmentWindowSources';
import { useAssignmentStartWindow } from './useAssignmentStartWindow';

export type Ready = Extract<ReturnType<typeof useAssignmentStartWindow>, { status: 'ready' }>;
type Unavailable = NonNullable<Ready['sources'][number]['unavailable']>;
type WindowProps = Readonly<{ accountLifetime: ServerAccountScopeLifetime; machineId?: string }> & CustomModalInjectedProps;

/** Where the owner's repair is another sign-in, its own button opens the one connect sheet. */
function connectAccount({ remediation, remediationLabel }: Partial<Pick<Unavailable, 'remediation' | 'remediationLabel'>>) {
    return remediation?.kind === 'selectAccount' && remediationLabel
        ? { label: remediationLabel, onPress: () => fireAndForget(presentConnectSheet({ intent: 'link', service: remediation.service }), { tag: 'AssignmentStartWindow.connect' }) }
        : undefined;
}

/** What this window knows better than the setup owner's sentence. */
function sentenceOf({ failure, sentence }: Unavailable) {
    switch (failure.kind) {
        case 'placeUnclear': return t('assignmentStart.placeUnclear');
        case 'checkoutChoiceRequired': return t('profiles.launchCheckout.askRefused');
        case 'checkoutChoiceUnavailable': return t('profiles.launchCheckout.unreadable');
        default: return sentence;
    }
}

/** How many the lab starts with; the Workflow editor's own number stands once there is one. */
const FIRST_AT_ONCE = 2;

/** Lab story 10: one switch. Off it offers how many, with whom and from where; on it is the picture alone, and the way out. */
function AssignmentStartWindow(props: WindowProps) {
    const [agentTargetKey, setAgentTargetKey] = React.useState<string>();
    const data = useAssignmentStartWindow(props.accountLifetime, agentTargetKey, props.machineId);
    return <AssignmentStartView {...props} data={data} scope={props.accountLifetime.scope} onAgentTargetKeyChange={setAgentTargetKey} />;
}

/** The first press creates the Workflow and reads it again. The form stays through that, so its choices and the answer aren't lost. */
export function AssignmentStartView({ data, ...props }: Omit<Parameters<typeof AssignmentStartReady>[0], 'data'> & Readonly<{ data: ReturnType<typeof useAssignmentStartWindow> }>) {
    const [shown, setShown] = React.useState<Ready | null>(null);
    const next = data.status === 'ready' ? data : data.status === 'loading' ? shown : null;
    if (next !== shown) setShown(next);
    return next ? <AssignmentStartReady {...props} data={next} /> : <AssignmentStartWaiting {...props} retry={data.status === 'failed' ? data.retry : null} />;
}

function AssignmentStartWaiting({ retry, setChrome, onClose }: CustomModalInjectedProps & Readonly<{ retry: (() => void) | null }>) {
    const gutter = useFlowSheetGutterPx();
    React.useEffect(() => {
        setChrome?.({ kind: 'card', header: 'question', screenKey: 'assignment', title: t('assignmentStart.title'), subtitle: t('assignmentStart.subtitle'),
            footer: <ModalCardFooterActions cancel={{ onPress: onClose }}>
                {retry ? <RoundButton testID="assignment-start.retry" title={t('common.retry')} onPress={retry} /> : null}
            </ModalCardFooterActions> });
    }, [onClose, retry, setChrome]);
    return <View style={{ paddingHorizontal: gutter }}>
        <SurfaceStateCard testID="assignment-start.state" kind={retry ? 'error' : 'loading'} size="line"
            title={retry ? t('assignmentStart.loadFailed') : t('common.loading')} />
    </View>;
}

/** The settled window, drawn from what the Account has saved. */
export function AssignmentStartReady({ data, setChrome, onClose, scope, onAgentTargetKeyChange }: CustomModalInjectedProps & Readonly<{ data: Ready; scope: ServerAccountScopeLifetime['scope']; onAgentTargetKeyChange?: (targetKey: string) => void }>) {
    const router = useRouter();
    const gutter = useFlowSheetGutterPx();
    const [choices, setChoices] = React.useState<Partial<AssignmentStartValue>>({});
    const [chosenSources, setChosenSources] = React.useState<Readonly<Record<string, boolean>>>({});
    const [saving, setSaving] = React.useState(false);
    const [refusal, setRefusal] = React.useState<string | null>(null);
    // What the last press couldn't turn on, by source, until the person changes that source.
    const [failures, setFailures] = React.useState<Readonly<Record<string, Unavailable>>>({});

    // Sources whose text strangers can write, and what the person answered for each. Nothing is preselected.
    const [asked, setAsked] = React.useState<Readonly<{ sourceIds: readonly string[]; press: number }>>({ sourceIds: [], press: 0 });
    const [approvals, setApprovals] = React.useState<Readonly<Record<string, string | null>>>({});

    // Nothing was ever chosen: every source that can say it takes part, as the lab opens.
    const first = !data.sources.some(source => source.on);
    const atOnce = choices.atOnce !== undefined ? choices.atOnce : first && data.atOnce === null ? FIRST_AT_ONCE : data.atOnce;
    const responderId = choices.responderId ?? data.responderId;
    const onChange = (change: Partial<typeof choices>) => {
        if (typeof change.responderId === 'string') onAgentTargetKeyChange?.(change.responderId);
        setChoices(value => ({ ...value, ...change }));
    };
    const isOn = (source: Ready['sources'][number]) => chosenSources[source.id] ?? (first ? source.unavailable === null : source.on);
    const willStart = (source: Ready['sources'][number]) => isOn(source) && (source.unavailable === null || source.on);
    const goTo = (href: Parameters<typeof router.push>[0]) => { onClose(); router.push(href); };
    const repairOf = (unavailable: Unavailable) => {
        if (unavailable.failure.kind === 'placeUnclear') return { label: t('assignmentStart.openProjects'), onPress: () => goTo('/projects') };
        if (unavailable.failure.kind === 'checkoutChoiceRequired') return { label: t('profiles.title'), onPress: () => goTo('/settings/profiles') };
        return connectAccount(unavailable);
    };
    const { problem, workflowRoute } = data;
    const openWorkflow = workflowRoute ? { label: t('boards.digest.openWorkflow'), onPress: () => goTo(workflowRoute) } : undefined;
    const approvalNotice = t('workflows.triggers.guided.profile.stranger.asking');
    const sources = data.sources.map((source): AssignmentStartSource => {
        // One that was turned on stands as saved, also while its computer can't be asked.
        const unavailable = failures[source.id] ?? (source.on ? null : source.unavailable);
        return {
            id: source.id, name: source.sourceName, place: source.place, you: source.you, computerLogin: source.computerLogin, on: isOn(source),
            mark: size => <ConnectedServiceMark legacyServiceId={null} pluginId={source.pluginId} size={size}
                service={isGithubAssignmentSource(source.pluginId) ? GITHUB_CONNECTED_ACCOUNT_SERVICE : null} />,
            ...(asked.sourceIds.includes(source.id) && !unavailable && isOn(source) ? { question: <EventSourceApprovalProfile
                testID={`assignment-start.source.${source.id}.strangers`} presentation="flow" scope={scope} strangersCanWrite value={approvals[source.id]}
                onChange={answer => setApprovals(current => ({ ...current, [source.id]: answer ?? null }))} /> } : {}),
            ...(readEventSourceApprovalChoice(source.defaultApprovalProfileId) === 'ask' ? { approvalNotice } : {}),
            ...(unavailable ? { unavailable: {
                sentence: sentenceOf(unavailable),
                repair: repairOf(unavailable),
            } } : {}),
        };
    });
    const place = data.sources.find(source => isOn(source) && source.checkout)?.checkout;
    const used = sources.filter(source => source.on && !source.unavailable);
    // One line speaks for every source, so it follows the answer only where each of them asks.
    const asksFirst = used.length > 0 && used.every(source => approvals[source.id] != null);
    const asking = used.filter(source => source.approvalNotice);
    const outgoing = asking.length > 0 ? undefined : asksFirst ? data.outgoingWhenAsked : data.outgoing;
    const usedNames = [...new Set(used.map(source => source.name))];
    // Nobody is there to choose later, so without an Agent there is nothing to turn on.
    const canStart = (responderId ?? data.defaultResponderId) !== null && data.sources.some(willStart);

    const apply = async (on: boolean) => {
        setSaving(true);
        setRefusal(null);
        const result = await data.apply({
            on, atOnce, responderId,
            ...(asked.sourceIds.length > 0 ? { approvals } : {}),
            sources: Object.fromEntries(data.sources.map(source => [source.id, willStart(source)])),
        });
        setSaving(false);
        if (result.kind === 'refused') { setRefusal(result.sentence); return; }
        if (result.kind === 'strangerChoiceRequired') {
            setFailures(current => Object.fromEntries(Object.entries(current).filter(([id]) => !result.sourceIds.includes(id))));
            setAsked(current => ({ sourceIds: [...new Set([...current.sourceIds, ...result.sourceIds])], press: current.press + 1 }));
            return;
        }
        if (result.kind === 'saved' || result.set?.enabled) {
            setChoices({});
            setChosenSources({});
        } else if ('failure' in result && result.failure && result.failure.failedTriggerId === undefined) {
            setRefusal(t('errors.operationFailed'));
        }
        setFailures(result.kind === 'partly' ? Object.fromEntries(result.failures.map(failure => [failure.id, failure])) : {});
        if (!on) onClose();
    };
    const applyLatest = React.useRef(apply);
    React.useLayoutEffect(() => { applyLatest.current = apply; });

    const title = !data.on ? t('assignmentStart.title') : asking.length > 0 ? t('common.enabled') : t('assignmentStart.titleOn');
    const subtitle = !data.on ? t('assignmentStart.subtitle')
        : [
            ...asking.map(source => used.length === 1 ? source.approvalNotice
                : `${t('assignmentStart.issuesIn', { place: source.place })}. ${source.approvalNotice}`),
            atOnce !== null && usedNames.length > 1 ? t('assignmentStart.together', { amount: atOnce, names: joinList(usedNames) }) : null,
            t('assignmentStart.nothingAlone'),
        ].filter(Boolean).join(' ');
    React.useEffect(() => {
        setChrome?.({ kind: 'card', header: 'question', screenKey: data.on ? 'on' : 'assignment', title, subtitle,
            footer: <ModalCardFooterActions lead={data.on || refusal ? undefined : <OnlyYours />} cancel={data.on ? undefined : { onPress: onClose }}
                status={refusal} statusTone={refusal ? 'danger' : undefined}>
                {data.on ? <RoundButton testID="assignment-start.off" display="secondary" title={t('assignmentStart.turnOff')} disabled={saving}
                    onPress={() => { void applyLatest.current(false); }} /> : null}
                {data.on ? <RoundButton testID="assignment-start.done" title={t('assignmentStart.good')} onPress={onClose} />
                    : <RoundButton testID="assignment-start.apply" title={t('assignmentStart.turnOn')} loading={saving}
                        disabled={saving || !canStart} onPress={() => { void applyLatest.current(true); }} />}
            </ModalCardFooterActions> });
    }, [canStart, data.on, onClose, refusal, saving, setChrome, subtitle, title]);

    return <View style={{ paddingHorizontal: gutter }}>
        <AssignmentStartForm key={data.on ? 'on' : 'off'} on={data.on} sources={sources} failedSourceIds={Object.keys(failures)}
            examples={data.examples} disabled={saving}
            problem={problem ? { sentence: problem.sentence, repair: 'remediation' in problem ? connectAccount(problem) : openWorkflow } : null}
            value={{ atOnce, responderId: responderId ?? data.defaultResponderId }} computer={data.computer?.name ?? null}
            checkout={place === 'ask' ? undefined : place} staysOn={data.computerStaysAwake}
            responders={data.responders.map(({ id, name, mark }) => ({ id, name, mark: mark ? <AgentIcon agentId={mark} size={ICON_SIZE.sm} /> : null }))}
            {...(outgoing ? { outgoing: presentAssignmentOutgoing(outgoing) } : {})} asked={asked.press}
            onChange={onChange}
            onSource={(id, on) => {
                setChosenSources(current => ({ ...current, [id]: on }));
                setFailures(({ [id]: _settled, ...rest }) => rest);
            }}
            {...(openWorkflow ? { onOpenWorkflow: openWorkflow.onPress } : {})} />
    </View>;
}

/** The App’s one window behind "Start by itself…". */
export function showAssignmentStartWindow(accountLifetime: ServerAccountScopeLifetime, machineId?: string): void {
    Modal.show({ component: AssignmentStartWindow, webPlacement: 'top', props: { accountLifetime, machineId },
        chrome: { kind: 'card', header: 'question', phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto', dimensions: { size: 'md' }, testID: 'assignment-start' } });
}
