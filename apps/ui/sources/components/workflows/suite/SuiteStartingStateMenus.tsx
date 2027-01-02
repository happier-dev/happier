import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { setSuiteSignIn, setSuiteTestData, SUITE_BRANCH_PLATFORM, type SuiteMoment, type SuiteStartingState, type SuiteTestData } from '@/sync/domains/workflows/workflowSuiteStartingState';
import { t } from '@/text';

import { type WorkflowEditorDraftStore } from '../editor/workflowEditorDraftStore';
import { showSuiteAgentSheet } from './SuiteAgentSheet';
import { showSuiteBranchSheet } from './SuiteBranchSheet';
import { showSuiteLocalDatabaseSheet } from './SuiteLocalDatabaseSheet';
import { SuiteMomentChoice } from './SuiteMomentChoice';
import { showSuiteScriptSheet, showSuiteServiceSheet, showSuiteTestSheet } from './SuitePickSheet';
import { showSuiteServicesSheet } from './SuiteServicesSheet';
import type { SuiteSheetTarget } from './SuiteSheet';
import { declaredServiceName, describeTestData, readSuiteOffers } from './suiteStartingStatePresentation';
import type { SuiteStartingStateSources } from './suiteStartingStateSources';
import type { SuiteSignInImport } from './useSuiteSignInImport';
import { useSuiteRead } from './useSuiteRead';

/** The choices with their sentences on one line; the popover's own edges take 16 of it. */
const DATA_MENU_PX = 356;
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
    return [
        { id: 'app', title: t('workflowSuites.start.appData'), subtitle: t('workflowSuites.start.appDataNote'), checked: data.kind === 'app', category: 'data' },
        { id: 'script', title: t('workflowSuites.start.script'), subtitle: data.kind === 'script' && current ? [current.named, current.text].join(', ') : t('workflowSuites.start.scriptNote'), subtitleLines: 2, checked: data.kind === 'script', category: 'data' },
        { id: 'local', title: t('workflowSuites.start.local'), subtitle: data.kind === 'local' ? t(data.scripts.length > 0 ? 'workflowSuites.start.localFromSeeded' : 'workflowSuites.start.localFrom', { service: declaredServiceName(data.service) }) : t('workflowSuites.start.localNote'), subtitleLines: 2, checked: data.kind === 'local', category: 'data' },
        { id: 'branch', title: t('workflowSuites.start.branch'), subtitle: t('workflowSuites.start.branchNote', { platform: SUITE_BRANCH_PLATFORM }), subtitleLines: 2, checked: data.kind === 'branch', category: 'data' },
        { id: 'agent', title: t('workflowSuites.start.agent'), subtitle: t('workflowSuites.start.agentNote'), subtitleLines: 2, icon, category: 'agent' },
    ];
}

function chooseData(id: string, target: SuiteSheetTarget): void {
    if (id === 'app') target.onChange(setSuiteTestData(target.draftStore.get(), { kind: 'app' }));
    if (id === 'script') showSuiteScriptSheet({ ...target, testID: `${target.testID}-script` }, 'data');
    if (id === 'local') showSuiteLocalDatabaseSheet({ ...target, testID: `${target.testID}-local` });
    if (id === 'branch') showSuiteBranchSheet({ ...target, testID: `${target.testID}-branch` });
    if (id === 'agent') showSuiteAgentSheet({ ...target, testID: `${target.testID}-agent` });
}

/** What the suite's data is when its tests start. */
export function SuiteDataMenu({ state, target, trigger }: MenuProps): React.ReactElement {
    const { theme } = useUnistyles();
    const [open, setOpen] = React.useState(false);
    return (
        <DropdownMenu testID={`${target.testID}-data-menu`} open={open} onOpenChange={setOpen} matchTriggerWidth={false} minWidth={DATA_MENU_PX} maxWidthCap={DATA_MENU_PX} separateCategories popoverAnchorAlign="start"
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
export function SuiteSignInMenu({ offers, signIns, signInImport, state, target, trigger, open, onOpenChange }: MenuProps & Readonly<{
    /** Without it, the menu only takes out the profile the suite carries. */
    offers: boolean;
    signIns: ReturnType<typeof useSuiteSignIns>;
    signInImport: SuiteSignInImport;
    open: boolean;
    onOpenChange: (open: boolean) => void;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    const machine = target.sources?.machineName;
    const saved = signIns.value ?? [];
    // Sign-ins go into the profile the suite opens with; without one, into the only one saved or one the person picks.
    const into = saved.find(profile => profile.profileId === state.signedInAs) ?? (saved.length === 1 ? saved[0] : undefined);
    const importItem: DropdownMenuItem = { id: into ? `import:${into.profileId}` : 'import', title: t('browserShell.loginImport.menu'), category: 'import', icon: <Icon name="download" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />,
        ...(signInImport.start === null ? { disabled: true, subtitle: t('workflowSuites.start.importNoAddress'), subtitleLines: 2 } : into ? {}
            : { submenu: { inPlace: true, title: t('browserShell.loginImport.intoTitle'), items: saved.map(profile => ({ id: `import:${profile.profileId}`, title: profile.name })) } }) };
    const items: DropdownMenuItem[] = [
        ...(signIns.value ?? []).filter(profile => offers || profile.profileId === state.signedInAs).map(profile => ({ id: `profile:${profile.profileId}`, title: profile.name, category: 'profiles', checked: profile.profileId === state.signedInAs })),
        { id: 'none', title: t('workflowSuites.start.dontSignIn'), category: 'profiles', checked: state.signedInAs === null },
        // Without a saved profile, or a computer that answers, the note below says what is missing.
        ...(offers && saved.length > 0 ? [importItem] : []),
    ];
    const nothing = signIns.value?.length ? null : target.sources === null ? t('workflowSuites.start.noPlace') : signIns.error ?? (signIns.value === null ? t('common.loading') : t('workflowSuites.start.noProfiles'));
    return (
        <DropdownMenu testID={`${target.testID}-sign-in-menu`} open={open} onOpenChange={onOpenChange} matchTriggerWidth={false} minWidth={300} separateCategories
            categoryTitles={machine ? { profiles: t('workflowSuites.start.profilesOn', { machine }) } : undefined} popoverAnchorAlign="start" popoverPhonePresentation="sheet" popoverAccessibilityLabel={t('workflowSuites.start.signInTitle')}
            selectedId={state.signedInAs === null ? 'none' : `profile:${state.signedInAs}`} items={items} {...(nothing ? { footerNote: { icon: 'info', text: nothing } as const } : {})}
            onSelect={id => {
                onOpenChange(false);
                const imported = saved.find(profile => id === `import:${profile.profileId}`);
                if (imported) return signInImport.start?.(imported);
                const profile = id === 'none' ? null : id.slice('profile:'.length);
                target.onChange(setSuiteSignIn(target.draftStore.get(), profile));
            }} trigger={trigger} />
    );
}

/** "Add…": the lines the suite doesn't have yet, then what can be done around its tests, at the moment chosen above it. */
export function SuiteAddMenu(props: Readonly<{ target: SuiteSheetTarget; state: SuiteStartingState; onTypeCommand: (moment: SuiteMoment) => void; controlRef: React.ComponentProps<typeof TextLinkButton>['controlRef'] }>): React.ReactElement {
    const { theme } = useUnistyles();
    const { state, target } = props;
    const [open, setOpen] = React.useState(false);
    const [wanted, setWanted] = React.useState<SuiteMoment>('beforeEach');
    const offers = useOffers(target.draftStore, open);
    const moments = state.availableMoments;
    const moment = moments.includes(wanted) ? wanted : 'beforeAll';
    const missing = { data: state.data.kind === 'app', services: state.services.length === 0 };
    const item = (id: string, title: string, glyph: IconName, category: string): DropdownMenuItem =>
        ({ id, title, category, icon: <Icon name={glyph} size={ICON_SIZE.sm} color={theme.colors.text.secondary} /> });
    const items = offers === null ? [] : [
        ...(missing.data ? [{ ...item('data', t('workflowSuites.start.addData'), 'database', 'state'), submenu: { inPlace: true as const, maxWidthCap: DATA_MENU_PX, title: t('workflowSuites.start.data'), separateCategories: true,
            items: dataItems(state.data, <Icon name="sparkle" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />) } }] : []),
        ...(missing.services && offers.services ? [item('services', t('workflowSuites.start.addServices'), 'globe', 'state')] : []),
        ...(moments.length < 2 ? [] : [{ id: 'when', title: t('workflowSuites.start.when'), category: 'when', keepMenuOpen: true, rightElementOutsidePressable: true }]),
        item('step-script', t('workflowSuites.start.addScript'), 'terminal', 'steps'),
        item('step-service', t('workflowSuites.start.addService'), 'hard-drives', 'steps'),
        item('step-test', t('workflowSuites.start.addTest'), 'check-square', 'steps'),
        item('step-command', t('workflowSuites.start.addCommand'), 'pencil-simple', 'steps'),
    ];
    return (
        <DropdownMenu testID={`${target.testID}-add-menu`} open={open} onOpenChange={setOpen} items={items} matchTriggerWidth={false}
            minWidth={300} separateCategories popoverAnchorAlign="end" popoverPhonePresentation="sheet" popoverAccessibilityLabel={t('common.add')}
            renderItem={(entry, render) => entry.id === 'when' ? <SuiteMomentChoice moments={moments} value={moment} onChange={setWanted} testID={`${target.testID}-add-when`} /> : render(entry)}
            onSelect={id => {
                // The moments choose in place; their row itself is no choice.
                if (id === 'when') return;
                setOpen(false);
                if (id === 'services') showSuiteServicesSheet({ ...target, testID: `${target.testID}-services` }, true);
                else if (id === 'step-script') showSuiteScriptSheet({ ...target, testID: `${target.testID}-step-script` }, moment);
                else if (id === 'step-service') showSuiteServiceSheet({ ...target, testID: `${target.testID}-step-service` }, moment);
                else if (id === 'step-test') showSuiteTestSheet({ ...target, testID: `${target.testID}-step-test` }, moment, target.sources?.accountLifetime);
                else if (id === 'step-command') props.onTypeCommand(moment);
                else chooseData(id, target);
            }}
            trigger={({ open: expanded, toggle }) => (
                <TextLinkButton testID={`${target.testID}-add`} tone="strong" controlRef={props.controlRef} label={t('workflowSuites.start.add')} expanded={expanded} onPress={toggle} />
            )} />
    );
}
