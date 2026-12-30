import { describe, expect, it } from 'vitest';

import { buildSessionListIndexNodeId, type SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';

import { nestSessionListReports, projectOlderSessionRows } from './nestSessionListReports';
import type { SessionListRenderableSession } from './sessionListRenderable';

function session(sessionId: string, groupKey = 'g1'): SessionListIndexItem {
    return { type: 'session', sessionId, groupKey, serverId: 'home' };
}

function header(groupKey: string): SessionListIndexItem {
    return { type: 'header', title: groupKey, groupKey };
}

function rows(leads: Record<string, string | null>) {
    return (_serverId: string | null, sessionId: string) => (
        sessionId in leads
            ? ({ id: sessionId, manager: leads[sessionId] ? { sessionId: leads[sessionId] } : null } as unknown as SessionListRenderableSession)
            : null
    );
}

function shape(items: SessionListIndexItem[]) {
    return items.map((item) => (item.type === 'header' ? `# ${item.groupKey}` : `${item.type === 'session' ? item.sessionId : item.runId}:${item.reportsDepth ?? 0}`));
}

describe('nestSessionListReports', () => {
    it('folds two eligible leaves and protects current work, recent focus, undated rows and ancestors while folding old rows', () => {
        const nowMs = 200_000_000;
        const day = 24 * 60 * 60 * 1_000;
        const ids = ['stale', 'focused', 'active', 'needs-you', 'selected', 'undated', 'lead', 'child'];
        const items = nestSessionListReports([header('g1'), ...ids.map(id => session(id))], rows({ lead: null, child: 'lead' }));
        const readFacts = (item: Extract<SessionListIndexItem, { type: 'session' }>) => ({
            settledAt: item.sessionId === 'undated' ? null : nowMs - day,
            lastFocusedAt: item.sessionId === 'focused' ? nowMs - day + 1 : null,
            active: item.sessionId === 'active',
            needsYou: item.sessionId === 'needs-you',
            selected: item.sessionId === 'selected',
        });
        const folded = (input: Parameters<typeof projectOlderSessionRows>[0]) => [...projectOlderSessionRows(input).values()]
            .flatMap(group => group.rows.map(row => row.sessionId));
        expect(folded({ items, nowMs, readFacts })).toEqual(['stale', 'child']);
        const previous = projectOlderSessionRows({ items, nowMs, readFacts });
        expect(folded({ items, nowMs: nowMs + 1, readFacts: item => ({
            ...readFacts(item), active: item.sessionId === 'stale' || readFacts(item).active,
        }), frozen: previous })).toEqual([]);
    });
    it('preserves a filed child membership and execution workspace when its lead owns display placement', () => {
        const lead = { ...session('lead', 'lead-project'), type: 'session' as const, sessionId: 'lead',
            groupKind: 'folder' as const, folderProjectGroupKey: 'lead-group',
            folderId: null, workspace: { t: 'workspaceScope' as const, serverId: 'home', machineId: 'lead-machine', rootPath: '/lead' } };
        const child = { ...session('child', 'filed-section'), type: 'session' as const, sessionId: 'child', folderId: 'launch',
            groupKind: 'folder' as const, folderProjectGroupKey: 'child-group',
            workspace: { t: 'workspaceScope' as const, serverId: 'home', machineId: 'child-machine', rootPath: '/child' } };
        const nested = nestSessionListReports([header('lead-project'), lead, header('filed-section'), child],
            rows({ lead: null, child: 'lead' }));
        expect(nested[2]).toMatchObject({ sessionId: 'child', reportsDepth: 1, groupKey: 'lead-project', folderProjectGroupKey: 'lead-group',
            reportsParentNodeId: buildSessionListIndexNodeId(lead), folderId: 'launch', workspace: child.workspace });
    });

    it('keeps attention shortcuts flat while the base child nests under its visible lead', () => {
        const child = { ...session('child'), type: 'session' as const, sessionId: 'child', occurrenceRole: 'needsYou' as const, groupKey: 'attention' };
        const lead = { ...session('lead'), type: 'session' as const, sessionId: 'lead', occurrenceRole: 'working' as const, groupKey: 'working' };
        const nested = nestSessionListReports([
            header('attention'), child, header('working'), lead,
            header('base'), session('lead', 'base'), session('child', 'filed-section'),
        ], rows({ lead: null, child: 'lead' }));
        expect(nested[1]).toBe(child);
        expect(nested[3]).toBe(lead);
        expect(shape(nested)).toEqual(['# attention', 'child:0', '# working', 'lead:0', '# base', 'lead:0', 'child:1']);
        expect(nested[5]).toMatchObject({ reportsParent: true });
    });

    it('projects Bot child disclosure from the admitted parent marker and clears it after demotion', () => {
        const resolve = rows({ bot: null, worker: 'bot', ordinary: null, other: 'ordinary' });
        const items = [session('bot'), session('worker'), session('ordinary'), session('other')];
        const nested = nestSessionListReports(items, (serverId, sessionId) => {
            const row = resolve(serverId, sessionId);
            return row && sessionId === 'bot' ? { ...row, metadata: { path: '', bot: { kind: 'bot' } } } : row;
        });
        expect(nested[0]).toMatchObject({ sessionId: 'bot', reportsParent: true, reportsDefaultCollapsed: true });
        expect(nested[2]).toMatchObject({ sessionId: 'ordinary', reportsParent: true });
        expect(nested[2]).not.toHaveProperty('reportsDefaultCollapsed');
        expect(nested[1]).not.toHaveProperty('reportsParent');
        expect(shape(nested)).toEqual(['bot:0', 'worker:1', 'ordinary:0', 'other:1']);
        expect(nestSessionListReports(nested, resolve)[0]).not.toHaveProperty('reportsDefaultCollapsed');
        // A lead whose reports were detached is no longer a disclosure.
        expect(nestSessionListReports(nested, rows({ bot: null, worker: null, ordinary: null, other: null }))[0])
            .not.toHaveProperty('reportsParent');
    });

    it('draws each report under its lead in the same group, one level deeper, reports of reports deeper still', () => {
        const items = [header('g1'), session('ledger'), session('lead'), session('solo'), session('api'), session('checkout')];
        const nested = nestSessionListReports(items, rows({
            lead: null, solo: null, api: 'lead', checkout: 'lead', ledger: 'api',
        }));

        expect(shape(nested)).toEqual(['# g1', 'lead:0', 'api:1', 'ledger:2', 'checkout:1', 'solo:0']);
    });

    it('pulls reports and reports of reports into their root lead display group', () => {
        const items = [header('today'), session('lead', 'today'), header('yesterday'), session('worker', 'yesterday'),
            header('older'), session('grandchild', 'older'), session('solo', 'older')];
        const nested = nestSessionListReports(items, rows({ lead: null, worker: 'lead', grandchild: 'worker', solo: null }));

        expect(shape(nested)).toEqual(['# today', 'lead:0', 'worker:1', 'grandchild:2', '# yesterday', '# older', 'solo:0']);
        expect(nested.filter(item => item.type === 'session').map(item => item.groupKey)).toEqual(['today', 'today', 'today', 'older']);
        expect(nested[1]).toMatchObject({ reportsParent: true });
        expect(nested[2]).toMatchObject({ reportsParent: true });
    });

    it('keeps the steps of a Run in the order of their numbers, whichever worked last', () => {
        const run = { type: 'workflow_run' as const, runId: 'run', groupKey: 'g1', serverId: 'home' };
        const steps = (titles: Record<string, readonly [title: string | null, createdAt: number]>) => (_serverId: string | null, sessionId: string) => ({
            id: sessionId, createdAt: titles[sessionId]![1], origin: { kind: 'run_step', runId: 'run' },
            metadata: { summaryText: titles[sessionId]![0] },
        } as unknown as SessionListRenderableSession);
        const items = [header('g1'), run, session('a'), session('b'), session('c'), session('d')] as SessionListIndexItem[];
        const order = (resolve: ReturnType<typeof steps>) => shape(nestSessionListReports(items, resolve)).slice(2);
        // Two parts of one step share its number: the one that started first leads.
        expect(order(steps({ a: ['10 \u00b7 Send', 1], b: ['2 \u00b7 Write \u00b7 fr', 4], c: ['2 \u00b7 Write \u00b7 en', 3], d: ['1 \u00b7 Read', 9] })))
            .toEqual(['d:1', 'c:1', 'b:1', 'a:1']);
        // A step without a number (renamed, or its title isn't open yet) says nothing about its place.
        expect(order(steps({ a: ['1 \u00b7 Read', 4], b: ['The letter', 2], c: [null, 3], d: ['3 \u00b7 Send', 1] })))
            .toEqual(['d:1', 'b:1', 'c:1', 'a:1']);
    });

    it('returns the same array and rows when nothing reports to anything', () => {
        const items = [header('g1'), session('a'), session('b')];
        expect(nestSessionListReports(items, rows({ a: null, b: null }))).toBe(items);
    });

    it('keeps both members of a transient cycle visible', () => {
        const items = [session('a'), session('b')];
        const nested = nestSessionListReports(items, rows({ a: 'b', b: 'a' }));
        expect(nested.map((item) => (item.type === 'session' ? item.sessionId : null)).sort()).toEqual(['a', 'b']);
    });

    it('keeps a transient manager cycle in its own group before the following header', () => {
        const nested = nestSessionListReports([header('g1'), session('a'), session('b'), header('g2'), session('solo', 'g2')],
            rows({ a: 'b', b: 'a', solo: null }));
        expect(shape(nested)).toEqual(['# g1', 'a:0', 'b:1', '# g2', 'solo:0']);
    });

    it('moves the whole descendant subtree to a new manager on warm reprojection', () => {
        const items = [header('old'), session('first', 'old'), session('child', 'old'),
            session('grandchild', 'old'), session('leaf', 'old'), header('new'), session('second', 'new')];
        const before = nestSessionListReports(items, rows({ first: null, second: null,
            child: 'first', grandchild: 'child', leaf: 'grandchild' }));
        expect(shape(before)).toEqual(['# old', 'first:0', 'child:1', 'grandchild:2', 'leaf:3', '# new', 'second:0']);
        const moved = nestSessionListReports(before, rows({ first: null, second: null,
            child: 'second', grandchild: 'child', leaf: 'grandchild' }));
        expect(shape(moved)).toEqual(['# old', 'first:0', '# new', 'second:0', 'child:1', 'grandchild:2', 'leaf:3']);
        expect(moved.filter(item => item.type === 'session').map(item => [item.sessionId, item.groupKey]))
            .toEqual([['first', 'old'], ['second', 'new'], ['child', 'new'], ['grandchild', 'new'], ['leaf', 'new']]);
    });

    it('returns a report to its own level once it is detached', () => {
        const nested = nestSessionListReports([session('lead'), session('worker')], rows({ lead: null, worker: 'lead' }));
        const detached = nestSessionListReports(nested, rows({ lead: null, worker: null }));
        expect(shape(detached)).toEqual(['lead:0', 'worker:0']);
    });
});
