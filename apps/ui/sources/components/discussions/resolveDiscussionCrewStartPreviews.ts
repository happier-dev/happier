import type { SessionStartPreview } from '@/components/sessions/new/resolveSessionStartPreview';

type Member = Readonly<{ name: string; preview: SessionStartPreview }>;

function groupValues<T>(members: readonly Member[], readValue: (preview: SessionStartPreview) => T | null) {
    const groups = new Map<string, { value: T; memberNames: string[] }>();
    for (const { name, preview } of members) {
        const value = readValue(preview);
        if (value === null) continue;
        const key = JSON.stringify(value);
        const group = groups.get(key);
        if (group) group.memberNames.push(name);
        else groups.set(key, { value, memberNames: [name] });
    }
    return [...groups.values()].map(group => group.memberNames.length === members.length
        ? { ...group, memberNames: [] } : group);
}

export function groupDiscussionCrewStartPreviews(members: readonly Member[]) {
    return {
        runsOn: groupValues(members, preview => preview.runsOn),
        account: groupValues(members, preview => preview.account),
    };
}
