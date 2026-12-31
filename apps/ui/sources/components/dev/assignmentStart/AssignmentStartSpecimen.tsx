import { GITHUB_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugins-scm-github/connected-account-service';
import * as React from 'react';
import { ScrollView, View } from 'react-native';

import { AgentIcon } from '@/agents/registry/AgentIcon';
import { EventSourceApprovalProfile } from '@/components/automations/editor/EventSourceApprovalProfile';
import { AssignmentStartForm, OnlyYours, type AssignmentStartSource, type AssignmentStartValue } from '@/components/automations/assignment/AssignmentStartForm';
import { ConnectedServiceMark } from '@/components/settings/connectedServices/ConnectedServiceMark';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ICON_SIZE } from '@/components/ui/icons/Icon';
import { Modal } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalInjectedProps } from '@/modal/types';
import { t } from '@/text';

type Scene = Readonly<{ on?: boolean; open?: boolean; off?: readonly string[]; noAddress?: boolean; computerLogin?: boolean; folder?: boolean; asks?: boolean; strangers?: boolean; atOnce?: number }>;
const SCENES: Readonly<Record<string, Scene>> = {
    first: {}, options: { open: true }, noAddress: { open: true, noAddress: true }, computerLogin: { open: true, off: ['li'], computerLogin: true }, folder: { open: true, folder: true }, asks: { open: true, asks: true }, strangers: { off: ['li'], strangers: true }, nothing: { off: ['gh', 'li'] },
    on: { on: true, open: true }, three: { atOnce: 3 }, one: { atOnce: 1, off: ['li'] }, edited: { on: true, atOnce: 5 },
};
const SCOPE = { serverId: 'example', accountId: 'example' };
const EXAMPLES = [
    { id: '1', sourceId: 'gh', label: '#26', title: 'Checkout loses the postcode' },
    { id: '2', sourceId: 'li', label: 'SHOP-18', title: 'Blog shows last year’s sale' },
    { id: '3', sourceId: 'gh', label: '#45', title: 'Open on Sunday 15 March' },
    { id: '4', sourceId: 'gh', label: '#51', title: 'Search finds no jugs' },
];

function SpecimenWindow({ scene, setChrome, onClose }: Readonly<{ scene: Scene }> & CustomModalInjectedProps) {
    const gutter = useFlowSheetGutterPx();
    const mark = (service: typeof GITHUB_CONNECTED_ACCOUNT_SERVICE | null, pluginId: string): AssignmentStartSource['mark'] =>
        size => <ConnectedServiceMark legacyServiceId={null} service={service} pluginId={pluginId} size={size} />;
    const [off, setOff] = React.useState<readonly string[]>(scene.off ?? []);
    const [value, setValue] = React.useState<AssignmentStartValue>({ atOnce: scene.atOnce ?? 2, responderId: 'claude' });
    const [asked, setAsked] = React.useState(0);
    const [answer, setAnswer] = React.useState<string | null>();
    const press = scene.strangers && answer === undefined ? () => setAsked(count => count + 1) : onClose;
    const pressLatest = React.useRef(press);
    React.useLayoutEffect(() => { pressLatest.current = press; });
    const [changed, setChanged] = React.useState(false);
    const sources: AssignmentStartSource[] = [
        { id: 'gh', name: 'GitHub', place: 'octo-org/example-app', mark: mark(GITHUB_CONNECTED_ACCOUNT_SERVICE, 'happier.scm.forge.github'), you: '@nora', computerLogin: scene.computerLogin, on: !off.includes('gh'),
            ...(asked > 0 ? { question: <EventSourceApprovalProfile presentation="flow" scope={SCOPE} strangersCanWrite value={answer} onChange={setAnswer} /> } : {}),
            ...(scene.asks ? { unavailable: { sentence: t('profiles.launchCheckout.askRefused'), repair: { label: t('profiles.title'), onPress: onClose } } } : {}) },
        { id: 'li', name: 'Linear', place: 'Shop', mark: mark(null, 'happier.linear'), you: 'Nora Lind', on: !off.includes('li'),
            ...(scene.noAddress ? { unavailable: { sentence: t('automations.form.trigger.sourceUnavailable') } } : {}) },
    ];
    const any = sources.some(source => source.on && !source.unavailable);
    React.useEffect(() => {
        setChrome?.({ kind: 'card', header: 'question', screenKey: 'assignment', title: scene.on ? t('assignmentStart.titleOn') : t('assignmentStart.title'), subtitle: scene.on ? `${t('assignmentStart.together', { amount: 2, names: 'GitHub and Linear' })} ${t('assignmentStart.nothingAlone')}` : t('assignmentStart.subtitle'),
            footer: <ModalCardFooterActions lead={scene.on ? undefined : <OnlyYours />} cancel={scene.on ? undefined : { onPress: onClose }}>
                {scene.on ? <RoundButton display="secondary" title={t('assignmentStart.turnOff')} onPress={onClose} /> : null}
                <RoundButton title={!scene.on ? t('assignmentStart.turnOn') : changed ? t('common.save') : t('assignmentStart.good')} disabled={!any} onPress={() => pressLatest.current()} />
            </ModalCardFooterActions> });
    }, [any, changed, onClose, scene.on, setChrome]);
    return <View style={{ paddingHorizontal: gutter }}>
        <AssignmentStartForm sources={sources} examples={EXAMPLES} value={value} computer="Studio Mac" checkout={scene.folder ? 'folder' : 'newWorktree'} staysOn={!scene.folder} on={scene.on} asked={asked} initialOptionsOpen={scene.open}
            responders={[{ id: 'claude', name: 'Claude', mark: <AgentIcon agentId="claude" size={ICON_SIZE.sm} /> }, { id: 'codex', name: 'Codex', mark: <AgentIcon agentId="codex" size={ICON_SIZE.sm} /> }]}
            onChange={change => { setChanged(true); setValue(current => ({ ...current, ...change })); }}
            onSource={(id, on) => { setChanged(true); setOff(current => on ? current.filter(entry => entry !== id) : [...current, id]); }}
            {...(scene.on || scene.open ? { onOpenWorkflow: () => {} } : {})} />
    </View>;
}

/** Dev-only: the window behind "Start by itself…" on example data. `?scene=` opens one state. */
export function AssignmentStartSpecimen({ scene }: Readonly<{ scene?: string }>) {
    const open = React.useCallback((next: Scene) => Modal.show({ component: SpecimenWindow, webPlacement: 'top', props: { scene: next },
        chrome: { kind: 'card', header: 'question', phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto', dimensions: { size: 'md' }, testID: 'assignment-start' } }), []);
    React.useEffect(() => { if (scene && SCENES[scene]) open(SCENES[scene]); }, [open, scene]);
    return <ScrollView contentContainerStyle={{ padding: 24, gap: 8, alignItems: 'flex-start' }}>
        {Object.entries(SCENES).map(([id, entry]) => <RoundButton key={id} size="small" display="secondary" title={id} onPress={() => open(entry)} />)}
    </ScrollView>;
}
