import * as React from 'react';
import { projectProjectListV1 } from '@happier-dev/protocol/workspaces';
import { workspaceAddressFromRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { isManagedWorkspaceRefV2, type WorkspaceAddressV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';

import { openProjectScriptPicker } from '@/components/projects/projectSetup/ProjectScriptPicker';
import { readProjectManifestInEffect } from '@/components/projects/projectSetup/projectEffectiveDefinition';
import { projectScriptRowKey, useProjectScriptRun } from '@/components/projects/projectSetup/projectScriptRuns';
import { projectDefinitionInspectionKey, useProjectDefinitionInspection } from '@/components/projects/projectSetup/useProjectDefinitionInspection';
import { readReportingScripts, readScriptRunReading, useProjectScriptReading } from '@/components/projects/projectSetup/useProjectScriptReading';
import { usePresentedProjectPicker } from '@/components/projects/useProjectPickerOptions';
import { describeScriptReadingProblem, SessionGoalScriptReadingLine } from '@/components/sessions/workState/SessionGoalScriptConditions';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeBindings, type ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { useProjectOrganizations, useWorkspaceRefs } from '@/sync/domains/state/storage';
import { useServerScopedMachineLabel } from '@/sync/store/hooks';
import { t } from '@/text';
import { formatRelativeTime } from '@/utils/time/formatShortRelativeTime';

import { formatCheckNumber } from './checkFormat';
import { CheckSourceGroup, CheckSourceRow } from './CheckSourceRows';
import type { ScriptCheckSource } from './scriptCheck';
import type { ScriptCheckReading } from './ScriptCheckSheet';

const n = 'projects.deployments.monitoring.metric' as const;

type Checkout = Readonly<{ key: string; workspace: WorkspaceAddressV1; project: string }>;
type ReportingScript = Readonly<{ key: string; checkout: Checkout; name: string }>;

/** Each Project of this Account once per computer; its other working copies declare the same scripts. */
function useCheckouts(serverId: string): readonly Checkout[] {
    const { projects } = usePresentedProjectPicker(true);
    const workspaceRefs = useWorkspaceRefs();
    const organizations = useProjectOrganizations();
    return React.useMemo(() => {
        const names = new Map(projects.map(({ projectKey, label }) => [projectKey, label]));
        const seen = new Set<string>();
        return projectProjectListV1({ serverId, workspaceRefs: workspaceRefs ?? [], organizations, listing: 'listed',
            normalizeServerId: resolveServerProfileScopeIdForIdentifier }).items.flatMap(({ ref, project }): Checkout[] => {
            if (isManagedWorkspaceRefV2(ref)) return [];
            const place = JSON.stringify([project.projectKey, ref.machineId]);
            if (seen.has(place)) return [];
            seen.add(place);
            const workspace = workspaceAddressFromRefV1(ref);
            return [{ key: projectDefinitionInspectionKey(workspace), workspace, project: names.get(project.projectKey) ?? project.projectKey }];
        });
    }, [serverId, projects, workspaceRefs, organizations]);
}

/** Reads which scripts one checkout declares. A computer that can't be reached offers none. */
function CheckoutScripts(props: Readonly<{ checkout: Checkout; binding: ServerCredentialAccountScopeBinding | null;
    onScripts: (key: string, names: readonly string[]) => void }>) {
    const { checkout, binding, onScripts } = props;
    const { read } = useProjectDefinitionInspection(checkout.workspace, binding);
    const value = read && 'value' in read ? read.value : null;
    const names = React.useMemo(() => value ? readReportingScripts(readProjectManifestInEffect(value)) : [], [value]);
    React.useEffect(() => { onScripts(checkout.key, names); }, [checkout.key, names, onScripts]);
    return null;
}

/** The numbers that a project's scripts report. Listing them runs nothing; only the chosen script runs, once. */
export function CheckScriptRows(props: Readonly<{
    lifetime: ServerAccountScopeLifetime;
    /** What the person searches for, in lower case. */
    wanted: string;
    onCount: (shown: number) => void;
    onPick: (source: ScriptCheckSource, once: ScriptCheckReading) => void;
}>) {
    const { wanted, onCount } = props;
    const { serverId } = props.lifetime.scope;
    const homes = React.useMemo(() => [serverId], [serverId]);
    const binding = useServerCredentialAccountScopeBindings(homes).get(serverId) ?? null;
    const checkouts = useCheckouts(serverId);
    const [declared, setDeclared] = React.useState<ReadonlyMap<string, readonly string[]>>(() => new Map());
    const onScripts = React.useCallback((key: string, names: readonly string[]) => setDeclared(previous => {
        const before = previous.get(key) ?? [];
        return before.length === names.length && before.every((name, index) => name === names[index]) ? previous : new Map(previous).set(key, names);
    }), []);
    const [chosen, choose] = React.useState<string | null>(null);
    const shown = checkouts.flatMap(checkout => (declared.get(checkout.key) ?? []).map((name): ReportingScript => (
        { key: projectScriptRowKey(checkout.workspace, name), checkout, name })))
        .filter(({ name, checkout }) => `${name}\n${checkout.project}`.toLocaleLowerCase().includes(wanted));
    React.useEffect(() => { onCount(shown.length); }, [onCount, shown.length]);
    return <>
        {checkouts.map(checkout => <CheckoutScripts key={checkout.key} checkout={checkout} binding={binding} onScripts={onScripts} />)}
        {shown.length > 0 ? <CheckSourceGroup title={t(`${n}.pickScripts`)} testID="check-number.scripts">
            {shown.map(script => <ScriptRow key={script.key} script={script} binding={binding} chosen={chosen === script.key}
                onChoose={() => choose(script.key)} onPick={props.onPick} />)}
        </CheckSourceGroup> : null}
    </>;
}

type ScriptRowProps = Readonly<{ script: ReportingScript; binding: ServerCredentialAccountScopeBinding | null; chosen: boolean; onChoose: () => void }
    & Pick<React.ComponentProps<typeof CheckScriptRows>, 'onPick'>>;

function ScriptRow({ script, binding, chosen, onChoose, onPick }: ScriptRowProps) {
    const { name, checkout: { workspace, project } } = script;
    const computer = useServerScopedMachineLabel(workspace.serverId, workspace.machineId) ?? t('viewChecks.thisComputer');
    const run = useProjectScriptRun(workspace, { kind: 'named', name }, binding?.accountId ?? null, binding);
    const found = readScriptRunReading(run);
    const at = run?.snapshot.settledAt;
    return <CheckScriptItem name={name} project={project} computer={computer} last={found?.kind === 'value' && at ? { value: found.value, unit: found.unit, at } : null}
        below={chosen ? <ChosenScript script={script} binding={binding} onPick={onPick} /> : null} onPress={onChoose} />;
}

/** One script: where it runs, and what it last reported. */
export function CheckScriptItem({ name, project, computer, last, below, onPress }: Readonly<{ name: string; project: string; computer: string;
    last: Readonly<{ value: number; unit: string; at: number }> | null; below?: React.ReactNode; onPress: () => void }>) {
    const place = t(`${n}.pickScriptOn`, { project, computer });
    return <CheckSourceRow testID={`check-number.script.${name}`} title={name} icon="terminal"
        subtitle={last ? `${place}. ${t(`${n}.pickScriptRead`, { when: formatRelativeTime(last.at, Date.now()) })}` : place}
        value={last ? `${formatCheckNumber(last.value)} ${last.unit}` : undefined} below={below} onPress={onPress} />;
}

/** Runs the chosen script once and goes on with the number it reported, or says what stands in the way. */
function ChosenScript({ script, binding, onPick }: Pick<ScriptRowProps, 'script' | 'binding' | 'onPick'>) {
    const { workspace } = script.checkout;
    const { name } = script;
    const reading = useProjectScriptReading({ workspace, name, binding });
    const { found, reads, ready, runId, needsPerson } = reading;
    // The number of an earlier run isn't the one asked for now.
    const before = React.useRef<Readonly<{ runId: string | null }> | null>(null);
    const start = () => {
        before.current = { runId: reads ? null : runId };
        reading.read();
    };
    const startOnce = React.useEffectEvent(() => { if (ready && before.current === null) start(); });
    React.useEffect(() => startOnce(), [ready]);
    const fresh = before.current !== null && !reads && runId !== before.current.runId;
    const goOn = React.useEffectEvent(() => {
        if (found?.kind !== 'value') return;
        const { measure, unit, subject } = found;
        onPick({ workspace, name, expectedReading: { measure, unit, subject } }, { reading: found, at: reading.settledAt ?? Date.now() });
    });
    React.useEffect(() => { if (fresh) goOn(); }, [fresh]);
    const problem = reading.refused || fresh ? describeScriptReadingProblem(reading) ?? (found?.kind === 'series' ? t('goalControl.conditions.readingFailed') : undefined) : undefined;
    return <SessionGoalScriptReadingLine disabled={!ready} onRead={start} onOpenScripts={() => openProjectScriptPicker(workspace)}
        state={needsPerson ? { kind: 'needsPerson' } : problem ? { kind: 'problem', reason: problem } : { kind: 'reading' }} />;
}
