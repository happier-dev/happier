import { z } from '../../zodRuntimePolicy.js';
import {
    CollectionArtifactPresentationSchema,
    CollectionLinesSchema,
    CollectionPluginDetailPreferencesSchema,
    CollectionSessionsGroupingSchema,
    CollectionTableCardPresentationSchema,
    CollectionWorkflowGroupingSchema,
    CollectionWorkflowRunGroupingSchema,
    SessionListIdentityDisplaySchema,
    SessionRowLayoutSchema,
    SESSION_ROW_LAYOUT_LANES,
    type AccountSettings,
    type SessionRowCustomLayout,
    type SessionRowLayout,
    type SessionRowLayoutPreset,
    type CollectionLines,
} from '../../account/settings/accountSettings.js';
import type { PortableAccountSettingBindingV1 } from './accountSettingBindings.js';

const WorkflowDisplayPatch = z.strictObject({
    kind: z.literal('workflow'),
    presentation: z.optional(CollectionTableCardPresentationSchema),
    groupBy: z.optional(CollectionWorkflowGroupingSchema),
    lines: z.optional(CollectionLinesSchema),
    details: z.optional(CollectionPluginDetailPreferencesSchema),
});
const ArtifactView = z.strictObject({ presentation: CollectionArtifactPresentationSchema });
const ArtifactDisplayPatch = z.strictObject({
    kind: z.literal('artifact'),
    ...ArtifactView.shape,
});
const ParticipantPickerDisplayPatch = z.strictObject({
    kind: z.literal('participantPicker'),
    presentation: CollectionTableCardPresentationSchema,
});
const SessionDisplayPatch = z.strictObject({
    kind: z.literal('sessionWork'),
    rowLayout: z.optional(SessionRowLayoutSchema),
    groupBy: z.optional(z.enum(['projects', 'recent_activity'])),
    mark: z.optional(SessionListIdentityDisplaySchema),
    words: z.optional(z.boolean()),
});
const WorkflowRunDisplayPatch = z.strictObject({
    kind: z.literal('workflowRun'),
    groupBy: z.optional(CollectionWorkflowRunGroupingSchema),
    lines: z.optional(CollectionLinesSchema),
    details: z.optional(CollectionPluginDetailPreferencesSchema),
});
const CollectionDisplayIntentSchema = z.discriminatedUnion('kind', [
    WorkflowDisplayPatch, ArtifactDisplayPatch, ParticipantPickerDisplayPatch, SessionDisplayPatch, WorkflowRunDisplayPatch,
    z.strictObject({ kind: z.literal('sessions'), groupBy: CollectionSessionsGroupingSchema }),
]);

type CollectionDisplaySettings = Pick<AccountSettings,
    'collectionDisplayPreferencesV1' | 'sessionListLayoutV1' | 'sessionListIdentityDisplay' | 'sessionListStatusWords'>;

const DEFAULT_SESSION_ROW_LAYOUT: SessionRowLayout = { preset: 'calm' };
const PRESETS = {
    compact: { top: ['title', 'spacer', 'progress', 'status'], middle: [], bottom: [],
        hidden: ['currentWork', 'project', 'machine', 'branch', 'engine', 'agents', 'pullRequest', 'changes', 'latestMessage', 'tags'], keepLines: false },
    calm: { top: ['title', 'status'], middle: ['currentWork', 'spacer', 'progress'], bottom: [],
        hidden: ['project', 'machine', 'branch', 'engine', 'agents', 'pullRequest', 'changes', 'latestMessage', 'tags'], keepLines: false },
    detailed: { top: ['title', 'status'], middle: ['currentWork', 'spacer', 'progress'], bottom: ['branch', 'spacer', 'pullRequest', 'changes'],
        hidden: ['project', 'machine', 'engine', 'agents', 'latestMessage', 'tags'], keepLines: false },
} satisfies Record<SessionRowLayoutPreset, SessionRowCustomLayout>;

export function readSessionRowLayout(preferences: CollectionDisplaySettings['collectionDisplayPreferencesV1']): SessionRowLayout {
    return preferences.sessionWork?.rowLayout ?? DEFAULT_SESSION_ROW_LAYOUT;
}

export function readSessionWorkDisplay(settings: CollectionDisplaySettings) {
    return {
        rowLayout: readSessionRowLayout(settings.collectionDisplayPreferencesV1),
        groupBy: settings.sessionListLayoutV1,
        mark: settings.sessionListIdentityDisplay,
        words: settings.sessionListStatusWords,
    };
}

export function resolveSessionRowLayout(value: SessionRowLayout): SessionRowCustomLayout {
    if (value.preset !== 'custom') return PRESETS[value.preset];
    if (!value.custom) return PRESETS.calm;
    const custom = value.custom;
    // Spacers are the person's own arrangement; only missing content slots come from the calm preset.
    const placed = new Set<string>([...SESSION_ROW_LAYOUT_LANES.flatMap(lane => custom[lane]), 'spacer']);
    return {
        ...custom,
        top: [...custom.top, ...PRESETS.calm.top.filter(slot => !placed.has(slot))],
        middle: [...custom.middle, ...PRESETS.calm.middle.filter(slot => !placed.has(slot))],
        hidden: [...custom.hidden, ...PRESETS.calm.hidden.filter(slot => !placed.has(slot))],
    };
}

export function readSessionRowLines(layout: SessionRowCustomLayout): CollectionLines {
    return layout.bottom.length > 0 ? 3 : layout.middle.length > 0 ? 2 : 1;
}

function changedDetails(current: Readonly<Record<string, boolean | undefined>> | undefined,
    patch: Readonly<Record<string, boolean | undefined>> | undefined): boolean {
    return Object.entries(patch ?? {}).some(([key, value]) => value !== undefined && current?.[key] !== value);
}

export function readSessionsCollectionGroupBy(settings: CollectionDisplaySettings) {
    return settings.collectionDisplayPreferencesV1.sessions?.groupBy ?? 'none';
}

function readCollectionDisplay(settings: CollectionDisplaySettings) {
    return {
        ...settings.collectionDisplayPreferencesV1,
        sessions: { groupBy: readSessionsCollectionGroupBy(settings) },
        sessionWork: readSessionWorkDisplay(settings),
    };
}

export const collectionDisplayStorageBinding: PortableAccountSettingBindingV1 = {
    scope: 'account',
    kind: 'owner',
    access: 'read_write',
    entryMutation: true,
    read: readCollectionDisplay,
    parse: value => {
        const result = CollectionDisplayIntentSchema.safeParse(value);
        return result.success ? { success: true, value: result.data } : { success: false };
    },
    mutate: (settings, value) => {
        const intent = value as z.infer<typeof CollectionDisplayIntentSchema>;
        if (intent.kind === 'sessionWork') {
            const { rowLayout, groupBy, mark, words } = intent;
            const delta: Partial<CollectionDisplaySettings> = {};
            if (groupBy !== undefined && groupBy !== settings.sessionListLayoutV1) delta.sessionListLayoutV1 = groupBy;
            if (mark !== undefined && mark !== settings.sessionListIdentityDisplay) delta.sessionListIdentityDisplay = mark;
            if (words !== undefined && words !== settings.sessionListStatusWords) delta.sessionListStatusWords = words;
            if (rowLayout) {
                const preferences = settings.collectionDisplayPreferencesV1;
                const current = readSessionRowLayout(preferences);
                const custom = rowLayout.custom ?? current.custom;
                if (rowLayout.preset !== current.preset || JSON.stringify(custom) !== JSON.stringify(current.custom)) {
                    delta.collectionDisplayPreferencesV1 = {
                        ...preferences,
                        sessionWork: { ...preferences.sessionWork, rowLayout: { ...rowLayout, ...(custom ? { custom } : {}) } },
                    };
                }
            }
            return delta;
        }
        const preferences = settings.collectionDisplayPreferencesV1;
        if (intent.kind === 'sessions') {
            if (intent.groupBy === readSessionsCollectionGroupBy(settings)) return {};
            return { collectionDisplayPreferencesV1: { ...preferences, sessions: { ...preferences.sessions, groupBy: intent.groupBy } } };
        }
        if (intent.kind === 'participantPicker') {
            const { presentation } = intent;
            if (presentation === preferences.participantPicker?.presentation) return {};
            return { collectionDisplayPreferencesV1: { ...preferences, participantPicker: { ...preferences.participantPicker, presentation } } };
        }
        if (intent.kind === 'artifact') {
            const { presentation } = intent;
            if (presentation === preferences.artifact?.presentation) return {};
            return { collectionDisplayPreferencesV1: { ...preferences, artifact: { ...preferences.artifact, presentation } } };
        }
        const { kind, details, lines, groupBy } = intent;
        const current = preferences[kind];
        const changed = changedDetails(current?.details, details);
        const changedPresentation = intent.kind === 'workflow' && intent.presentation !== undefined
            && intent.presentation !== preferences.workflow?.presentation;
        if (!changed && !changedPresentation && (lines === undefined || lines === current?.lines)
            && (groupBy === undefined || groupBy === current?.groupBy)) return {};
        const common = {
            ...(lines === undefined ? {} : { lines }),
            ...(changed ? { details: { ...current?.details, ...details } } : {}),
        };
        if (intent.kind === 'workflow') {
            const { presentation, groupBy } = intent;
            return { collectionDisplayPreferencesV1: { ...preferences, workflow: {
                ...preferences.workflow, ...common,
                ...(presentation === undefined ? {} : { presentation }),
                ...(groupBy === undefined ? {} : { groupBy }),
            } } };
        }
        return { collectionDisplayPreferencesV1: { ...preferences, workflowRun: {
            ...preferences.workflowRun, ...common,
            ...(intent.groupBy === undefined ? {} : { groupBy: intent.groupBy }),
        } } };
    },
};

/** Previously shipped Action address, backed by the same Account mutation as the view switch. */
export const artifactCollectionDisplayStorageBinding: typeof collectionDisplayStorageBinding = {
    ...collectionDisplayStorageBinding,
    read: settings => settings.collectionDisplayPreferencesV1.artifact,
    parse: value => {
        const result = ArtifactView.safeParse(value);
        return result.success ? { success: true, value: { kind: 'artifact', ...result.data } } : { success: false };
    },
};
