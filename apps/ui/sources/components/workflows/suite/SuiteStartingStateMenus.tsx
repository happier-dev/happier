import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { setSuiteSignIn, setSuiteTestData, type SuiteStartingState, type SuiteTestData } from '@/sync/domains/workflows/workflowSuiteStartingState';
import { t } from '@/text';

import { type WorkflowEditorDraftStore } from '../editor/workflowEditorDraftStore';
import { showSuiteAgentSheet } from './SuiteAgentSheet';
import { showSuiteBranchSheet } from './SuiteBranchSheet';
import { showSuiteScriptSheet, showSuiteServiceSheet, showSuiteTestSheet } from './SuitePickSheet';
import { showSuiteServicesSheet } from './SuiteServicesSheet';
import type { SuiteSheetTarget } from './SuiteSheet';
import { describeTestData, readSuiteOffers } from './suiteStartingStatePresentation';
import type { SuiteStartingStateSources } from './suiteStartingStateSources';
import { useSuiteRead } from './useSuiteRead';

type MenuProps = Readonly<{
    target: SuiteSheetTarget;
    state: SuiteStartingState;
    trigger: React.ComponentProps<typeof DropdownMenu>['trigger'];
}>;

/** The offers an open menu shows; a closed one asks for none. */
function useOffers(draftStore: WorkflowEditorDraftStore, open: boolean) {
    return React.useMemo(() => open ? readSuiteOffers(draftStore.get()) : null, [draftStore, open]);
}

function dataItems(data: SuiteTestData, icon: React.ReactNode): DropdownMenuItem[] {
    const current = describeTestData(data);
    const words = current === null ? null : [current.name, current.detail].filter(Boolean).join(', ');
    return [
        { id: 'app', title: t('workflowSuites.start.appData'), subtitle: t('workflowSuites.start.appDataNote'), checked: data.kind === 'app', category: 'data' },
        { id: 'script', title: t('workflowSuites.start.script'), subtitle: data.kind === 'script' && words ? words : t('workflowSuites.start.scriptNote'), subtitleLines: 2, checked: data.kind === 'script', category: 'data' },
        { id: 'branch', title: t('workflowSuites.start.branch'), subtitle: data.kind === 'branch' && current?.detail ? current.detail : t('workflowSuites.start.branchNote'),
            subtitleLines: 2, checked: data.kind === 'branch', category: 'data' },
        { id: 'agent', title: t('workflowSuites.start.agent'), subtitle: t('workflowSuites.start.agentNote'), subtitleLines: 2, icon, category: 'agent' },
    ];
}

function chooseData(id: string, target: SuiteSheetTarget): void {
    if (id === 'app') target.onChange(setSuiteTestData(target.draftStore.get(), { kind: 'app' }));
    if (id === 'script') showSuiteScriptSheet({ ...target, testID: `${target.testID}-script` }, 'data');
    if (id === 'branch') showSuiteBranchSheet({ ...target, testID: `${target.testID}-branch` });
    if (id === 'agent') showSuiteAgentSheet({ ...target, testID: `${target.testID}-agent` });
}

/** What the suite's data is when its tests start. */
export function SuiteDataMenu({ state, target, trigger }: MenuProps): React.ReactElement {
    const { theme } = useUnistyles();
    const [open, setOpen] = React.useState(false);
    return (
        <DropdownMenu testID={`${target.testID}-data-menu`} open={open} onOpenChange={setOpen} matchTriggerWidth={false} minWidth={340} separateCategories popoverAnchorAlign="start"
            popoverPhonePresentation="sheet" popoverAccessibilityLabel={t('workflowSuites.start.data')} selectedId={state.data.kind}
            items={dataItems(state.data, <Icon name="sparkle" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />)}
            onSelect={id => { setOpen(false); chooseData(id, target); }} trigger={trigger} />
    );
}

/** The browser profiles saved on the suite's computer; the read runs while the line names one or the menu is open. */
export function useSuiteSignIns(sources: SuiteStartingStateSources | null, wanted: boolean) {
    return useSuiteRead(sources?.readSignIns ?? null, wanted);
}

/** The saved profile the suite's browser opens with. */
export function SuiteSignInMenu({ offers, signIns, state, target, trigger, open, onOpenChange }: MenuProps & Readonly<{
    /** Without it, the menu only takes out the profile the suite carries. */
    offers: boolean;
    signIns: ReturnType<typeof useSuiteSignIns>;
    open: boolean;
    onOpenChange: (open: boolean) => void;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    const machine = target.sources?.machineName;
    const items: DropdownMenuItem[] = [
        ...(signIns.value ?? []).filter(profile => offers || profile.profileId === state.signedInAs).map(profile => ({ id: `profile:${profile.profileId}`, title: profile.name, category: 'profiles', checked: profile.profileId === state.signedInAs,
            icon: <Icon name="key" size={ICON_SIZE.sm} color={theme.colors.text.secondary} /> })),
        ...(state.signedInAs === null ? [] : [{ id: 'none', title: t('workflowSuites.start.dontSignIn'), category: 'none' }]),
    ];
    const nothing = target.sources === null ? t('workflowSuites.start.noPlace') : signIns.error ?? (signIns.value === null ? t('common.loading') : t('workflowSuites.start.noProfiles'));
    return (
        <DropdownMenu testID={`${target.testID}-sign-in-menu`} open={open} onOpenChange={onOpenChange} matchTriggerWidth={false} minWidth={300} separateCategories
            categoryTitles={machine ? { profiles: t('workflowSuites.start.profilesOn', { machine }) } : undefined} popoverAnchorAlign="start" popoverPhonePresentation="sheet" popoverAccessibilityLabel={t('workflowSuites.start.signedInAs')}
            selectedId={state.signedInAs === null ? null : `profile:${state.signedInAs}`} items={items} emptyLabel={nothing}
            onSelect={id => {
                onOpenChange(false);
                const profile = id === 'none' ? null : id.slice('profile:'.length);
                target.onChange(setSuiteSignIn(target.draftStore.get(), profile));
            }} trigger={trigger} />
    );
}

/** "Add…": the lines the suite doesn't have yet, then what can be done around its tests. */
export function SuiteAddMenu(props: Readonly<{ target: SuiteSheetTarget; state: SuiteStartingState; onAddSignIn?: () => void }>): React.ReactElement {
    const { theme } = useUnistyles();
    const { state, target } = props;
    const [open, setOpen] = React.useState(false);
    const offers = useOffers(target.draftStore, open);
    const missing = { data: state.data.kind === 'app', signIn: state.signedInAs === null, services: state.services.length === 0 };
    const item = (id: string, title: string, glyph: IconName, category: string): DropdownMenuItem =>
        ({ id, title, category, icon: <Icon name={glyph} size={ICON_SIZE.sm} color={theme.colors.text.secondary} /> });
    const items = offers === null ? [] : [
        ...(missing.data ? [{ ...item('data', t('workflowSuites.start.addData'), 'database', 'state'), submenu: { inPlace: true as const, title: t('workflowSuites.start.data'), separateCategories: true,
            items: dataItems(state.data, <Icon name="sparkle" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />).flatMap(({ checked: _current, ...entry }) => entry.id === 'app' ? [] : [entry]) } }] : []),
        ...(props.onAddSignIn && missing.signIn && offers.signIn ? [item('sign-in', t('workflowSuites.start.addSignIn'), 'key', 'state')] : []),
        ...(missing.services && offers.services ? [item('services', t('workflowSuites.start.addServices'), 'globe', 'state')] : []),
        item('step-script', t('workflowSuites.start.addScript'), 'terminal', 'steps'),
        item('step-service', t('workflowSuites.start.addService'), 'hard-drives', 'steps'),
        item('step-test', t('workflowSuites.start.addTest'), 'check-square', 'steps'),
    ];
    return (
        <DropdownMenu testID={`${target.testID}-add-menu`} open={open} onOpenChange={setOpen} items={items} matchTriggerWidth={false}
            minWidth={240} separateCategories popoverAnchorAlign="end" popoverPhonePresentation="sheet" popoverAccessibilityLabel={t('workflowSuites.start.add')}
            onSelect={id => {
                setOpen(false);
                if (id === 'sign-in') props.onAddSignIn?.();
                else if (id === 'services') showSuiteServicesSheet({ ...target, testID: `${target.testID}-services` }, true);
                else if (id === 'step-script') showSuiteScriptSheet({ ...target, testID: `${target.testID}-step-script` }, 'step');
                else if (id === 'step-service') showSuiteServiceSheet({ ...target, testID: `${target.testID}-step-service` });
                else if (id === 'step-test') showSuiteTestSheet({ ...target, testID: `${target.testID}-step-test` }, target.sources?.accountLifetime);
                else chooseData(id, target);
            }}
            trigger={({ open: expanded, toggle }) => (
                <RoundButton testID={`${target.testID}-add`} size="small" display="ghost" title={t('workflowSuites.start.add')} accessibilityState={{ expanded }} onPress={toggle} />
            )} />
    );
}
