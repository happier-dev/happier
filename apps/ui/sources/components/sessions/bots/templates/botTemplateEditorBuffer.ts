import type { BotTemplateDraftV1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { TranslationKeyNoParams } from '@/text';
import type { BotTemplateDraftTeamPresentation } from '@/sync/ops/actions/botTemplateActionDeps';
import { encodeBase64 } from '@/encryption/base64';

const sharedUtf8Encoder = new TextEncoder();
import type { McpServerCatalogEntryTransportV1 } from '@happier-dev/protocol/mcp/servers/settingsV1';
import type { CurrentUiContextCommandInvocation } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';

export type BotTemplateRevision = Readonly<{ headerVersion: number; bodyVersion: number }>;
/** Unconfirmed authoring inputs travel with the pane/page buffer, never the saved template. */
export type BotTemplateNeedAuthoring = Readonly<{
    open: boolean;
    kind: keyof Pick<BotTemplateDraftV1['content']['needs'], 'software' | 'connectedAccounts' | 'mcpServers'>;
    name: string;
    purpose: string;
    skipConsequence: string;
    selection: string | null;
    transport: McpServerCatalogEntryTransportV1;
    endpoint: string;
    args: string;
    envNames: string;
    headerNames: string;
}>;
export const emptyNeedAuthoring: BotTemplateNeedAuthoring = { open: false, kind: 'software', name: '', purpose: '',
    skipConsequence: '', selection: null, transport: 'stdio', endpoint: '', args: '', envNames: '', headerNames: '' };
export type BotTemplateEditorSnapshot = Readonly<{
    draft: BotTemplateDraftV1;
    team?: BotTemplateDraftTeamPresentation;
    revision: BotTemplateRevision;
    status: 'saved' | 'unsaved' | 'saving' | 'failed' | 'conflict';
    errorCode?: string;
    releaseOptions: Readonly<{ version?: string; changelog: string }>;
    needAuthoring: BotTemplateNeedAuthoring;
}>;
export type BotTemplateSave = (input: Readonly<{ draft: BotTemplateDraftV1; revision: BotTemplateRevision }>,
    invocation?: CurrentUiContextCommandInvocation) => Promise<
    Readonly<{ ok: true; revision: BotTemplateRevision }> | Readonly<{ ok: false; code: string }>>;

type Opening = Pick<BotTemplateEditorSnapshot, 'draft' | 'revision' | 'team'>;

const sameDraftValue = (left: unknown, right: unknown) =>
    sameStrictJsonValue(left, right, { omitUndefinedObjectMembers: true });

function mergeDraftRevision(base: BotTemplateDraftV1, local: BotTemplateDraftV1, other: BotTemplateDraftV1) {
    const changedSections = new Set<TranslationKeyNoParams>();
    const take = <T>(before: T, mine: T, theirs: T): T => sameDraftValue(before, mine) ? theirs : mine;
    const field = <T>(read: (draft: BotTemplateDraftV1) => T, label?: TranslationKeyNoParams): T => {
        const before = read(base);
        const theirs = read(other);
        if (label && !sameDraftValue(before, theirs)) changedSections.add(label);
        return take(before, read(local), theirs);
    };

    function list<T extends { key: string }>(read: (draft: BotTemplateDraftV1) => T[], label: TranslationKeyNoParams): T[];
    function list<T extends { key: string }>(read: (draft: BotTemplateDraftV1) => T[] | undefined, label: TranslationKeyNoParams): T[] | undefined;
    function list<T extends { key: string }>(read: (draft: BotTemplateDraftV1) => T[] | undefined, label: TranslationKeyNoParams) {
        const before = read(base);
        const mine = read(local);
        const theirs = read(other);
        if (sameDraftValue(before, theirs)) return mine;
        changedSections.add(label);
        if (sameDraftValue(before, mine)) return theirs;

        const indexByKey = (items: T[] | undefined) => new Map(items?.map(item => [item.key, item] as const));
        const baseItems = indexByKey(before);
        const localItems = indexByKey(mine);
        const otherItems = indexByKey(theirs);
        const merged: T[] = [];
        for (const key of new Set([...localItems.keys(), ...otherItems.keys()])) {
            const item = take(baseItems.get(key), localItems.get(key), otherItems.get(key));
            if (item !== undefined) merged.push(item);
        }
        return merged;
    }

    const presetRest = ({ content }: BotTemplateDraftV1) => {
        const { toolCalls: _toolCalls, ...preset } = content.startsAs.preset;
        return preset;
    };
    const roleRest = ({ content }: BotTemplateDraftV1) => {
        const { instructions: _instructions, engine: _engine, ...role } = content.startsAs.role;
        return role;
    };
    const draft: BotTemplateDraftV1 = {
        ...other,
        sourceSessionRef: field(draft => draft.sourceSessionRef),
        releaseArtifactId: field(draft => draft.releaseArtifactId),
        content: {
            ...other.content,
            identity: {
                name: field(draft => draft.content.identity.name, 'common.name'),
                description: field(draft => draft.content.identity.description, 'botTemplates.description'),
                face: field(draft => draft.content.identity.face, 'settingsSession.sessionList.identityDisplayAvatarTitle'),
                madeFromName: field(draft => draft.content.identity.madeFromName),
            },
            pet: field(draft => draft.content.pet, 'bots.face.pet'),
            startsAs: {
                preset: { ...field(presetRest, 'botTemplates.startsAs'),
                    toolCalls: field(draft => draft.content.startsAs.preset.toolCalls, 'session.toolCallActions.title') },
                role: { ...field(roleRest, 'botTemplates.role'),
                    instructions: field(draft => draft.content.startsAs.role.instructions, 'botTemplates.instructions'),
                    engine: field(draft => draft.content.startsAs.role.engine, 'botTemplates.agentAndModel') },
                skills: list(draft => draft.content.startsAs.skills, 'capabilities.session.sheet.title'),
            },
            needs: {
                software: list(draft => draft.content.needs.software, 'botTemplateRecipient.needs'),
                connectedAccounts: list(draft => draft.content.needs.connectedAccounts, 'botTemplateRecipient.needs'),
                mcpServers: list(draft => draft.content.needs.mcpServers, 'botTemplateRecipient.needs'),
                channels: list(draft => draft.content.needs.channels, 'botTemplateRecipient.conversations'),
            },
            memoryRules: list(draft => draft.content.memoryRules, 'botTemplates.fromMemory'),
            pausedWorkflows: list(draft => draft.content.pausedWorkflows, 'botTemplateRecipient.suggestedAutomations'),
            workedExample: field(draft => draft.content.workedExample, 'botTemplateRecipient.workedExample'),
            firstTask: field(draft => draft.content.firstTask, 'botTemplates.firstTask'),
        },
        candidates: {
            roleSourceId: field(draft => draft.candidates.roleSourceId, 'botTemplates.role'),
            skills: list(draft => draft.candidates.skills, 'capabilities.session.sheet.title'),
            memoryRules: list(draft => draft.candidates.memoryRules, 'botTemplates.fromMemory'),
        },
    };
    return { draft, changedSections };
}

export function createBotTemplateEditorBuffer(opening: Opening) {
    let snapshot: BotTemplateEditorSnapshot = { ...opening, status: 'saved', releaseOptions: { changelog: '' }, needAuthoring: emptyNeedAuthoring };
    let savedDraft = opening.draft;
    let pending: Promise<void> | null = null;
    const listeners = new Set<() => void>();
    const publish = (next: BotTemplateEditorSnapshot) => {
        snapshot = next;
        for (const listener of listeners) listener();
    };
    const edit = (change: (draft: BotTemplateDraftV1) => BotTemplateDraftV1) => {
        const draft = change(snapshot.draft);
        if (draft === snapshot.draft) return;
        publish({ ...snapshot, draft, status: snapshot.status === 'saving' ? 'saving'
            : snapshot.status === 'conflict' ? 'conflict' : 'unsaved' });
    };
    return {
        getSnapshot: () => snapshot,
        subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
        /** External redrafts replace only clean saved content; dirty text keeps its original CAS. */
        reconcile: (opening: Opening) => {
            if (opening.team && (opening.team.canEdit !== snapshot.team?.canEdit
                || opening.team.canDelete !== snapshot.team?.canDelete || opening.team.name !== snapshot.team?.name)) {
                publish({ ...snapshot, team: opening.team });
            }
            if (snapshot.status !== 'saved' || opening.revision.headerVersion < snapshot.revision.headerVersion
                || opening.revision.bodyVersion < snapshot.revision.bodyVersion
                || (opening.revision.headerVersion === snapshot.revision.headerVersion
                    && opening.revision.bodyVersion === snapshot.revision.bodyVersion)) return;
            savedDraft = opening.draft;
            publish({ ...snapshot, ...opening, errorCode: undefined });
        },
        editRelease: (releaseOptions: BotTemplateEditorSnapshot['releaseOptions']) => publish({ ...snapshot, releaseOptions }),
        editNeedAuthoring: (change: Partial<BotTemplateNeedAuthoring>) => publish({ ...snapshot, needAuthoring: { ...snapshot.needAuthoring, ...change } }),
        resetNeedAuthoring: () => publish({ ...snapshot, needAuthoring: emptyNeedAuthoring }),
        edit,
        selectMemory: (key: string, selected: boolean) => edit(draft => ({ ...draft, candidates: { ...draft.candidates,
            memoryRules: draft.candidates.memoryRules.map(item => item.key === key && item.selected !== selected ? { ...item, selected } : item) } })),
        selectSkill: (key: string, selection: BotTemplateDraftV1['candidates']['skills'][number]['selection']) => edit(draft => ({ ...draft,
            candidates: { ...draft.candidates, skills: draft.candidates.skills.map(item => item.key === key && item.selection !== selection
                ? { ...item, selection, ...(selection === 'general_copy' && !item.generalCopy
                    ? { generalCopy: { title: item.title, entries: item.entries } } : {}) } : item) } })),
        editSkillFile: (key: string, path: string, text: string) => edit(draft => ({ ...draft, candidates: { ...draft.candidates,
            skills: draft.candidates.skills.map(item => item.key === key && item.selection === 'general_copy' && item.generalCopy
                ? { ...item, generalCopy: { ...item.generalCopy, entries: item.generalCopy.entries.map(file => file.path === path && file.contentKind === 'utf8'
                    ? { ...file, contentBase64: encodeBase64(sharedUtf8Encoder.encode(text)) } : file) } } : item) } })),
        reviewRevision: (other: BotTemplateDraftV1) => mergeDraftRevision(savedDraft, snapshot.draft, other).changedSections,
        useRevision: ({ draft: other, revision }: Pick<Opening, 'draft' | 'revision'>) => {
            const { draft } = mergeDraftRevision(savedDraft, snapshot.draft, other);
            const clean = sameDraftValue(draft, other);
            savedDraft = other;
            publish({ ...snapshot, draft: clean ? other : draft, revision,
                status: clean ? 'saved' : 'unsaved', errorCode: undefined });
        },
        commit: function commit(save: BotTemplateSave): Promise<void> {
            if (pending) {
                const requestedDraft = snapshot.draft;
                return pending.then(() => {
                    if (requestedDraft !== savedDraft && snapshot.status === 'unsaved') return commit(save);
                });
            }
            if (snapshot.draft === savedDraft || snapshot.status === 'conflict') return Promise.resolve();
            const captured = { draft: snapshot.draft, revision: snapshot.revision };
            publish({ ...snapshot, status: 'saving', errorCode: undefined });
            pending = (async () => {
                try {
                    const result = await save(captured);
                    if (result.ok) {
                        savedDraft = captured.draft;
                        publish({ ...snapshot, draft: snapshot.draft, revision: result.revision,
                            status: snapshot.draft === captured.draft ? 'saved' : 'unsaved' });
                    } else {
                        publish({ ...snapshot, status: result.code === 'version_mismatch' ? 'conflict' : 'failed', errorCode: result.code });
                    }
                } catch {
                    publish({ ...snapshot, status: 'failed', errorCode: 'network_error' });
                } finally { pending = null; }
            })();
            return pending;
        },
    };
}

export type BotTemplateEditorBuffer = ReturnType<typeof createBotTemplateEditorBuffer>;
