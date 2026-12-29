import type { PluginActionResultById } from '@happier-dev/plugin-sdk/actions';
import type { UiHost } from '@happier-dev/plugin-sdk/ui';

type ActionOptions = NonNullable<Parameters<UiHost['executeAction']>[2]>;
type DefinitionList = PluginActionResultById['workflow.definition.list'];
type SavedDefinition = DefinitionList['definitions'][number];
type RepoDefinition = NonNullable<DefinitionList['repoWorkflows']>[number];
type SourceSummary = Extract<PluginActionResultById['workflow.run.summaries'], { summaries: unknown }>['summaries'][number];

export type QaCheckout = Readonly<{
    key: string;
    target: NonNullable<ActionOptions['externalActionTarget']>;
}>;

export type QaHome = Readonly<{
    key: string;
    hostApi: Pick<UiHost, 'executeAction'>;
    checkouts: readonly QaCheckout[];
}>;

type QaPurpose = 'test' | 'suite';
type QaSavedDefinition = SavedDefinition & Readonly<{
    purpose: QaPurpose;
    /** Missing until the summary is available; null means there has been no Run. */
    lastRun?: SourceSummary['lastRun'];
}>;

type QaRepositoryTest = Extract<RepoDefinition, { status: 'available' }> & Readonly<{ purpose: QaPurpose }>;
type QaRepositoryIssue = Exclude<RepoDefinition, { status: 'available' }>;

type QaAccountOverview = Readonly<{
    definitions: readonly QaSavedDefinition[];
    needsYou: readonly Readonly<{ definitionId: string; runId: string; count: number }>[];
    runSummariesError?: unknown;
}>;

type QaCheckoutOverview = Readonly<{
    definitions: readonly QaRepositoryTest[];
    issues: readonly QaRepositoryIssue[];
    truncated: boolean;
}>;

type ReadResult<T> = T | Readonly<{ error: unknown }>;

export type QaHomeOverview = Readonly<{
    key: string;
    account: ReadResult<QaAccountOverview>;
    checkouts: readonly (Readonly<{ key: string }> & ReadResult<QaCheckoutOverview>)[];
}>;

// Both list surfaces use the definition's authored purpose. A Workflow with no
// projected purpose cannot be classified by the catalog.
function readPurpose(row: object): QaPurpose | undefined {
    if ('purpose' in row && (row.purpose === 'test' || row.purpose === 'suite')) return row.purpose;
    return undefined;
}

async function readSource<T>(read: () => Promise<T>): Promise<ReadResult<T>> {
    try {
        return await read();
    } catch (error) {
        return { error };
    }
}

async function readAccount(home: QaHome, signal?: AbortSignal): Promise<QaAccountOverview> {
    const definitions: QaSavedDefinition[] = [];
    let cursor: DefinitionList['nextCursor'];
    do {
        signal?.throwIfAborted();
        const page = await home.hostApi.executeAction('workflow.definition.list', cursor ? { cursor } : {}, { signal });
        for (const definition of page.definitions) {
            const purpose = readPurpose(definition);
            if (purpose) definitions.push({ ...definition, purpose });
        }
        cursor = page.nextCursor;
    } while (cursor);

    const summaries = new Map<string, SourceSummary>();
    let pending = definitions.map(definition => definition.definitionId);
    const summaryRead = await readSource(async () => {
        while (pending.length > 0) {
            signal?.throwIfAborted();
            const page = await home.hostApi.executeAction('workflow.run.summaries', {
                sourceArtifactIds: pending, recent: 1,
            }, { signal });
            if (!('summaries' in page)) throw new Error('Missing Workflow source summaries');
            for (const summary of page.summaries) summaries.set(summary.sourceArtifactId, summary);
            pending = page.remainingSourceArtifactIds;
        }
    });

    // The summary owner is also the join point for authored outcomes and
    // checkout identity once the Action supplies them.
    const needsYou: QaAccountOverview['needsYou'][number][] = [];
    const withRuns = definitions.map(definition => {
        const summary = summaries.get(definition.definitionId);
        if (!summary) return definition;
        if (summary.needsYouRunId) {
            needsYou.push({ definitionId: definition.definitionId, runId: summary.needsYouRunId, count: summary.needsYouCount });
        }
        return { ...definition, lastRun: summary.lastRun };
    });
    return { definitions: withRuns, needsYou, ...(summaryRead ? { runSummariesError: summaryRead.error } : {}) };
}

async function readCheckout(home: QaHome, checkout: QaCheckout, signal?: AbortSignal): Promise<QaCheckoutOverview> {
    const page = await home.hostApi.executeAction('workflow.definition.list', { includeRepo: true }, {
        signal, externalActionTarget: checkout.target, machineAvailability: 'current',
    });
    const definitions: QaRepositoryTest[] = [];
    const issues: QaRepositoryIssue[] = [];
    for (const definition of page.repoWorkflows ?? []) {
        if (definition.status !== 'available') {
            issues.push(definition);
            continue;
        }
        const purpose = readPurpose(definition);
        if (purpose) definitions.push({ ...definition, purpose });
    }
    return { definitions, issues, truncated: page.repoWorkflowsTruncated === true };
}

export async function readQaOverview(
    homes: readonly QaHome[],
    options: Readonly<{ active: boolean; signal?: AbortSignal }>,
): Promise<readonly QaHomeOverview[]> {
    if (!options.active || options.signal?.aborted) return [];
    return await Promise.all(homes.map(async home => {
        const [account, checkouts] = await Promise.all([
            readSource(() => readAccount(home, options.signal)),
            Promise.all(home.checkouts.map(async checkout => ({
                key: checkout.key,
                ...await readSource(() => readCheckout(home, checkout, options.signal)),
            }))),
        ]);
        return { key: home.key, account, checkouts };
    }));
}
