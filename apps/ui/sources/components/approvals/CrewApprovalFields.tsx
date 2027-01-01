import * as React from 'react';
import { shallow } from 'zustand/shallow';
import { CrewActionInputSchemasV1, readCrewRowChangesV1, type CrewArtifactV1, type CrewRowV1, type CrewUpdateChangeV1 } from '@happier-dev/protocol/sessions';

import { useRoleCatalog } from '@/components/roles/catalog/useRoleCatalog';
import { useRoleEnginePresentation } from '@/components/roles/catalog/useRoleEnginePresentation';
import { crewRowChangeFacts, crewRowChangeLabel, crewRowTitle } from '@/components/settings/crews/crewRowPresentation';
import { useCrewDetail, useScopedCrewActions } from '@/components/settings/crews/useCrewCollection';
import { t } from '@/text';

import type { ApprovalFieldsPresentation, ApprovalFieldsRequest } from './ActionApprovalFieldsCard';
import { describeActionResultFields } from './approvalFieldValues';

type Row = ApprovalFieldsPresentation['rows'][number];
type Entries = NonNullable<Extract<Row, { kind: 'value' }>['entries']>;

const NO_ROWS: ReadonlyMap<string, CrewRowV1> = new Map();
const rowsOf = (crew: CrewArtifactV1) => new Map((crew.lead ? [crew.lead, ...crew.members] : crew.members).map(row => [row.rowId, row]));

export function isCrewWrite(actionId: string | undefined): boolean {
    return actionId === 'crews.create' || actionId === 'crews.update';
}

/** A Crew write reads as its members: new, changed (with what it replaces) or removed. The saved document stays in Technical details. */
export function CrewApprovalFields(props: Readonly<{
    request: ApprovalFieldsRequest;
    presentation: ApprovalFieldsPresentation;
    serverId: string | null;
    children: (presentation: ApprovalFieldsPresentation) => React.ReactNode;
}>) {
    const { actionId, actionArgs, status } = props.request;
    const write = React.useMemo(() => {
        const update = actionId === 'crews.update' ? CrewActionInputSchemasV1['crews.update'].safeParse(actionArgs).data : undefined;
        const crew = update?.crew ?? CrewActionInputSchemasV1['crews.create'].safeParse(actionArgs).data?.crew;
        return crew ? { crew, crewId: update?.crewId ?? null, expectedRevision: update?.expectedRevision ?? null, editedRowIds: update?.editedRowIds ?? [] } : null;
    }, [actionArgs, actionId]);
    // Once decided, the saved Crew already holds the change: the request then reads as the members it wrote.
    const compares = write?.crewId != null && (status === undefined || status === 'open');
    const { api, ready } = useScopedCrewActions(props.serverId ?? undefined, compares);
    const { result } = useCrewDetail(api, compares ? write.crewId : null, compares && ready);
    const catalog = useRoleCatalog(props.serverId ?? undefined);
    const presentEngine = useRoleEnginePresentation(props.serverId ?? undefined);
    const saved = result?.ok ? result.value.crew : null;
    const changedBasis = compares && result?.ok && !shallow(result.value.revision, write.expectedRevision);
    const loading = compares && result === null;
    const presentation = React.useMemo((): ApprovalFieldsPresentation => {
        if (!write) return props.presentation;
        const { crew } = write;
        const titleOf = (row: CrewRowV1) => crewRowTitle(row, catalog.entries.find(entry => entry.roleId === row.roleId), catalog.status);
        // A row whose Session edits this saves reads as the Crew page names it; its id waits in Technical details.
        const nameEditedRows = (presentation: ApprovalFieldsPresentation): ApprovalFieldsPresentation => {
            const known = new Map([...(result?.ok ? rowsOf(result.value.crew) : NO_ROWS), ...rowsOf(crew)]);
            return { ...presentation, rows: presentation.rows.flatMap((row): Row[] => row.kind !== 'value' || row.path !== 'editedRowIds' ? [row]
                : [{ kind: 'value', path: 'editedRowIds.names', title: row.title, value: write.editedRowIds.map(rowId => {
                    const edited = known.get(rowId);
                    return edited ? titleOf(edited) : t('common.unavailable');
                }).join(', ') }, { ...row, technical: true as const }]) };
        };
        if (changedBasis) return nameEditedRows(props.presentation);
        const changes = readCrewRowChangesV1(saved ? rowsOf(saved) : NO_ROWS, rowsOf(crew));
        const rows: Row[] = loading ? [{ kind: 'value', path: 'crew.reading', title: t('crews.crew'), value: t('common.loading') }]
            : [...describeText('crew.name', t('crews.name'), crew.name, saved?.name),
                ...describeText('crew.description', t('crews.description'), crew.description, saved?.description),
                ...changes.flatMap(change => describeMember(change, titleOf,
                    crewRowChangeFacts(change, titleOf, { previous: saved, next: crew }, presentEngine)))];
        // Nothing a person reads differs (an icon, the order): the request's own fields then stay in view.
        if (rows.length === 0) return nameEditedRows(props.presentation);
        return { ...props.presentation, rows: [...props.presentation.rows.map(row => row.kind === 'value'
            && ['crew', 'expectedRevision', 'editedRowIds'].includes(row.path) ? { ...row, technical: true as const } : row), ...rows] };
    }, [catalog.entries, catalog.status, changedBasis, loading, presentEngine, props.presentation, result, saved, write]);
    return props.children(presentation);
}

function describeText(path: string, title: string, now: string | undefined, before: string | undefined): readonly Row[] {
    if ((now ?? '') === (before ?? '')) return [];
    const none = t('common.none');
    return [{ kind: 'value', path, title, value: before ? t('crews.changeWas', { now: now || none, was: before }) : now ?? '' }];
}

function describeMember(change: CrewUpdateChangeV1, titleOf: (row: CrewRowV1) => string,
    facts: readonly string[]): readonly Row[] {
    const path = `crew.member.${change.rowId}`;
    const title = titleOf(change.kind === 'removed' ? change.previous : change.row);
    const setup = change.kind !== 'removed' && change.row.setup?.kind === 'custom' ? change.row.setup.setup : null;
    // A Custom agent has no page of its own to open, so what it may do and with which account reads here in full.
    const entries = setup ? (describeActionResultFields({ result: setup })?.rows ?? []).flatMap((row): Entries => row.kind !== 'value' ? [] : [
        { label: row.title, value: row.entries ? null : row.value, depth: 0,
            ...(row.reference ? { reference: row.reference } : {}), ...(row.technical ? { technical: true as const } : {}) },
        ...(row.entries ?? []).map(entry => ({ ...entry, depth: entry.depth + 1, ...(row.technical ? { technical: true as const } : {}) })),
    ]) : [];
    return [{ kind: 'value', path, title, value: crewRowChangeLabel(change), ...(facts.length > 0 ? { note: facts.join('\n') } : {}) },
        ...(entries.some(entry => !entry.technical) ? [{ kind: 'value' as const, path: `${path}.setup`,
            title: `${title} · ${t('crews.customAgent')}`, value: '', entries }] : [])];
}
