import { expect, it } from 'vitest';

import { projectSwitcherMenuEntries } from './switcherMenuEntries';

it('projects only the changed entries when a record push arrives after multiple loaded pages', () => {
    const addresses = (prefix: string, count: number) => Array.from({ length: count }, (_, index) => ({
        serverId: 'home', sessionId: `${prefix}-${index}`,
    }));
    const firstPage = addresses('page-one', 30);
    const secondPage = addresses('page-two', 20);
    const forRecord = [...firstPage, ...secondPage];
    const active = addresses('active', 2);
    const recent = addresses('recent', 30);
    const record = { kind: 'workflow', id: 'release' };
    const group = (name: 'record' | 'active' | 'recent', targets: typeof forRecord) => ({
        name, category: name, addresses: targets, titles: targets.map(address => address.sessionId),
        record: name === 'record' ? record : undefined,
    });
    const snapshot = (recordAddresses: typeof forRecord) => [
        group('record', recordAddresses), group('active', active), group('recent', recent),
    ];
    const baseline = projectSwitcherMenuEntries(snapshot(forRecord));
    const [pushed] = addresses('pushed', 1);
    const next = projectSwitcherMenuEntries(snapshot([pushed!, ...forRecord]), baseline);
    expect(next.size).toBe(baseline.size + 1);
    expect([...next.values()].filter(entry => baseline.get(entry.id) !== entry)).toHaveLength(1);
    expect([...next.values()][0]).toMatchObject({ address: pushed, record });

    const removed = projectSwitcherMenuEntries(snapshot(forRecord), next);
    expect(removed.size).toBe(baseline.size);
    expect([...removed.values()].filter(entry => next.get(entry.id) !== entry)).toHaveLength(0);
    const rename = snapshot(forRecord);
    rename[1]!.titles[0] = 'Current active title';
    const renamed = projectSwitcherMenuEntries(rename, removed);
    expect([...renamed.values()].filter(entry => removed.get(entry.id) !== entry)).toMatchObject([
        { address: active[0], title: 'Current active title' },
    ]);
});
