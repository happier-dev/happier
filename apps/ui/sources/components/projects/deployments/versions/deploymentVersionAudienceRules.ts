import type { DeploymentVersionRuleV1 } from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import { findLastIndex } from '@/utils/findLast';

import type { DeploymentVersionAudienceView } from './deploymentVersionViews';

export function projectDeploymentVersionAudienceRules(
    existing: readonly DeploymentVersionRuleV1[],
    versionId: string,
    audience: DeploymentVersionAudienceView,
): DeploymentVersionRuleV1[] {
    const people = new Set(audience.people.map(person => person.id));
    const groups = new Set(audience.groups.map(group => group.id));
    const newPeople = new Set(people);
    const newGroups = new Set(groups);
    const active = existing.filter(rule => !rule.off);
    for (const rule of active) {
        if (rule.kind === 'person') for (const id of rule.personIds) newPeople.delete(id);
        if (rule.kind === 'group') for (const id of rule.groupIds) newGroups.delete(id);
    }
    const selected = active.filter(rule => rule.versionId === versionId);
    const broadSlot = selected.find(rule => rule.kind === 'everyone' || rule.kind === 'share');
    const shareKind = audience.share === 100
        && !existing.some(rule => rule.kind === 'share' && rule.versionId === versionId) ? 'everyone' : 'share';
    const retained = existing.flatMap((rule): DeploymentVersionRuleV1[] => {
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
                return rule.off && audience.share > 0 && rule.versionId === versionId && rule.kind === shareKind
                    ? [] : [rule];
        }
    });
    const ids = new Set(retained.map(rule => rule.id));
    const idFor = (kind: DeploymentVersionRuleV1['kind']) => {
        let id = existing.find(rule => rule.kind === kind && (kind === 'team' || rule.versionId === versionId))?.id ?? `${versionId}:${kind}`;
        while (ids.has(id)) id += ':';
        ids.add(id);
        return id;
    };
    const target = { versionId, off: false };
    const firstBroad = retained.findIndex(rule => rule.kind === 'share' || rule.kind === 'everyone');
    const broadIndex = firstBroad === -1 ? retained.length : firstBroad;
    if (audience.share > 0 && !broadSlot) {
        retained.splice(broadIndex, 0, shareKind === 'everyone' ? { ...target, id: idFor('everyone'), kind: 'everyone' }
            : { ...target, id: idFor('share'), kind: 'share', percent: audience.share });
    }
    if (newGroups.size) {
        // A newly selected group can overlap an existing group. Let the existing rule win.
        const lastNamed = findLastIndex(retained, rule => rule.kind === 'person' || rule.kind === 'group');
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
