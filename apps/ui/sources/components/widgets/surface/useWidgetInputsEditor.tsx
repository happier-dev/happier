import * as React from 'react';
import type { View } from 'react-native';
import { proposeWidgetInputDefaultBindingsV1, type WidgetInputBindingsV1, type WidgetInstanceV1, type WidgetSurfaceRefV1 } from '@happier-dev/protocol/widgets';
import { readPluginWidgetHeaderInputV2 } from '@happier-dev/protocol/plugins/contributions/ui/v2';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { Dropdown } from '@happier-dev/plugin-ui/components';

import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { WidgetSetupPopover } from '@/components/widgets/add/WidgetSetupPopover';
import type { WidgetSetupDraft, WidgetSetupSubmitResult } from '@/components/widgets/add/widgetSetupModel';
import { WidgetGroupChildInputRepairContext } from '@/components/widgets/group/WidgetGroupChildInputRepairContext';
import type { WidgetCandidate } from '@/components/widgets/widgetCatalog';
import { getSessionName } from '@/utils/sessions/sessionUtils';
import type { Session } from '@/sync/domains/state/storageTypes';
import type { WidgetInputRepairOutcome } from '@/sync/domains/widgets/widgetBinding';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { readSessionWidgetProvidedContext } from './sessionWidgetContext';

import { useWidgetInstanceBindingLabel } from './useWidgetInstanceBindingLabel';
import { WidgetSetupPreview } from './WidgetSetupPreview';
import {
    buildWidgetCandidateSetup,
    isConfigurableWidgetCandidate,
    widgetProvidedContext,
    type WidgetSurfaceContext,
} from './widgetSurfaceSetup';

const UNBOUND: Pick<WidgetInstanceV1, 'bindings'> = Object.freeze({ bindings: {} });

/**
 * A Session Board or Companion as a qualified widget surface, and what it fills on its own: its
 * Session, as "This session". Absent when the viewer's Account is on another server than the Session.
 */
export function useSessionWidgetSurface(input: Readonly<{
    owner: 'sessionBoard' | 'companion';
    serverId: string | null | undefined;
    sessionId: string;
    session?: Session | null;
}>): Readonly<{ scope: WidgetSurfaceRefV1 | null; context: WidgetSurfaceContext }> {
    const account = useActiveServerAccountScope();
    const { owner, serverId, sessionId, session } = input;
    const label = session && serverId ? getSessionName(session, serverId) : sessionId;
    const scope = React.useMemo<WidgetSurfaceRefV1 | null>(() => (
        account && serverId && account.serverId === serverId
            ? { serverId, accountId: account.accountId, owner: { kind: owner, sessionId } }
            : null
    ), [account, owner, serverId, sessionId]);
    const provided = React.useMemo(() => serverId ? readSessionWidgetProvidedContext({ serverId, sessionId, session }) : {}, [serverId, sessionId, session]);
    const machine = provided.machine?.[0];
    const context = React.useMemo<WidgetSurfaceContext>(() => (serverId
        ? { session: { ref: { serverId, sessionId }, label }, slots: {
            machine: { label: t('machines.widgets.followsSessionMachine'), value: machine
                ? { value: machine, label: t('machines.widgets.followsSessionMachine') } : null },
        } }
        : {}), [label, serverId, sessionId, machine]);
    return React.useMemo(() => ({ scope, context }), [context, scope]);
}

/**
 * Edit inputs and in-card repair for one placed copy (lab `dashboards` dbind E/Ep, dagent ST), on any
 * surface: the ⋯ menu's entry repeats the current binding, and both it and the card's repair line
 * open the same step as Set up, anchored to the ⋯. Saving changes only this copy, through the
 * surface's own write (`setInputs`); its definition and the other copies stay as they are.
 *
 * Nothing is offered for a widget without inputs, or where this viewer cannot change the copy.
 */
export function useWidgetInputsEditor(input: Readonly<{
    /** The placed copy; `null` while the item is not a configured widget (nothing is offered). */
    instance: WidgetInstanceV1 | null;
    candidate: WidgetCandidate | null | undefined;
    scope: WidgetSurfaceRefV1 | null;
    admittedViewer?: ServerAccountScope;
    context: WidgetSurfaceContext;
    /** Shared surfaces bind connections per viewer; personal ones keep what the person chose. */
    audience: 'personal' | 'shared';
    /** The value this copy's card gets: another person can write its content. */
    othersCanWrite?: boolean;
    /** The surface's canonical inputs write for this copy; absent when it cannot be changed here. */
    setInputs?: (bindings: WidgetInputBindingsV1, paths?: string[]) => Promise<WidgetSetupSubmitResult>;
    /** This surface supports editing only the paths changed in its setup step. */
    patchInputs?: true;
    testID: string;
}>): Readonly<{
    anchorRef: React.RefObject<View | null>;
    editInputs: Readonly<{ onPress: (event?: unknown, callerContext?: ActionExecutorContext) => void; binding: string | null }> | undefined;
    /** The card's repair opens the same step, at the input it names. */
    onRepairInputs: ((outcome?: WidgetInputRepairOutcome) => void) | undefined;
    popover: React.ReactElement | null;
    headerChoice: React.ReactElement | null;
}> {
    const anchorRef = React.useRef<View | null>(null);
    const [open, setOpen] = React.useState<Readonly<{ callerContext?: ActionExecutorContext }> | null>(null);
    // The input a repair named, opened ready to choose (lab ST "repair in place").
    const [focusPath, setFocusPath] = React.useState<string | null>(null);
    const binding = useWidgetInstanceBindingLabel(input.instance ?? UNBOUND, input.candidate, input.context);
    const candidate = input.candidate;
    const editable = input.instance !== null && candidate != null && isConfigurableWidgetCandidate(candidate)
        && input.setInputs !== undefined && input.scope !== null;
    const commands = useCurrentUiContextLocalCommands(editable ? [
        { key: 'open', title: `${t('widgetAdd.editInputs')}: ${candidate.title}`, invoke: (value: unknown, callerContext?: ActionExecutorContext) => {
            setFocusPath(typeof value === 'string' ? value : null); setOpen({ callerContext });
        } },
        ...(open ? [{ key: 'close', title: `${t('common.close')}: ${candidate.title}`, invoke: () => setOpen(null) }] : []),
    ] : [], { unbound: 'local' });
    const close = React.useCallback(() => { void commands.invoke('close'); }, [commands]);
    const show = React.useCallback((_event?: unknown, callerContext?: ActionExecutorContext) => {
        void commands.invoke('open', undefined, callerContext);
    }, [commands]);
    const repair = React.useCallback((outcome?: WidgetInputRepairOutcome) => {
        void commands.invoke('open', outcome?.field?.path);
    }, [commands]);
    const editInputs = React.useMemo(() => (editable ? { onPress: show, binding } : undefined), [binding, editable, show]);

    const { instance, scope, admittedViewer, context, audience, setInputs, testID, patchInputs, othersCanWrite } = input;
    const groupRepair = React.useContext(WidgetGroupChildInputRepairContext);
    React.useEffect(() => {
        if (!editable || !groupRepair || groupRepair.childId !== instance?.id) return;
        groupRepair.consume();
        void commands.invoke('open', groupRepair.fieldPath);
    }, [commands, editable, groupRepair, instance?.id]);
    const buildSetup = React.useCallback(() => ({ ...buildWidgetCandidateSetup({
        candidate: candidate!,
        context,
        audience,
        mode: { kind: 'edit', instance: instance! },
        scope,
        submit: (draft) => patchInputs && draft.changedPaths?.length === 0
            ? Promise.resolve({ ok: true })
            : setInputs!(draft.bindings, patchInputs ? draft.changedPaths : undefined),
        ...(scope ? {
            renderPreview: ({ draft }: Readonly<{ draft: WidgetSetupDraft }>) => (
                <WidgetSetupPreview
                    scope={scope}
                    admittedViewer={admittedViewer}
                    providedContext={widgetProvidedContext(context)}
                    projectContext={context.projectContext}
                    candidate={candidate!}
                    draft={draft}
                    othersCanWrite={othersCanWrite}
                    networkOverride={instance!.networkOverride}
                    testID={`${testID}.editInputs.preview`}
                />
            ),
        } : {}),
    }), includeChangedPaths: patchInputs }), [admittedViewer, audience, candidate, context, instance, othersCanWrite, patchInputs, scope, setInputs, testID]);

    const sessionId = scope && (scope.owner.kind === 'sessionBoard' || scope.owner.kind === 'companion') ? scope.owner.sessionId : null;
    const popover = editable && open ? (
        <WidgetSetupPopover
            open
            anchorRef={anchorRef}
            setup={buildSetup}
            callerContext={open.callerContext}
            onRequestClose={close}
            serverId={scope!.serverId}
            {...(sessionId ? { sessionId } : {})}
            {...(focusPath ? { focusPath } : {})}
            testID={`${testID}.editInputs`}
        />
    ) : null;
    const headerPath = editable && patchInputs ? candidate.headerInputPath : undefined;
    const headerChoice = React.useMemo(() => headerPath && candidate && instance && setInputs
        ? <CorePluginUiPresentationScope inherit>
            <WidgetHeaderInputChoice candidate={candidate} instance={instance} path={headerPath} save={setInputs} testID={`${testID}.headerInput`} />
        </CorePluginUiPresentationScope>
        : null, [candidate, headerPath, instance, setInputs, testID]);
    return { anchorRef, editInputs, onRepairInputs: editable ? repair : undefined, popover, headerChoice };
}

function WidgetHeaderInputChoice(props: Readonly<{
    candidate: WidgetCandidate;
    instance: WidgetInstanceV1;
    path: string;
    save(bindings: WidgetInputBindingsV1, paths: string[]): Promise<WidgetSetupSubmitResult>;
    testID: string;
}>) {
    const [open, setOpen] = React.useState(false);
    const [refusal, setRefusal] = React.useState<Extract<WidgetSetupSubmitResult, { ok: false }> | null>(null);
    const field = readPluginWidgetHeaderInputV2(props.candidate.inputs, props.path);
    if (!field?.options?.length) return null;
    const binding = proposeWidgetInputDefaultBindingsV1(props.candidate, props.instance.bindings)[props.path];
    const options = field.options;
    const selected = binding?.kind === 'value' ? options.findIndex(option => sameStrictJsonValue(option.value, binding.value)) : -1;
    const chosen = options[selected];
    return <>
        <Dropdown open={open} onOpenChange={setOpen} trigger={chosen?.label ?? field.title} triggerDisclosure
            triggerAccessibilityLabel={chosen ? `${field.title}: ${chosen.label}` : field.title} testID={props.testID}
            items={options.map((option, index) => ({ id: String(index), label: option.label, disabled: option.disabled, kind: 'radio', radioGroupId: field.path }))}
            radioGroups={[{ id: field.path, accessibilityLabel: field.title, selectedId: chosen ? String(selected) : null }]}
            onSelect={id => {
                const option = options[Number(id)];
                if (!option || option.disabled || Number(id) === selected) return;
                void props.save({ [props.path]: { kind: 'value', value: option.value } }, [props.path])
                    .then(result => setRefusal(result.ok ? null : result));
            }} />
        {refusal && <SurfaceStateCard kind="error" size="line" title={refusal.message}
            testID={`${props.testID}.error`} accessibilitySemantics="alert" />}
    </>;
}
