import * as React from 'react';
import type { PluginUiSelectActionInputRequestV1, PluginUiSelectActionInputResultV1 } from '@happier-dev/protocol/plugins/ui';

import { resolveAgentExecutionTargetForBackendTarget } from '@/agents/backendCatalog/resolveAgentExecutionTargetForBackendTarget';
import { AgentCatalogIdentityIcon } from '@/agents/presentation/AgentCatalogIdentityIcon';
import { CrewMark } from '@/agents/presentation/CrewMark';
import { usePluginUiPeopleDirectory } from '@/components/plugins/surfaces/usePluginUiPeopleDirectory';
import { useRoleCatalog } from '@/components/roles/catalog/useRoleCatalog';
import { useRoleEngineCatalog } from '@/components/roles/catalog/useRoleEnginePresentation';
import { crewMarkAgentIds, useCrewMarkIds } from '@/components/settings/crews/crewMarks';
import { useCrewCollection, useScopedCrewActions } from '@/components/settings/crews/useCrewCollection';
import { ICON_SIZE } from '@/components/ui/icons/Icon';
import type { PopoverAnchor } from '@/components/ui/popover';
import { SELECTION_LIST_MODAL_MAX_HEIGHT, type SelectionListOption } from '@/components/ui/selectionList';
import { Modal } from '@/modal';
import { createDeferredOnce } from '@/modal/async/createDeferredOnce';
import { createAnchoredPickerChrome } from '@/modal/components/card/anchoredSheetChrome';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useHomeAiLaunchProfileCatalog } from '@/sync/store/useAiLaunchProfiles';
import { t } from '@/text';

import { ContextualStartComposerBody, useContextualStartComposer, type ContextualStartAdmissibleSet, type ContextualStartSource } from './ContextualStartComposer';

type TaskPeople = Pick<Extract<PluginUiSelectActionInputRequestV1, { people: unknown }>, 'people' | 'includeAccountPeople'>;
type TaskParticipantResult = Extract<PluginUiSelectActionInputResultV1, { kind: 'taskParticipant' }>;
type TaskParticipantSettlement = TaskParticipantResult | Extract<PluginUiSelectActionInputResultV1, { kind: 'cancelled' }>;

const admissible: ContextualStartAdmissibleSet = { who: ['crew', 'newAgent', 'person'], machine: 'fixed', folder: 'fixed' };
const selectedIds = new Set<string>();

function TaskParticipantPickerBody({ accountLifetime, people, includeAccountPeople, choose }: TaskPeople & Readonly<{
    accountLifetime: ServerAccountScopeLifetime;
    choose(choice: TaskParticipantResult['choice']): void;
}>) {
    const { scope } = accountLifetime;
    const { serverId } = scope;
    const [query, setQuery] = React.useState('');
    const current = accountLifetime.isCurrent();
    const directory = usePluginUiPeopleDirectory({ scope, enabled: current && includeAccountPeople === true, query });
    const { api, ready } = useScopedCrewActions(accountLifetime, current);
    const { items, cursor, failure, pending, more, refresh } = useCrewCollection(api, ready);
    const roles = useRoleCatalog(serverId, accountLifetime);
    const presets = useHomeAiLaunchProfileCatalog(scope);
    const markId = useCrewMarkIds(roles.entries, presets.profiles);
    const { entries } = useRoleEngineCatalog(serverId, scope);
    const crewOptions = React.useMemo(() => items.filter(crew => crew.startable).map((crew): SelectionListOption => ({
        id: 'crew:' + crew.crewId,
        testID: 'task-participant-crew:' + crew.crewId,
        label: crew.name,
        icon: <CrewMark icon={crew.icon} agentIds={crewMarkAgentIds(crew, markId)} size={ICON_SIZE.sm} />,
        searchText: crew.description,
        onSelect: () => choose({ kind: 'crew', crewId: crew.crewId, label: crew.name }),
    })), [choose, items, markId]);
    const agentOptions = React.useMemo(() => entries.flatMap((entry): SelectionListOption[] => {
        const agentTarget = resolveAgentExecutionTargetForBackendTarget({ backendTarget: entry.backendTarget });
        if (!agentTarget) return [];
        return [{
            id: `agent:${entry.backendTargetKey}`, testID: `task-participant-agent:${entry.backendTargetKey}`, label: entry.title, subtitle: entry.subtitle ?? undefined,
            icon: <AgentCatalogIdentityIcon entry={entry.agentCatalogEntry} machineId={null} serverId={serverId}
                current={accountLifetime.isCurrent()} size={ICON_SIZE.sm} />,
            onSelect: () => choose({ kind: 'agent', agentTarget, label: entry.title }),
        }];
    }), [accountLifetime, choose, entries, serverId]);
    const peopleOptions = React.useMemo(() => {
        const toOption = (id: string, label: string, subtitle?: string): SelectionListOption => ({
            id: 'person:' + id, testID: 'task-participant-person:' + id, label, subtitle,
            onSelect: () => choose({ kind: 'person', id, label }),
        });
        if (!includeAccountPeople) return people.map(({ id, label }) => toOption(id, label));
        const options = directory.people.map(person => person.accountId === scope.accountId
            ? toOption(person.accountId, t('shareSheet.you'), person.name)
            : toOption(person.accountId, person.name, person.handle));
        if (directory.status === 'failed') {
            options.push({ id: 'people:retry', label: t('common.retry'), command: true, onSelect: directory.retry });
        } else if (directory.continuation) {
            options.push({ id: 'people:more', label: directory.continuation.label, command: true,
                disabled: directory.continuation.loading, onSelect: directory.continuation.load });
        } else if (directory.status === 'loading') {
            options.push({ id: 'people:loading', label: t('common.loading'), command: true, disabled: true });
        }
        return options;
    }, [choose, directory, includeAccountPeople, people, scope.accountId]);
    const crewState: SelectionListOption | undefined = failure ? {
        id: 'crews:retry', label: t('common.retry'), subtitle: t('crews.loadFailed'), onSelect: cursor ? more : refresh,
    } : cursor ? {
        id: 'crews:more', label: t(pending ? 'common.loading' : 'crews.more'), disabled: pending, onSelect: more,
    } : pending && ready ? { id: 'crews:loading', label: t('common.loading'), disabled: true } : undefined;
    const sections: ContextualStartSource['sections'] = [
        { category: 'crew', section: { id: 'task-crews', kind: 'static', title: t('crews.title'),
            options: crewState ? [...crewOptions, crewState] : crewOptions } },
        { category: 'newAgent', section: { id: 'task-agents', kind: 'static', title: t('agentInput.chipPicker.agentsTitle'), options: agentOptions } },
        { category: 'person', section: { id: 'task-people', kind: 'static',
            title: t('session.collaboration.discussion.controls.whoFilterPeople'), options: peopleOptions,
            whileSearching: includeAccountPeople ? 'keep' : undefined } },
        { category: 'person', section: { id: 'task-none', kind: 'static', options: [
            { id: 'who:none', testID: 'task-participant-none', command: true, label: t('session.collaboration.discussion.controls.taskParticipantNone'),
                onSelect: () => choose(null) },
        ] } },
    ];
    const model = useContextualStartComposer({
        enabled: current, sections, selectedIds, where: null,
        search: { value: query, onChange: setQuery, placeholder: t('session.collaboration.discussion.controls.taskParticipantSearch') },
    }, admissible);
    return <ContextualStartComposerBody model={model} choice="single" expandChoices whoListMaxHeight={SELECTION_LIST_MODAL_MAX_HEIGHT}
        whoLabel={t('session.collaboration.discussion.controls.taskParticipantTitle')} />;
}

/** Opens only the shared Who list. Task creation and start remain with their Action owners. */
export function presentTaskParticipantSelection(accountLifetime: ServerAccountScopeLifetime, { people, includeAccountPeople }: TaskPeople, anchor?: PopoverAnchor) {
    const deferred = createDeferredOnce<TaskParticipantSettlement>();
    let modalId = '';
    let closed = false;
    const settle = (result: TaskParticipantSettlement) => {
        if (closed) return;
        closed = true;
        deferred.resolve(result);
        if (modalId) Modal.hide(modalId);
    };
    const close = () => settle({ kind: 'cancelled' });
    modalId = Modal.show({
        component: TaskParticipantPickerBody,
        props: { accountLifetime, people, includeAccountPeople, choose: choice => settle({ kind: 'taskParticipant', choice }) },
        chrome: createAnchoredPickerChrome({ anchor, testID: 'task-participant-picker' }),
        onRequestClose: close,
        onHostUnmount: close,
        closeOnBackdrop: true,
    });
    if (!modalId) close();
    else if (closed) Modal.hide(modalId);
    return { result: deferred.promise, close };
}
