import { isFolderFileArrivedEventRefV1 } from '@happier-dev/protocol/plugins/events/machineServiceObservationV1';
import type { IconName } from '@/components/ui/icons/Icon';

import { formatTriggerSummary, readSessionLifecycleKind, type SessionLifecycleKind, type TriggerSummarySource } from './formatTriggerSummary';

/**
 * The event a trigger waits for, as the session Triggers section groups it (07 S16 owner-approved
 * presentation, item 2): a glyph and a legible label per group. Two triggers share a group exactly
 * when they read the same summary, so "Every day at 09:00" collects every daily 09:00 trigger.
 */
export type TriggerEventGroup = Readonly<{
    id: string;
    glyph: IconName;
    title: string;
}>;

/** I4-W §Handoff glyphs: turn end, session start and archive; the attention event uses the hand. */
export const TRIGGER_LIFECYCLE_GLYPHS = {
    turnStarts: 'play-circle',
    turnEnds: 'arrows-clockwise',
    needsYou: 'hand',
    sessionStarts: 'chat-circle',
    sessionArchived: 'archive',
    contextNearLimit: 'speedometer',
    usageLimitOrAuthFailed: 'warning-circle',
    sessionIdle: 'hourglass',
    costThresholdReached: 'currency-dollar',
    sessionPrUpdated: 'git-pull-request',
    turnCommitted: 'git-commit',
    turnTestsFailed: 'warning',
    planProposed: 'list-checks',
} as const satisfies Record<SessionLifecycleKind, IconName>;

/** The relation glyph of an Action trigger: before (into the Action) and after (out of it); every trigger list draws it. */
export const ACTION_PHASE_GLYPHS = { before: 'sign-in', after: 'sign-out' } as const satisfies Record<'before' | 'after', IconName>;

export function resolvePluginTriggerGlyph(eventRef: Readonly<{ pluginId: string; localId: string }>): IconName | undefined {
    return isFolderFileArrivedEventRefV1(eventRef) ? 'folder-open' : undefined;
}

export function resolveTriggerEventGroup(trigger: TriggerSummarySource, title = formatTriggerSummary(trigger)): TriggerEventGroup {
    switch (trigger.kind) {
        case 'action':
            if (!('phase' in trigger)) return { id: 'action:consent', glyph: 'play', title };
            return { id: `action:${JSON.stringify([trigger.phase, trigger.actionIds, trigger.mode, trigger.onFailure])}`,
                glyph: ACTION_PHASE_GLYPHS[trigger.phase], title };
        case 'sessionLifecycle': {
            const kind = readSessionLifecycleKind(trigger.events);
            return { id: `lifecycle:${kind}`, glyph: TRIGGER_LIFECYCLE_GLYPHS[kind], title };
        }
        case 'schedule':
            return { id: `schedule:${title}`, glyph: 'clock', title };
        case 'pluginEvent':
            return { id: `event:${trigger.eventRef.localId}:${title}`, glyph: resolvePluginTriggerGlyph(trigger.eventRef) ?? 'puzzle-piece', title };
        case 'runLifecycle':
            return { id: `run:${trigger.condition}`, glyph: trigger.condition === 'needs_attention' ? 'hand' : 'arrows-clockwise', title };
        case 'prComment':
        case 'ciFailed':
            return { id: `event:${trigger.kind}:${title}`, glyph: trigger.kind === 'prComment' ? 'git-pull-request' : 'lightning', title };
    }
}
