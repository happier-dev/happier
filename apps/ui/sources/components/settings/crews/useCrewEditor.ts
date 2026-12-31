import * as React from 'react';
import type { ArtifactTeamOwner } from '@/components/artifacts/owner/useArtifactOwnerChoices';
import type { ArtifactRevisionV1 } from '@happier-dev/protocol/artifacts/artifactRevisionV1';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import { CrewArtifactV1Schema, type CrewArtifactV1, type CrewRowV1 } from '@happier-dev/protocol/sessions';

import type { LaunchProfileSaveRefusal } from '@/components/profiles/edit/useSaveLaunchProfile';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { projectCrewBranchDraft, projectCrewRows, toggleCrewRowAs, updateCrewRow } from './crewRows';
import { readCrewCreation, type CrewEditorActions, type CrewActionFailure, type CrewDetail } from './crewEditorActions';
import type { PreparedPortableCrewDraft } from './preparePortableCrewDraft';

/** Why a change was not saved; one that saves a Preset first carries that Preset's own refusal. */
export type CrewSaveFailure = CrewActionFailure & Readonly<{ presetRefusal?: LaunchProfileSaveRefusal }>;
type PreparedRow = Readonly<{ ok: true; apply: (row: CrewRowV1) => CrewRowV1 }> | CrewSaveFailure;
type Change = (crew: CrewArtifactV1) => CrewArtifactV1;
type Location = string;
type Saved = Readonly<{ crewId: string; revision: ArtifactRevisionV1 }>
    & Pick<CrewDetail, 'access' | 'owner' | 'ownerDisplayName' | 'canManageGrants' | 'canDelete' | 'storeCopy'>;
/** An unsaved copy also carries what is saved with it and the listing it came from. */
export type CrewEditorInitial = Readonly<{ crew: CrewArtifactV1; saved: Saved | null }>
    & Partial<Pick<PreparedPortableCrewDraft, 'save' | 'roles' | 'presets' | 'storeCopy'>>;
type Refusal = Readonly<{ result: CrewSaveFailure; change?: Change }>;

const isNewerRevision = (next: ArtifactRevisionV1, current: ArtifactRevisionV1) => next.headerVersion >= current.headerVersion
    && next.bodyVersion >= current.bodyVersion && next.headerVersion + next.bodyVersion > current.headerVersion + current.bodyVersion;

export function useCrewEditor(
    initial: CrewEditorInitial,
    api: Pick<CrewEditorActions, 'create' | 'get' | 'update' | 'remove'>,
    onCreated: (crewId: string) => void,
    onClose: () => void,
    prepareCreate?: (crew: CrewArtifactV1, owner: ArtifactTeamOwner) => Promise<CrewArtifactV1 | null>,
) {
    const [current, setCurrent] = React.useState(initial);
    const acknowledged = React.useRef(initial);
    const [refusals, setRefusals] = React.useState<ReadonlyMap<Location, Refusal>>(() => new Map());
    const [reloaded, setReloaded] = React.useState<{ location: Location; serial: number }>();
    const [pending, setPending] = React.useState<Location | null>(null);
    const queue = React.useRef(Promise.resolve());
    const active = React.useRef(true);
    const created = React.useRef(false);
    React.useEffect(() => {
        active.current = true;
        return () => { active.current = false; };
    }, []);

    function accept(value: CrewEditorInitial) {
        acknowledged.current = value;
        if (active.current) setCurrent(value);
    }

    // The Crew was saved elsewhere while it is open here: show that revision, unless something here is being saved or
    // was refused. What is being typed stays in its own field, and says so when it is saved.
    React.useEffect(() => {
        const own = acknowledged.current.saved;
        if (pending === null && refusals.size === 0 && initial.saved && own && isNewerRevision(initial.saved.revision, own.revision)) accept(initial);
    }, [initial, pending, refusals]);

    function showRefusal(location: Location, failure: Refusal | null) {
        if (!active.current) return;
        setRefusals(previous => {
            if (failure === null && !previous.has(location)) return previous;
            const next = new Map(previous);
            if (failure) next.set(location, failure);
            else next.delete(location);
            return next;
        });
    }

    function enqueue(location: Location, operation: () => Promise<CrewSaveFailure | null | void>): Promise<CrewSaveFailure | null> {
        const run = queue.current.then(async () => {
            if (!active.current) return null;
            setPending(location);
            showRefusal(location, null);
            try {
                return await operation() ?? null;
            } catch (error) {
                if (active.current) {
                    const code = error instanceof Error && 'code' in error && typeof error.code === 'string'
                        ? error.code : undefined;
                    const result = { ok: false as const, ...normalizeActionExecutorThrownError(error, undefined, code) };
                    showRefusal(location, { result });
                    return result;
                }
                return null;
            } finally {
                if (active.current) setPending(null);
            }
        });
        queue.current = run.then(() => undefined);
        return run;
    }

    async function update(location: Location, base: CrewEditorInitial, change: Change): Promise<CrewActionFailure | null> {
        const draft = change(base.crew);
        if (draft === base.crew) return null;
        if (!base.saved) {
            accept({ ...base, crew: draft });
            return null;
        }
        // Only this committed gesture is based on the last acknowledgement. A refused
        // change never rides along on a later save of a different field or row.
        const candidate = CrewArtifactV1Schema.safeParse(draft);
        if (!candidate.success) {
            const result = { ok: false as const, error: 'invalid_parameters', errorCode: 'invalid_parameters' };
            showRefusal(location, { result });
            return result;
        }
        const result = await api.update(base.saved.crewId, base.saved.revision, candidate.data);
        if (!result.ok) {
            showRefusal(location, { result, change });
            return result;
        }
        accept({ crew: candidate.data, saved: { ...base.saved, ...result.value } });
        return null;
    }

    /**
     * `unchanged` says whether the text the person started from is still what the Crew holds. If someone else changed it
     * meanwhile, theirs stays and the person chooses.
     */
    const commit = useEventCallback((location: Location, change: Change, unchanged?: (crew: CrewArtifactV1) => boolean) =>
        enqueue(location, async () => {
            const base = acknowledged.current;
            if (unchanged && !unchanged(base.crew) && change(base.crew) !== base.crew) {
                const result = { ok: false as const, error: 'version_mismatch', errorCode: 'version_mismatch' };
                showRefusal(location, { result, change });
                return result;
            }
            return update(location, base, change);
        }));
    const retry = useEventCallback((location: Location) => {
        const change = refusals.get(location)?.change;
        if (change) void commit(location, change);
    });
    const toggleRowAs = useEventCallback((rowId: string) => commit(rowId, current => toggleCrewRowAs(current, rowId)));

    const create = useEventCallback((owner?: ArtifactTeamOwner) => enqueue('identity', async () => {
        const base = acknowledged.current;
        if (base.saved || created.current) return;
        const candidate = CrewArtifactV1Schema.safeParse(base.crew);
        if (!candidate.success) {
            showRefusal('identity', { result: { ok: false, error: 'invalid_parameters', errorCode: 'invalid_parameters' } });
            return;
        }
        const body = !base.save && owner && prepareCreate ? await prepareCreate(candidate.data, owner) : candidate.data;
        if (!body || !active.current) return;
        const result = base.save ? readCrewCreation(await base.save(body, owner))
            : owner ? await api.create(body, owner) : await api.create(body);
        if (!result.ok) {
            showRefusal('identity', { result });
            return;
        }
        created.current = true;
        const { crewId } = result.value;
        try {
            if (owner) {
                const detail = await api.get(crewId);
                if (detail.ok) {
                    const { crew, ...saved } = detail.value;
                    accept({ crew, saved });
                }
            } else {
                accept({ crew: body, saved: { ...result.value, access: 'owner' } });
            }
        } finally {
            if (active.current) onCreated(crewId);
        }
    }));

    const prepareRow = useEventCallback((rowId: string, prepare: (row: CrewRowV1) => Promise<PreparedRow>) =>
        enqueue(rowId, async () => {
            const base = acknowledged.current;
            const row = projectCrewRows(base.crew).byId.get(rowId)?.row;
            if (!row) return;
            const prepared = await prepare(row);
            if (!prepared.ok) { showRefusal(rowId, { result: prepared }); return prepared; }
            return update(rowId, base, current => updateCrewRow(current, rowId, prepared.apply));
        }));

    const saveBranch = useEventCallback((rowId: string) => enqueue(rowId, async () => {
        const base = acknowledged.current;
        if (!base.saved) return;
        const row = projectCrewRows(base.crew).byId.get(rowId)?.row;
        const crewName = row?.label ?? row?.roleId;
        const branch = crewName ? projectCrewBranchDraft(base.crew, rowId, crewName) : null;
        if (!branch?.members.length) return;
        const owner = base.saved.owner;
        const body = CrewArtifactV1Schema.parse(branch);
        const result = owner?.kind === 'team' ? await api.create(body, owner) : await api.create(body);
        if (!result.ok) {
            showRefusal(rowId, { result });
            return;
        }
        const { crewId } = result.value;
        await update(rowId, base, current => {
            const updated = updateCrewRow(current, rowId, member => ({
                ...member, setup: { kind: 'crew', crewId, crewName: branch.name },
            }));
            if (updated === current) return current;
            // Keep the original row's position and replace only its acknowledged branch.
            const descendants = new Set(branch.members.map(member => member.rowId));
            return { ...updated, members: updated.members.filter(member => !descendants.has(member.rowId)) };
        });
    }));

    const remove = useEventCallback(() => enqueue('identity', async () => {
        const { saved } = acknowledged.current;
        if (!saved) return;
        const result = await api.remove(saved.crewId, saved.revision);
        if (!result.ok) showRefusal('identity', { result });
        else if (active.current) onClose();
    }));

    const resolveConflict = useEventCallback((location: Location, useMine: boolean) => {
        const refusal = refusals.get(location);
        if (!refusal) return Promise.resolve();
        return enqueue(location, async () => {
            const { saved } = acknowledged.current;
            if (!saved) return;
            const result = await api.get(saved.crewId);
            if (!result.ok) { showRefusal(location, { result, change: refusal.change }); return; }
            const { crew, ...revision } = result.value;
            const theirs = { crew, saved: revision };
            accept(theirs);
            if (useMine && refusal.change) await update(location, theirs, refusal.change);
            if (!useMine && active.current) setReloaded(previous => ({ location, serial: (previous?.serial ?? 0) + 1 }));
        });
    });

    return { current, pending, refusals, reloaded, commit, retry, toggleRowAs, create, prepareRow, saveBranch, remove, resolveConflict };
}
export type CrewEditorModel = ReturnType<typeof useCrewEditor>;
