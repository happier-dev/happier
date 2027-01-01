import * as React from 'react';
import type { EffectiveActionInputField } from '@happier-dev/protocol/actions/actionInputHintsRuntime';
import { REPORTS_BOARD_DIGEST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';

import { useAppShellPluginUiProjectionModel } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { useArtifactTitleProjections } from '@/components/artifacts/useArtifactTitleProjections';
import { useWorkBoard, useWorkBoardReadState, useWorkBoardSummaries } from '@/components/boards/model/useWorkBoards';
import { ActionInputFields, formatActionInputFieldChoice, type ActionFieldOption } from '@/components/sessions/actions/ActionInputFields';
import type { InputFieldOptionsState } from '@/components/sessions/actions/inputFieldOptionsStore';
import type { ResolveSessionActionFieldOptions } from '@/components/sessions/actions/sessionActionFieldOptions';
import { readWidgetViewTitle, useWidgetViewTitles, widgetDescriptorWithViewTitle } from '@/components/widgets/frame/widgetFrameTitle';
import { useWidgetInstanceDescriptors } from '@/components/widgets/surface/useWidgetInstanceDescriptor';
import { readWidgetDescriptor, resolveWidgetInstanceTitle } from '@/components/widgets/widgetCatalog';
import { usePluginLocalizedTextResolver } from '@/sync/domains/plugins/ui/i18n';
import { useActiveServerAccountScope } from '@/sync/store/hooks';
import { t } from '@/text';

import { readBoardDigestWidgetIds } from './boardDigestRecord';

/** The digest Action's inputs that hold ids: a person reads and chooses them by name. */
export type BoardDigestNamedInput = 'boardId' | 'widgets';

export function readBoardDigestNamedInput(actionId: string | null, path: string): BoardDigestNamedInput | null {
    return actionId === REPORTS_BOARD_DIGEST_ACTION_ID_V1 && (path === 'boardId' || path === 'widgets') ? path : null;
}

/**
 * An input no person sets here: the Workflow already says which computer sends the digest, a price question sends
 * nothing, and the admitted sources are the Run's own record.
 */
export function isBoardDigestCallerInput(actionId: string | null, path: string, value: unknown): boolean {
    return actionId === REPORTS_BOARD_DIGEST_ACTION_ID_V1
        && (path === 'admittedSources' || ((path === 'machineId' || path === 'pricing') && value === undefined));
}

/** The choice each of them is, in the board's words. */
export function boardDigestInputField(name: BoardDigestNamedInput): EffectiveActionInputField {
    return name === 'boardId'
        ? { path: 'boardId', title: t('widgetFrame.surfaceBoard'), widget: 'select', visible: true, required: true, disabled: false }
        : { path: 'widgets', title: t('boards.widgets.group'), widget: 'multiselect', visible: true, required: false, disabled: false,
            unsetLabel: t('boards.digest.allWidgets') };
}

type DigestInput = Readonly<Record<string, unknown>>;

function readBoardId(input: DigestInput): string | null {
    return typeof input.boardId === 'string' && input.boardId.trim() !== '' ? input.boardId.trim() : null;
}

function useBoardDigestChoices(input: DigestInput): ResolveSessionActionFieldOptions {
    const boardId = readBoardId(input);
    const boards = useWorkBoardSummaries();
    const board = useWorkBoard(boardId);
    const { status, retry } = useWorkBoardReadState(boardId ?? undefined);
    const scope = useActiveServerAccountScope();
    const instances = React.useMemo(() => board?.widgets?.map(placement => placement.instance) ?? [], [board?.widgets]);
    const pluginUi = useAppShellPluginUiProjectionModel();
    const localize = usePluginLocalizedTextResolver({ projection: pluginUi });
    const candidates = React.useMemo(() => instances.flatMap(instance => readWidgetDescriptor(pluginUi, instance.definition, localize) ?? []),
        [pluginUi, instances, localize]);
    // A saved widget is named by its own header, which only its Board has read so far.
    const savedWidgetIds = React.useMemo(() => instances.flatMap(({ definition }) => definition.kind === 'artifact' ? [definition.artifactId] : []), [instances]);
    useArtifactTitleProjections(scope, savedWidgetIds);
    const descriptors = useWidgetInstanceDescriptors(scope, instances, candidates);
    const viewTitles = useWidgetViewTitles(instances, scope);
    const chosen = readBoardDigestWidgetIds(input.widgets);
    const boardOptions: readonly ActionFieldOption[] = boards.map(({ id, name }) => ({ value: id, label: name }));
    const widgetOptions: readonly ActionFieldOption[] = board === null ? [] : [
        ...(board.widgets ?? []).map((placement, index) => ({ value: placement.ref.instanceId,
            label: resolveWidgetInstanceTitle(placement.instance, widgetDescriptorWithViewTitle(descriptors[index], readWidgetViewTitle(placement.instance, viewTitles))) })),
        ...chosen.filter(id => !board.widgets?.some(placement => placement.ref.instanceId === id))
            .map(id => ({ value: id, label: t('boards.digest.removedTitle') })),
    ];
    const optionsOf = (path: string | undefined) => path === 'boardId' ? boardOptions : widgetOptions;
    const settled = (path: string | undefined): boolean => path === 'boardId' ? boardId === null || boards.some(({ id }) => id === boardId) : board !== null || boardId === null;
    return Object.assign((field: Parameters<ResolveSessionActionFieldOptions>[0]) => optionsOf(field.path), {
        state: (field: Parameters<ResolveSessionActionFieldOptions>[0]): InputFieldOptionsState => ({ options: optionsOf(field.path),
            status: settled(field.path) || status === 'ready' ? 'ready' : status === 'error' ? 'failed' : 'loading' }),
        retry: () => { void retry(); },
    });
}

/** What a saved id says at rest: the Board, or the chosen widgets, by name. */
export function BoardDigestInputText({ name, input }: Readonly<{ name: BoardDigestNamedInput; input: DigestInput }>) {
    const resolve = useBoardDigestChoices(input);
    const value = name === 'widgets' ? readBoardDigestWidgetIds(input.widgets) : input.boardId;
    return <>{formatActionInputFieldChoice(boardDigestInputField(name), value, resolve) ?? t('common.unavailable')}</>;
}

/** The pickers for those inputs, in any host of the Action's fields. */
export function BoardDigestInputFields(props: Readonly<{
    names: readonly BoardDigestNamedInput[];
    input: DigestInput;
    editable: boolean;
    frame?: React.ComponentProps<typeof ActionInputFields>['frame'];
    onPatch: (patch: Record<string, unknown>) => void;
    testID: (name: string) => string;
}>) {
    const { input } = props;
    const resolve = useBoardDigestChoices(input);
    return (
        <ActionInputFields
            fields={props.names.map(boardDigestInputField)}
            input={{ boardId: input.boardId, widgets: input.widgets === undefined ? undefined : readBoardDigestWidgetIds(input.widgets) }}
            editable={props.editable}
            {...(props.frame === undefined ? {} : { frame: props.frame })}
            resolveFieldOptions={resolve}
            resolveFieldTestID={field => props.testID(field.path)}
            onPatch={patch => {
                // Another Board has other widgets: its digest starts with all of them.
                if ('boardId' in patch) props.onPatch(patch.boardId === input.boardId ? patch : { boardId: patch.boardId, widgets: undefined });
                else props.onPatch({ widgets: writeWidgets(input.widgets, patch.widgets) });
            }}
        />
    );
}

/** A widget that stays keeps the fields left out of it; none chosen sends every widget. */
function writeWidgets(before: unknown, ids: unknown): readonly unknown[] | undefined {
    if (!Array.isArray(ids) || ids.length === 0) return undefined;
    const kept = Array.isArray(before) ? before : [];
    return ids.map(widgetId => kept.find(entry => entry?.widgetId === widgetId) ?? { widgetId });
}
