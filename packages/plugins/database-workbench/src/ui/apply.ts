import { DATABASE_EDITS_APPLY_ACTION_ID_V1 } from '@happier-dev/database-protocol';
import { type DatabaseDescriptorV1, type DatabaseRelationV1 } from '@happier-dev/plugin-sdk/database';
import type { PluginUiActionControlController } from '@happier-dev/plugin-sdk/ui';
import { databaseActionLocalIdV1 } from '@happier-dev/plugin-sdk/actions';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import type { createStagedEdits } from './drafts.js';
import type { WorkbenchApplyOutcome, WorkbenchChange, WorkbenchClient, WorkbenchControlBinding } from './models.js';
import { databaseActionSettlement } from './actionSettlement.js';

type ApplyHost = Readonly<{
    drafts: ReturnType<typeof createStagedEdits<WorkbenchChange>>;
    readChanges(): readonly WorkbenchChange[];
    draftKey(change: WorkbenchChange): string;
    target(targetKey: string): DatabaseDescriptorV1;
    client: Pick<WorkbenchClient, 'writeDemandSubscriptionId'>;
    isClosed(): boolean;
    blocksApply(): boolean;
    holdPageForWrite(): ((committed: boolean) => Promise<void> | undefined) | undefined;
    onOutcome(value: WorkbenchApplyOutcome | undefined): void;
}>;

export function projectStagedApplyInput(client: Pick<WorkbenchClient, 'writeDemandSubscriptionId'>,
    target: DatabaseDescriptorV1['target'], relation: DatabaseRelationV1, changes: readonly WorkbenchChange[]) {
    const subscriptionId = client.writeDemandSubscriptionId?.(target);
    return projectNativeJsonValueForTransport({ operation: 'edits.apply', target, relation, changes: changes.map(item => item.change),
        ...(subscriptionId === undefined ? {} : { subscriptionId }) });
}

export function createApplyControl(host: ApplyHost, targetKey: string, relation: DatabaseRelationV1): WorkbenchControlBinding {
    let submitted: readonly WorkbenchChange[] = [];
    let releasePage: ReturnType<ApplyHost['holdPageForWrite']>;
    function submittedInserts() {
        return submitted.filter(item => item.change.kind === 'insert').map(host.draftKey);
    }
    const controller: PluginUiActionControlController = {
        prepare({ signal }) {
            if (host.isClosed() || signal.aborted || submitted.length || host.blocksApply()) return null;
            submitted = host.readChanges();
            if (!submitted.length) return null;
            const target = host.target(targetKey).target;
            const input = projectStagedApplyInput(host.client, target, relation, submitted);
            releasePage = host.holdPageForWrite();
            host.onOutcome(undefined);
            return { input };
        },
        onSettled(execution) {
            if (host.isClosed()) return;
            const settled = databaseActionSettlement(execution, 'edits.apply');
            const finishPage = releasePage;
            releasePage = undefined;
            if (settled.status === 'success') {
                const result = settled.result;
                if (result.ok && result.operation === 'edits.apply') {
                    const publish = () => {
                        if (host.isClosed()) return;
                        host.drafts.takeBackMany(submitted.filter(item => host.drafts.get(host.draftKey(item)) === item).map(host.draftKey));
                        submitted = [];
                        host.onOutcome({ kind: 'applied', count: String(BigInt(result.inserted) + BigInt(result.updated) + BigInt(result.deleted)), at: new Date().toISOString() });
                    };
                    const replacement = finishPage?.(true);
                    if (replacement) void replacement.then(publish);
                    else publish();
                    return;
                }
                if (!result.ok && result.status === 'conflict') {
                    host.onOutcome({ kind: 'conflict', rowKey: submitted[result.changeIndex]!.rowKey, why: result.reason });
                } else if (!result.ok && result.status === 'outcome_unknown') {
                    host.onOutcome({ kind: 'unknown', failure: result, submittedInserts: submittedInserts() });
                } else if (!result.ok) {
                    const cause = result.status === 'failed' && result.cause?.source === 'engine' ? result.cause : undefined;
                    const rowKey = cause?.statementIndex === undefined ? undefined : submitted[cause.statementIndex]?.rowKey;
                    host.onOutcome({ kind: 'refused', failure: result, ...(rowKey !== undefined && { rowKey }),
                        ...(cause?.constraint && { constraint: cause.constraint }) });
                }
            } else if (settled.status === 'outcomeUnknown') {
                host.onOutcome({ kind: 'unknown', execution: settled, submittedInserts: submittedInserts() });
            } else if (settled.status === 'error') {
                host.onOutcome({ kind: 'refused', execution: settled });
            }
            finishPage?.(false);
            submitted = [];
        },
    };
    return { action: databaseActionLocalIdV1(DATABASE_EDITS_APPLY_ACTION_ID_V1), controller };
}
