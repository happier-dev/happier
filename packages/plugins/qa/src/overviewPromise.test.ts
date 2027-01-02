import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { expect, it } from 'vitest';

import { EMPTY_QA_OVERVIEW, qaCheckoutKey, qaCheckouts, readQaOverview, type QaHostApi, type QaOverview } from './overview.js';
import { answerQaRead, fileRow, member, projectRow, run, savedRow, type QaHostFixture } from './qaFixtures.testSupport.js';
import { confirmedQaPasses, listQaTests, type QaTest } from './qaTests.js';

const groups = ['saved', 'repo'] as const;
type Group = typeof groups[number];
type Finished = 'passed' | 'failed';
type Outcome = Finished | 'running' | 'stopped';
type Run = ReturnType<typeof run>;
type Answer = NonNullable<QaHostFixture['results']>[string];
type Fact = Readonly<{ id: string; test: string; at: number; outcome: Finished }>;
const stages = ['projects', 'definition', 'cards', 'going', 'head', 'continuation', 'results'] as const;
const faultCodes = ['permission_denied', 'content_unavailable', 'plugin_ui_action_read_failed'] as const;
type Fault = Readonly<{
    group: Group;
    stage: typeof stages[number];
    code: typeof faultCodes[number] | 'machine_offline';
}>;
const roles = ['target', 'filler', 'side', 'suite'] as const;
const checkout = '/work/qa-promise';
const project = projectRow('qa-promise', checkout);
const secondCheckout = '/work/qa-promise-secondary';
const secondProject = projectRow('qa-promise', secondCheckout, {
    sourceId: 'ref-qa-promise-secondary',
    workspaceAddress: { ...project.workspaceAddress, workspaceId: 'ref-qa-promise-secondary', rootPath: secondCheckout },
});
const definitions = groups.flatMap(group => roles.map(role => ({
    group, role, name: `${group}-${role}`, purpose: role === 'suite' ? 'suite' as const : 'test' as const,
    file: fileRow(`${group}-${role}`),
})));
const tests = definitions.filter(({ purpose }) => purpose === 'test');
const byRef = new Map(tests.map(test => [test.group === 'saved' ? test.name : test.file.workflow, test]));

function randomSource(seed: number) {
    let state = seed ^ 0x9e3779b9;
    return (range: number) => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return state % range;
    };
}

function scenario(seed: number) {
    const random = randomSource(seed);
    const mode = seed % 7;
    const source = groups[random(13) % groups.length]!;
    const opposite = source === 'saved' ? 'repo' : 'saved';
    const histories = new Map(definitions.map(({ name }) => [name, [] as Run[]]));
    const owners = new Map<string, typeof definitions[number]>();
    const answers: Record<string, Answer> = {};
    const twoCheckouts = seed % 4 === 0;
    let changed = false;
    let nextId = 0;
    const writeRun = (group: Group, role: typeof roles[number], age: number, outcome: Outcome,
        members: readonly [Group, typeof roles[number], Finished][] = [], existingId?: string,
        overrides?: Parameters<typeof run>[3]) => {
        const id = existingId ?? `run-${String(nextId++).padStart(3, '0')}`;
        const name = `${group}-${role}`;
        const workflow = definitions.find(definition => definition.name === name)!;
        const rows = histories.get(name)!;
        const previous = rows.findIndex(row => row.runId === id);
        if (previous >= 0) rows.splice(previous, 1);
        const state = outcome === 'running' ? 'running' : outcome === 'stopped' ? 'cancelled'
            : outcome === 'failed' ? 'failed' : 'succeeded';
        rows.push(run(id, state, age, overrides));
        owners.set(id, workflow);
        if (outcome !== 'running') answers[id] = {
            ...(outcome === 'stopped' ? {} : { outcome }), purpose: workflow.purpose,
            memberResults: members.map(([memberGroup, memberRole, result]) => {
                const name = `${memberGroup}-${memberRole}`;
                return memberGroup === 'saved' ? member(name, result, age) : {
                    ...member(fileRow(name).workflow, result, age),
                    repositorySource: { branch: 'main', checkout: { projectKey: checkout,
                        workspace: { serverId: 'home', workspaceId: project.sourceId } } },
                };
            }),
        };
        return id;
    };
    const outcome = (): Finished => random(7) < 3 ? 'failed' : 'passed';
    const noise = (age: number) => {
        for (const group of groups) for (const role of roles) {
            for (let i = random(5); i > 0; i--) {
                const members = role === 'suite' ? tests.flatMap(test => random(5) === 0
                    ? [[test.group, test.role, outcome()] as [Group, typeof roles[number], Finished]] : []) : [];
                writeRun(group, role, age + random(5), outcome(), members);
            }
        }
        if (random(3) === 0) writeRun('saved', 'side', age - 1, 'running');
    };
    const fillPage = (group: Group, role: 'suite' | 'filler', newest: number) => {
        for (let i = 0; i < 9 + (seed % 3); i++) writeRun(group, role, newest + i, 'passed');
    };
    const fault = (group: Group, stage: Fault['stage'], code: Fault['code'] = 'content_unavailable'): Fault => ({ group, stage, code });
    let pending: string | undefined;
    const length = mode >= 5 || random(3) === 0 ? 3 : 2;
    const phase = (step: number): Fault | undefined => {
        if (step > 0) changed ||= seed % 5 === 0;
        if (step === 0) {
            noise(150);
            writeRun(source, 'target', 80, 'passed');
            writeRun(opposite, 'target', 80, 'passed');
            if (mode === 0 || mode === 2) {
                writeRun(opposite, 'suite', 60, 'failed', [[source, 'target', 'failed']]);
                fillPage(opposite, 'suite', 10);
            }
            if (mode === 1) {
                fillPage(opposite, 'suite', 10);
                return fault(opposite, 'continuation');
            }
            if (mode === 4) pending = writeRun('saved', 'target', 20, 'running');
            if (seed % 6 === 0) writeRun(source, 'filler', 17, 'failed', [], undefined, { finishedAt: null });
            return;
        }
        if (step === 2 || mode >= 5) {
            noise(-80 * step);
            const stage = stages[random(31) % stages.length]!;
            const group = stage === 'projects' ? 'repo' : groups[random(17) % groups.length]!;
            if (random(5) === 0) writeRun(group, 'suite', -80 * step - 10, 'stopped', [[group, 'target', outcome()]]);
            if (stage === 'continuation') fillPage(group, 'filler', -80 * step - 20);
            const code = random(17) % 5;
            if (code < faultCodes.length) return fault(group, stage, faultCodes[code]!);
            if (code === 3 && stage === 'definition' && group === 'repo') return fault(group, stage, 'machine_offline');
            return;
        }
        if (mode === 2) return seed % 2 === 0
            ? fault(opposite, 'head', 'plugin_ui_action_read_failed')
            : fault(opposite, 'definition');
        if (mode === 3 || mode === 4) {
            const group = mode === 4 ? 'saved' : source;
            writeRun(group, 'target', -10, 'failed', [], pending,
                group === 'saved' && seed % 2 === 0 ? { workflowCustodyState: 'pending' } : undefined);
            fillPage(group, 'filler', -40);
            return fault(group, 'continuation');
        }
        noise(-50);
        return;
    };
    const fixture = (): QaHostFixture => {
        const history = (name: string) => [...histories.get(name)!].sort((a, b) =>
            b.startedAt.localeCompare(a.startedAt) || b.runId.localeCompare(a.runId));
        const files = definitions.filter(({ group }) => group === 'repo').map(({ file, purpose }) => ({ ...file, purpose }));
        const saved = definitions.filter(({ group }) => group === 'saved').map(({ name, purpose }) => savedRow(name, name, purpose));
        if (changed) {
            files.push(fileRow('repo-added', 'test'));
            saved.push(savedRow('saved-added', 'saved-added', 'test'));
        }
        return {
            projects: twoCheckouts ? [project, secondProject] : [project],
            files: { [checkout]: files, ...(twoCheckouts ? { [secondCheckout]: files } : {}) },
            branches: { [checkout]: 'main', ...(twoCheckouts ? { [secondCheckout]: 'main' } : {}) },
            projectKeys: { [secondCheckout]: checkout },
            saved,
            runs: Object.fromEntries(definitions.filter(({ group }) => group === 'saved').map(({ name }) => [name, history(name)])),
            fileRuns: { [checkout]: Object.fromEntries(definitions.filter(({ group }) => group === 'repo')
                .map(({ file, name }) => [file.workflow, history(name)])) },
            results: answers,
        };
    };
    const accepts = (id: string) => {
        const owner = owners.get(id);
        const row = owner && histories.get(owner.name)?.find(run => run.runId === id);
        return (row?.state === 'succeeded' || row?.state === 'failed') && row.finishedAt !== null;
    };
    return { fixture, phase, length, owners, accepts };
}

// Derive each test occurrence from the addressed payload that crossed the Home boundary.
function factsFor(id: string, workflow: typeof definitions[number], result: Answer, at: string): Fact[] {
    const facts: Fact[] = [];
    const add = (test: string, outcome: string | undefined) => {
        if (outcome === 'passed' || outcome === 'failed') facts.push({ id, test, at: Date.parse(at), outcome });
    };
    if (workflow.purpose === 'test') add(workflow.name, result.outcome);
    for (const item of result.memberResults ?? []) {
        const { workflowRef, outcome } = item as ReturnType<typeof member>;
        const test = byRef.get(workflowRef);
        if (test) add(test.name, outcome);
    }
    return facts;
}

function answeredFacts(answer: unknown, owners: ReadonlyMap<string, typeof definitions[number]>, accepts: (id: string) => boolean) {
    return (answer as { runSummaries: (Answer & { runId: string; at?: string })[] }).runSummaries.flatMap(({ runId, at, ...result }) =>
        at && accepts(runId) ? [[runId, factsFor(runId, owners.get(runId)!, result, at)] as const] : []);
}

it('keeps the finish-order promise across seeded openings, refreshes and failed reads', async () => {
    const exercisedFaults = new Set<string>();
    const exercisedFaultKinds = new Set<string>();
    const lastSeed = Number(process.env.QA_PROMISE_SEEDS ?? 84);
    const regressionSeeds = [863];
    const seeds = process.env.QA_PROMISE_SEED ? [Number(process.env.QA_PROMISE_SEED)]
        : new Set([...Array.from({ length: lastSeed }, (_, index) => index + 1), ...regressionSeeds]);
    for (const seed of seeds) {
        const { fixture, phase, length, owners, accepts } = scenario(seed);
        let previous = EMPTY_QA_OVERVIEW;
        const delivered = new Map<string, Fact[]>();
        const factsByRun = new Map<string, Fact[]>();
        for (let step = 0; step < length; step++) {
            const fault = phase(step);
            const current = fixture();
            const settledListed = new Set<string>();
            const deniedRuns = new Set<string>();
            const answeredRuns = new Set<string>();
            const error = fault ? new PluginError({ code: fault.code, retryable: fault.code === 'plugin_ui_action_read_failed' }) : undefined;
            let failed = false;
            let publish = 0;
            let problem: unknown;
            let currentOverview = previous;
            const executeAction = async (id: string, input: { repositoryOnly?: boolean; repositoryWorkflows?: unknown;
                order?: string; cursor?: string; runIds?: string[] }, options?: { externalActionTarget?: { project?: { directory?: string } } }) => {
                // Yield one Home reply at a time so an observed answer has reached its reader
                // before an unrelated reply can trigger publication.
                await new Promise<void>(resolve => setImmediate(resolve));
                const group = input.repositoryOnly || input.repositoryWorkflows || id === 'projects.list' ? 'repo'
                    : input.runIds?.length ? owners.get(input.runIds[0]!)!.group : 'saved';
                const stage = id === 'projects.list' ? 'projects' : id === 'workflow.definition.list' ? 'definition'
                    : id === 'workflow.run.list' ? input.order === 'finished_at' ? input.cursor ? 'continuation' : 'head' : 'going'
                    : id === 'workflow.run.summaries' ? input.runIds ? 'results' : 'cards' : undefined;
                const directory = options?.externalActionTarget?.project?.directory;
                if (fault?.group === group && fault.stage === stage && (fault.code !== 'machine_offline' || directory === checkout)) {
                    failed = true;
                    exercisedFaults.add(fault.stage);
                    exercisedFaults.add(fault.code);
                    exercisedFaultKinds.add(`${fault.stage}/${fault.code}`);
                    if (fault.code === 'permission_denied') {
                        for (const runId of input.runIds ?? []) deniedRuns.add(runId);
                    }
                    throw error;
                }
                const answer = answerQaRead(current, id, input, directory);
                if (stage === 'head' || stage === 'continuation') {
                    for (const { id } of (answer as { runs: { id: string }[] }).runs) settledListed.add(id);
                }
                if (stage === 'results') {
                    for (const [runId, facts] of answeredFacts(answer, owners, accepts)) {
                        answeredRuns.add(runId);
                        delivered.set(runId, facts);
                        factsByRun.set(runId, facts);
                    }
                }
                return answer;
            };
            const hostApi = { executeAction } as unknown as QaHostApi;
            const interrupted = step > 0 && seed % 8 === 0 ? new AbortController() : undefined;
            let formerRead: Promise<void> | undefined;
            let releaseFormer: (() => void) | undefined;
            if (interrupted) {
                const entered = Promise.withResolvers<void>();
                const held = Promise.withResolvers<void>();
                releaseFormer = held.resolve;
                formerRead = readQaOverview({ hostApi: { executeAction: async () => {
                    entered.resolve();
                    await held.promise;
                    throw interrupted.signal.reason;
                } }, active: true, serverId: 'home', previous, signal: interrupted.signal,
                onChange: overview => {
                    expect(interrupted.signal.aborted, `Seed ${seed}, refresh ${step}, aborted read published`).toBe(false);
                    currentOverview = overview;
                } });
                await entered.promise;
                interrupted.abort();
            }
            const refresh = readQaOverview({ hostApi, serverId: 'home',
                active: true, signal: new AbortController().signal, previous, confirmedPasses: confirmedQaPasses(previous),
                onChange: overview => {
                    currentOverview = overview;
                    publish++;
                    if (problem) return;
                    try {
                        const visible = listQaTests(overview);
                        // The other reader can publish while the refused part still has a reply in flight.
                        const refused = fault?.code === 'permission_denied' && (fault.group === 'saved'
                            ? overview.library?.error === error || overview.library?.value?.runSummariesError === error
                            : overview.projects?.error === error || (qaCheckouts(overview).length > 0
                                && qaCheckouts(overview).every(project => {
                                    const key = qaCheckoutKey(project);
                                    return overview.tests.get(key)?.error === error
                                        || overview.repositoryVerdicts?.get(key)?.runSummariesError === error;
                                })));
                        if (refused) {
                            const catalogRefused = fault.stage === 'projects' || fault.stage === 'definition';
                            for (const [runId, facts] of delivered) {
                                if (owners.get(runId)?.group === fault.group
                                    && (catalogRefused || !settledListed.has(runId) || deniedRuns.has(runId))) {
                                    delivered.delete(runId);
                                } else if (catalogRefused && !answeredRuns.has(runId)) {
                                    delivered.set(runId, facts.filter(fact => !fact.test.startsWith(`${fault.group}-`)));
                                }
                            }
                        }
                        const known = [...delivered.values()].flat();
                        const newestKnown = (row: QaTest) => {
                            const observed = known.filter(fact => fact.test === row.title);
                            // A listed Run may reuse an addressed answer from an earlier read.
                            const shown = row.verdict;
                            if (shown && settledListed.has(shown.run.runId) && !deniedRuns.has(shown.run.runId)) {
                                observed.push(...(factsByRun.get(shown.run.runId) ?? []).filter(fact =>
                                    fact.test === row.title && fact.at === Date.parse(shown.at) && fact.outcome === shown.outcome));
                            }
                            const latest = Math.max(...observed.map(fact => fact.at));
                            return observed.filter(fact => fact.at === latest);
                        };
                        for (const row of visible) {
                            const shown = row.lastRun;
                            if (row.purpose === 'test' && row.status === 'passed' && shown) {
                                const newerRed = known.find(fact =>
                                    fact.test === row.title && fact.outcome === 'failed' && fact.at > Date.parse(shown.at));
                                expect(newerRed, `(a) ${row.title} passed from ${shown.runId} over ${newerRed?.id}`).toBeUndefined();
                            }
                            if (!refused && row.purpose === 'test') {
                                const latest = newestKnown(row);
                                if (latest.length && latest.every(fact => fact.outcome === 'failed')) {
                                    if (row.status === 'running' || row.status === 'waiting') {
                                        expect(row.verdict?.outcome, `(e) ${row.title} hides the newest red under its live badge`).toBe('failed');
                                    } else {
                                        expect(row.status, `(e) ${row.title} hides the newest red from ${latest[0]?.id}`
                                            + ` (${owners.get(latest[0]!.id)?.name}, addressed now ${answeredRuns.has(latest[0]!.id)},`
                                            + ` listed now ${settledListed.has(latest[0]!.id)}, ${latest[0]!.at}, displayed ${JSON.stringify(row.verdict)})`).toBe('failed');
                                    }
                                }
                            }
                            if (refused) for (const runId of [shown?.runId, row.verdict?.run.runId]) {
                                if (runId && owners.get(runId)?.group === fault.group) {
                                    expect(settledListed.has(runId) && !deniedRuns.has(runId),
                                        `(d) ${row.title} shows refused Run ${runId}`).toBe(true);
                                }
                            }
                        }
                        if (refused && (fault?.stage === 'projects' || fault?.stage === 'definition')) {
                            expect(visible.filter(row => row.title.startsWith(`${fault.group}-`)), '(d) refused definitions').toEqual([]);
                        }
                        if (overview.reading) return;
                        if (failed && fault?.code === 'permission_denied') expect(refused, '(d) refusal is observable').toBe(true);
                        // Ask the stand-in Home for its whole successful answer so a missed page
                        // cannot also hide the missing result from the oracle.
                        const all = failed ? [] : answeredFacts(answerQaRead(current, 'workflow.run.summaries',
                            { runIds: [...owners.keys()] }), owners, accepts).flatMap(([, facts]) => facts);
                        const rows = visible.filter(({ purpose }) => purpose === 'test');
                        if (!failed) {
                            const catalog = [...current.saved ?? [], ...(current.files?.[checkout] as readonly { purpose?: string; path: string }[])];
                            const expected = catalog.flatMap(definition => {
                                const row = definition as { purpose?: string; metadata?: { title: string }; path?: string };
                                return row.purpose === 'test' ? [row.metadata?.title ?? row.path?.split('/').at(-1)?.replace(/\.yaml$/u, '')] : [];
                            });
                            expect(rows.map(row => row.title).sort(), '(b) healthy catalog').toEqual(expected.sort());
                        }
                        for (const row of rows) {
                            const candidates = all.filter(fact => fact.test === row.title).sort((a, b) => b.at - a.at);
                            if (!failed) {
                                const newest = candidates.filter(fact => fact.at === candidates[0]?.at);
                                const result = row.verdict;
                                if (!newest.length) expect(result, `(b) ${row.title} has no finished result`).toBeUndefined();
                                else {
                                    expect(newest.map(fact => [fact.id, fact.outcome]), `(b) newest finished result of ${row.title}`)
                                        .toContainEqual([result?.run.runId, result?.outcome]);
                                    if (row.status !== 'running') expect(row.status, `(b) status of ${row.title}`).toBe(result?.outcome);
                                }
                            }
                            const ownComplete = row.project
                                ? qaCheckouts(overview).some(project => row.checkoutIds?.includes(project.workspaceId)
                                    && overview.repositoryVerdicts?.get(qaCheckoutKey(project))?.complete)
                                : overview.library?.value?.verdicts.complete === true;
                            if (ownComplete && row.status !== 'running' && row.status !== 'waiting') {
                                const latest = newestKnown(row);
                                if (latest.length && latest.every(fact => fact.outcome === 'passed')) {
                                    expect(row.status, `(c, f) ${row.title} hides the pass ${JSON.stringify(latest)} with complete own history`
                                        + ` (displayed ${JSON.stringify(row.verdict)}, listed ${settledListed.has(row.verdict?.run.runId ?? '')},`
                                        + ` addressed ${answeredRuns.has(row.verdict?.run.runId ?? '')})`).toBe('passed');
                                }
                            }
                        }
                    } catch (error) {
                        problem = new Error(`Seed ${seed}, opening/refresh ${step}, publish ${publish}, fault ${JSON.stringify(fault)}: ${error}`);
                    }
                },
            });
            releaseFormer?.();
            await Promise.all([formerRead, refresh]);
            if (problem) throw problem;
            previous = currentOverview;
        }
    }
    if (process.env.QA_PROMISE_SEED) return;
    expect([...exercisedFaults]).toEqual(expect.arrayContaining(['machine_offline']));
    if (lastSeed >= 20_000) expect([...exercisedFaultKinds]).toEqual(expect.arrayContaining(
        stages.flatMap(stage => faultCodes.map(code => `${stage}/${code}`)),
    ));
}, process.env.QA_PROMISE_SEEDS ? 300_000 : undefined);
