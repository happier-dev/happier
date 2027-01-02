import * as React from 'react';

import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { writeInputPath } from '@happier-dev/protocol/inputs';
import { HappierBodyEdgeContext } from '@happier-dev/plugin-ui/presentation';

import { ActionInputOptionsNotice } from '@/components/sessions/actions/ActionInputOptionsNotice';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { CompactSearchField } from '@/components/ui/forms/CompactSearchField';
import { SkeletonRows } from '@/components/ui/lists/SkeletonRows';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import type { CustomModalInjectedProps } from '@/modal/types';
import { resolvePluginProjectedActionPresentation } from '@/sync/domains/plugins/ui/actionPresentation';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useMachineListForServer } from '@/sync/store/hooks';
import { t } from '@/text';
import { resolveMachineDisplayNames } from '@/utils/sessions/machineDisplayNames';

import type { PluginCheckReadingChoice } from './checkPluginReadings';
import { CheckSourceGroup, CheckSourceRow } from './CheckSourceRows';
import { useCheckPluginReadingOptions, useCheckPluginReadings } from './useCheckPluginReadings';
import type { QualifiedCheckSource } from './viewCheck';

const n = 'projects.deployments.monitoring.metric' as const;
const TEST_ID = 'check-number';
/** A name stands in the check's title and in its message. */
const NAME_CHARACTERS = 48;

type Offered = Pick<ReturnType<typeof useCheckPluginReadings>, 'projection' | 'readings'>;
type ReadingOptions = ReturnType<typeof useCheckPluginReadingOptions>;
type Chosen = Readonly<{ path: string; label: string; value: JsonValue }>;
/** A number that a plugin of one computer can read, once the person says of what. */
export type OpenedPluginReading = Readonly<{ choice: PluginCheckReadingChoice; projection: Offered['projection']; title: string; computer: string }>;
export type PluginReadingSelection = Readonly<{ source: QualifiedCheckSource; name: string }>;

const oneLine = (words: string) => words.replace(/\s+/gu, ' ').trim();
const shorten = (words: string) => words.length > NAME_CHARACTERS ? `${words.slice(0, NAME_CHARACTERS).trimEnd()}…` : words;

/** Reads what the plugins of one computer can read. A computer that can't be reached offers nothing. */
function ComputerReadings(props: Readonly<{ machineId: string; lifetime: ServerAccountScopeLifetime; onReadings: (machineId: string, offered: Offered) => void }>) {
    const { machineId, lifetime, onReadings } = props;
    const { phase, projection, readings } = useCheckPluginReadings(lifetime, machineId, true);
    // What was offered stays while it is read again.
    React.useEffect(() => { if (phase !== 'loading' && phase !== 'idle') onReadings(machineId, { projection, readings }); }, [machineId, onReadings, phase, projection, readings]);
    return null;
}

/** The numbers that plugins can read, under each plugin's name. Listing them reads none of them. */
export function CheckPluginReadingRows(props: Readonly<{
    lifetime: ServerAccountScopeLifetime;
    /** What the person searches for, in lower case. */
    wanted: string;
    onCount: (shown: number) => void;
    onOpen: (reading: OpenedPluginReading) => void;
}>) {
    const { lifetime, wanted, onCount } = props;
    const machines = useMachineListForServer(lifetime.scope.serverId, true, true, 'launch');
    const computers = React.useMemo(() => {
        // Somebody else's shared computer isn't asked.
        const own = (machines ?? []).filter(machine => !machine.isShared);
        const names = resolveMachineDisplayNames(own);
        return own.map(({ id }) => ({ machineId: id, computer: names.get(id) ?? id }));
    }, [machines]);
    const [known, setKnown] = React.useState<ReadonlyMap<string, Offered>>(() => new Map());
    const onReadings = React.useCallback((machineId: string, offered: Offered) => setKnown(previous => new Map(previous).set(machineId, offered)), []);
    const shown = computers.flatMap(({ machineId, computer }) => {
        const offered = known.get(machineId);
        return (offered?.readings ?? []).map(choice => {
            const { pluginId } = choice.action;
            const { title } = resolvePluginProjectedActionPresentation({ pluginId, presentation: choice.presentation, projection: offered?.projection });
            return { choice, projection: offered?.projection ?? null, title, computer, plugin: offered?.projection?.installedPackagesById[pluginId]?.displayName };
        });
    }).filter(({ title, plugin, computer }) => `${title}\n${plugin ?? ''}\n${computer}`.toLocaleLowerCase().includes(wanted));
    React.useEffect(() => { onCount(shown.length); }, [onCount, shown.length]);
    const byPlugin = new Map<string, typeof shown>();
    for (const row of shown) byPlugin.set(row.choice.action.pluginId, [...byPlugin.get(row.choice.action.pluginId) ?? [], row]);
    return <>
        {computers.map(({ machineId }) => <ComputerReadings key={machineId} machineId={machineId} lifetime={lifetime} onReadings={onReadings} />)}
        {[...byPlugin].map(([pluginId, rows]) => <CheckPluginReadingGroup key={pluginId} plugin={rows[0]?.plugin} readings={rows} onOpen={props.onOpen} />)}
    </>;
}

export function CheckPluginReadingGroup({ plugin, readings, onOpen }: Readonly<{ plugin?: string; readings: readonly OpenedPluginReading[]; onOpen: (reading: OpenedPluginReading) => void }>) {
    return <CheckSourceGroup title={plugin} testID={`${TEST_ID}.readings`}>
        {readings.map(reading => {
            const { action: { pluginId, localId }, machineId } = reading.choice;
            return <CheckSourceRow key={`${machineId}/${localId}`} testID={`${TEST_ID}.reading.${pluginId}/${localId}.${machineId}`} title={reading.title} icon="chart-line"
                subtitle={reading.computer} onPress={() => onOpen(reading)} />;
        })}
    </CheckSourceGroup>;
}

/** Of what the number is read: one question after the other, each with the choices that the plugin lists for it. */
export function CheckPluginReadingStep({ opened, lifetime, setChrome, onBack, onPick }: Readonly<{
    opened: OpenedPluginReading;
    lifetime: ServerAccountScopeLifetime;
    onBack: () => void;
    onPick: (selection: PluginReadingSelection) => void;
}> & Pick<CustomModalInjectedProps, 'setChrome'>) {
    const [chosen, setChosen] = React.useState<readonly Chosen[]>([]);
    const draftInput = React.useMemo(() => chosen.reduce<Readonly<Record<string, unknown>>>((draft, { path, value }) => writeInputPath(draft, path, value), {}), [chosen]);
    const options = useCheckPluginReadingOptions({ choice: opened.choice, projection: opened.projection, lifetime, draftInput });
    const back = React.useCallback(() => { if (chosen.length === 0) onBack(); else setChosen(chosen.slice(0, -1)); }, [chosen, onBack]);
    return <CheckPluginReadingChoices key={options.field?.path ?? ''} {...options} question={options.field?.title ?? opened.title} about={chosen.at(-1)?.label ?? opened.computer}
        setChrome={setChrome} onBack={back} onChoose={({ value, label }) => {
            if (!options.field) return;
            const { path } = options.field;
            const source = opened.choice.select(writeInputPath(draftInput, path, value) as Parameters<PluginCheckReadingChoice['select']>[0]);
            if (source) onPick({ source, name: shorten(label) });
            else setChosen([...chosen, { path, label, value }]);
        }} />;
}

/** One question with its list, and the way back to the one before. */
export function CheckPluginReadingChoices(props: Pick<ReadingOptions, 'state' | 'retry' | 'loadMore'> & Pick<CustomModalInjectedProps, 'setChrome'> & Readonly<{
    question: string;
    /** What was chosen before, or the computer that reads it. */
    about: string;
    onBack: () => void;
    onChoose: (option: Readonly<{ value: JsonValue; label: string }>) => void;
}>) {
    const { state, question, about, onBack, setChrome } = props;
    const [query, setQuery] = React.useState('');
    React.useEffect(() => {
        setChrome?.({ kind: 'card', header: 'question', screenKey: `reading:${question}`, title: question, subtitle: about, subtitleLines: 1,
            back: { onPress: onBack, testID: `${TEST_ID}.step-back` }, footer: <ModalCardFooterActions /> });
    }, [about, onBack, question, setChrome]);
    const wanted = query.trim().toLocaleLowerCase();
    const choices = state?.options ?? [];
    const shown = choices.map(option => ({ ...option, label: oneLine(option.label) })).filter(({ label, description }) => `${label}\n${description ?? ''}`.toLocaleLowerCase().includes(wanted));
    if (state?.status === 'loading') return <SkeletonRows rows={3} testID={`${TEST_ID}.options-loading`} />;
    if (state?.status === 'failed') return <HappierBodyEdgeContext.Provider value><ActionInputOptionsNotice state={state} retry={props.retry} /></HappierBodyEdgeContext.Provider>;
    const more = state?.nextCursor === undefined ? null : state.errorCode && !state.loadingMore
        ? <HappierBodyEdgeContext.Provider value><ActionInputOptionsNotice state={state} retry={props.loadMore} /></HappierBodyEdgeContext.Provider>
        : <TextLinkButton testID={`${TEST_ID}.more`} size="body" label={t(state.loadingMore ? 'common.loading' : 'common.loadMore')} disabled={state.loadingMore} onPress={() => props.loadMore?.()} />;
    if (choices.length === 0) return <>
        <HappierBodyEdgeContext.Provider value><SurfaceStateCard testID={`${TEST_ID}.options-empty`} kind="empty" size="line" title={t('widgetAdd.noChoices')} /></HappierBodyEdgeContext.Provider>
        {more}
    </>;
    return <>
        <CompactSearchField testID={`${TEST_ID}.step-search`} value={query} onChangeText={setQuery} placeholder={t('common.search')} />
        {shown.length > 0 ? <CheckSourceGroup testID={`${TEST_ID}.options`}>
            {shown.map(option => <CheckSourceRow key={JSON.stringify(option.value)} testID={`${TEST_ID}.option.${option.label}`} title={option.label} titleLines={1} icon="chart-line"
                subtitle={option.description ?? undefined} onPress={() => props.onChoose(option)} />)}
        </CheckSourceGroup> : <HappierBodyEdgeContext.Provider value><SurfaceStateCard testID={`${TEST_ID}.options-no-match`} kind="empty" size="line"
            title={t(`${n}.pickNone`, { query: query.trim() })} /></HappierBodyEdgeContext.Provider>}
        {more}
    </>;
}
