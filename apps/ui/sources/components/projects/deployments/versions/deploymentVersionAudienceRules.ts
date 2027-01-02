import { deploymentVersionVisitorSelectionEntryV1 } from '@happier-dev/protocol/deployments/telemetryAnalyticsV1';
import type { DeploymentVersionRuleV1 } from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { findLastIndex } from '../../../../utils/findLast';

import type { DeploymentVersionAudienceChange, DeploymentVersionAudienceView, DeploymentVersionView } from './deploymentVersionViews';
import { FLAG_PLACES, flagPlaceShare } from './flagPlaces';
import { goesOnByItself, type FlagGuards } from './flagGuards';
import { servedChangeId } from './servedChange';
import { TEST_DAY_MS } from './testPlan';

const audienceLinePercents = FLAG_PLACES.map(flagPlaceShare).filter(percent => percent > 0);

function sameAudienceIds(left: readonly { id: string }[], right: readonly { id: string }[]): boolean {
    const leftIds = new Set(left.map(({ id }) => id));
    const rightIds = new Set(right.map(({ id }) => id));
    return leftIds.size === rightIds.size && [...leftIds].every(id => rightIds.has(id));
}

export function visitorSelectionKey(selection: NonNullable<DeploymentVersionAudienceView['visitors']>[number]): string {
    return deploymentVersionVisitorSelectionEntryV1(selection).join(':');
}

function visitorAudienceKeys(audience: DeploymentVersionAudienceView) {
    return new Set(audience.visitors?.map(visitorSelectionKey));
}

type AudienceOperands = Pick<DeploymentVersionView, 'off' | 'audience'> & Partial<Pick<DeploymentVersionView, 'offFor'>>;

function restrictedAudiencePredicates(audience: DeploymentVersionAudienceView | null | undefined) {
    return audience?.restricted?.map(({ rule }) => {
        const { id, versionId: _versionId, kept: _kept, ...predicate } = rule;
        if (rule.kind !== 'share' || rule.percent === 100) return predicate;
        return { ...predicate, shareBucketId: rule.within?.shareBucketId ?? id };
    }) ?? [];
}

export function sameDeploymentVersionAudience(left: AudienceOperands, right: AudienceOperands): boolean {
    const leftVisitors = visitorAudienceKeys(left.audience), rightVisitors = visitorAudienceKeys(right.audience);
    return leftVisitors.size === rightVisitors.size && [...leftVisitors].every(key => rightVisitors.has(key))
        && sameStrictJsonValue(restrictedAudiencePredicates(left.audience), restrictedAudiencePredicates(right.audience))
        && sameStrictJsonValue(restrictedAudiencePredicates(left.offFor), restrictedAudiencePredicates(right.offFor))
        && left.off === right.off && left.audience.us === right.audience.us && left.audience.share === right.audience.share
        && sameAudienceIds(left.audience.people, right.audience.people) && sameAudienceIds(left.audience.groups, right.audience.groups);
}

export function planDeploymentVersionAudienceMove(
    version: Pick<DeploymentVersionView, 'serving' | 'steps'>,
    audience: DeploymentVersionAudienceView,
    /** What looks after the step and whether it goes on by itself; without them it stays as it was saved. */
    chosen: Readonly<{ guards?: FlagGuards; automatic?: boolean }> = {},
): DeploymentVersionAudienceChange {
    const { serving, steps: saved } = version;
    if (audience.groups.length || audience.visitors?.length || !audienceLinePercents.includes(audience.share)) return { audience };
    const versionId = servedChangeId(serving);
    if (versionId === null) return { audience };
    const rules = projectDeploymentVersionAudienceRules(serving.rules, versionId, audience, serving.originalVersionId);
    const rule = rules.find(rule => !rule.off && !rule.within && rule.versionId === versionId && (rule.kind === 'share' || rule.kind === 'everyone'));
    if (!rule) return { rules };
    const guards = chosen.guards ?? saved?.guards ?? [];
    const steps = { ruleId: rule.id, versionId, percents: [...audienceLinePercents],
        ...(guards.length > 0 ? { guards: guards.map(({ measure, permittedWorsening }) => ({ measure, permittedWorsening })) } : {}) };
    return { rules, steps: chosen.automatic ?? goesOnByItself(version) ? { ...steps, advance: 'automatic', dueAtMs: Date.now() + TEST_DAY_MS } : steps };
}

export function readDeploymentVersionStepControls({ serving, steps }: Pick<DeploymentVersionView, 'serving' | 'steps'>) {
    if (!steps) return { next: null, restore: null, hold: null };
    const { ruleId, versionId, percents, restore, hold } = steps;
    const active = serving.rules.find(rule => rule.id === ruleId && rule.versionId === versionId && !rule.off && !rule.within);
    const percent = active?.kind === 'everyone' ? 100 : active?.kind === 'share' ? active.percent : 0;
    const next = percents.find(place => place > percent) ?? null;
    const restoreRules = restore && serving.rules.flatMap((rule): DeploymentVersionRuleV1[] => {
        if (rule.id !== ruleId) return [rule];
        if (!('versionId' in restore)) return [];
        const target = { id: ruleId, versionId: restore.versionId, off: restore.kind === 'off' };
        return 'percent' in restore && restore.percent !== undefined
            ? [{ ...target, kind: 'share', percent: restore.percent }]
            : [{ ...target, kind: 'everyone' }];
    });
    return { next, restore: restoreRules ? { rules: restoreRules } : null, hold };
}

export function projectDeploymentVersionAudienceRules(
    existing: readonly DeploymentVersionRuleV1[],
    versionId: string,
    audience: DeploymentVersionAudienceView,
    /** Part of an audience can be held at the original; such a rule stays until somebody gives those people the change. */
    originalVersionId?: string,
): DeploymentVersionRuleV1[] {
    const people = new Set(audience.people.map(person => person.id));
    const groups = new Set(audience.groups.map(group => group.id));
    const visitors = visitorAudienceKeys(audience);
    const restricted = new Set(audience.restricted?.map(({ rule }) => rule.id));
    const newPeople = new Set(people);
    const newGroups = new Set(groups);
    const active = existing.filter(rule => !rule.off && !rule.within);
    for (const rule of active) {
        if (rule.kind === 'person') for (const id of rule.personIds) newPeople.delete(id);
        if (rule.kind === 'group') for (const id of rule.groupIds) newGroups.delete(id);
    }
    const selected = active.filter(rule => rule.versionId === versionId);
    const broadSlot = selected.find(rule => rule.kind === 'everyone' || rule.kind === 'share');
    const shareKind = audience.share === 100
        && !existing.some(rule => !rule.within && rule.kind === 'share' && rule.versionId === versionId) ? 'everyone' : 'share';
    const retained = existing.flatMap((rule): DeploymentVersionRuleV1[] => {
        if (rule.within || rule.kind === 'visitors') {
            const givesNothing = rule.off || (rule.within !== undefined && rule.versionId === originalVersionId);
            const named = rule.within ? restricted.has(rule.id) : rule.kind === 'visitors' && visitors.has(visitorSelectionKey(rule.visitors));
            if (!named) return givesNothing ? [rule] : [];
            return [givesNothing ? { ...rule, versionId, off: false } : rule];
        }
        switch (rule.kind) {
            case 'team':
                if (rule.off) return audience.us ? [] : [rule];
                return audience.us || rule.versionId !== versionId ? [rule] : [];
            case 'person': {
                const personIds = rule.personIds.filter(id => people.has(id) !== rule.off);
                return personIds.length ? [{ ...rule, personIds }] : [];
            }
            case 'group': {
                const groupIds = rule.groupIds.filter(id => groups.has(id) !== rule.off);
                return groupIds.length ? [{ ...rule, groupIds }] : [];
            }
            default:
                if (rule === broadSlot) {
                    if (audience.share === 0) return [];
                    return shareKind === 'everyone' ? [{ id: rule.id, versionId, off: false, kind: 'everyone' }]
                        : [{ id: rule.id, versionId, off: false, kind: 'share', percent: audience.share }];
                }
                return rule.off && audience.share > 0 && rule.versionId === versionId ? [] : [rule];
        }
    });
    const ids = new Set(retained.map(rule => rule.id));
    const idFor = (kind: DeploymentVersionRuleV1['kind']) => {
        const sameKind = existing.find(rule => rule.kind === kind && (kind === 'team' || rule.versionId === versionId));
        const disabledBroadSlot = kind === 'share' || kind === 'everyone' ? existing.find(rule =>
            rule.off && rule.versionId === versionId && (rule.kind === 'share' || rule.kind === 'everyone')) : undefined;
        let id = (sameKind ?? disabledBroadSlot)?.id ?? `${versionId}:${kind}`;
        while (ids.has(id)) id += ':';
        ids.add(id);
        return id;
    };
    const target = { versionId, off: false };
    const firstBroad = retained.findIndex(rule => !rule.within && (rule.kind === 'share' || rule.kind === 'everyone'));
    const broadIndex = firstBroad === -1 ? retained.length : firstBroad;
    if (audience.share > 0 && !broadSlot) {
        retained.splice(broadIndex, 0, shareKind === 'everyone' ? { ...target, id: idFor('everyone'), kind: 'everyone' }
            : { ...target, id: idFor('share'), kind: 'share', percent: audience.share });
    }
    if (newGroups.size) {
        // A newly selected group can overlap an existing group. Let the existing rule win.
        const lastNamed = findLastIndex(retained, rule => rule.kind === 'person' || rule.kind === 'group' || rule.kind === 'visitors');
        retained.splice(Math.max(broadIndex, lastNamed + 1), 0, {
            ...target, id: idFor('group'), kind: 'group', groupIds: [...newGroups],
        });
    }
    if (newPeople.size) {
        const firstGroup = retained.findIndex(rule => rule.kind === 'group');
        const boundary = firstGroup === -1 ? broadIndex : Math.min(firstGroup, broadIndex);
        const lastPerson = findLastIndex(retained, rule => rule.kind === 'person');
        // Older lists can interleave these rules. Preserve precedence within each kind.
        const interleaved = retained.splice(boundary, Math.max(0, lastPerson + 1 - boundary));
        retained.splice(boundary, 0,
            ...interleaved.filter(rule => rule.kind === 'person'),
            { ...target, id: idFor('person'), kind: 'person', personIds: [...newPeople] },
            ...interleaved.filter(rule => rule.kind !== 'person'));
    }
    if (audience.us && !active.some(rule => rule.kind === 'team')) retained.unshift({ ...target, id: idFor('team'), kind: 'team' });
    return retained;
}
