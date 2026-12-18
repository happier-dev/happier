import type { ManagedMachineActionInputV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import type { ActionApprovalRegistration } from '@/components/approvals/actionApprovalContinuation';
import { readServerAccountScopeOwnerLifetime, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { stableJsonStringify } from '@/utils/json/stableJsonStringify';
import { readMachineProvisionerCredentialPurposeSelectorPathsV1, type MachineProvisionerCheckResultV1, type MachineProvisionerContributionV1 } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { readInputPath } from '@happier-dev/protocol/inputs/inputPredicates';
import { writeInputPath } from '@happier-dev/protocol/inputs/inputFieldRuntime';
import { projectManagedProvisionerFailure, type createManagedProvisionerClient, type ManagedProvisionerReadResult } from './managedProvisionerClient';

type CheckInput = Extract<ManagedMachineActionInputV1<'machines.provisioners.check'>, { contribution: unknown }>;
type AvailabilityResult = ManagedProvisionerReadResult<MachineProvisionerCheckResultV1>;
type Check = Readonly<{ nativeInput: CheckInput; occurrenceId: string }>;
type Reader = (approval: ActionApprovalRegistration) => void;
type ReadInput = Readonly<{
    binding: ServerCredentialAccountScopeBinding; client: ReturnType<typeof createManagedProvisionerClient>;
    signal: AbortSignal; onApprovalPending: Reader;
}>;
type Operation = { abort: AbortController; remaining: number; approval?: ActionApprovalRegistration; readers: Set<{ notify: Reader }> };
type Entry = {
    input: CheckInput; abort: AbortController; operation: Operation; result: Promise<AvailabilityResult>;
};
const availability = new WeakMap<ServerAccountScopeLifetime, Map<string, Entry>>();
const aborted = { kind: 'failed', code: 'aborted' } as const;
const invalid = { kind: 'failed', code: 'invalid_action_output' } as const;

function retireEntry(entry: Entry) {
    entry.abort.abort();
    if (--entry.operation.remaining === 0) entry.operation.abort.abort();
}

/** Availability depends on declared credential qualifiers, never unrelated launch choices. */
export function qualifyManagedProvisionerAvailabilityInput(nativeInput: CheckInput,
    provisioner: Pick<MachineProvisionerContributionV1, 'credentialPurposeRequirements'> | undefined, selectors: unknown): CheckInput {
    const paths = provisioner?.credentialPurposeRequirements?.flatMap(requirement =>
        readMachineProvisionerCredentialPurposeSelectorPathsV1(provisioner, requirement.purpose)) ?? [];
    if (paths.length === 0) return nativeInput;
    let qualifiers: Record<string, unknown> = {};
    for (const path of paths) {
        const value = readInputPath(selectors, path);
        if (value !== undefined) qualifiers = writeInputPath(qualifiers, path, value);
    }
    return { ...nativeInput, selectors: qualifiers as NonNullable<CheckInput['selectors']> };
}

/** Picker, deep links and configuration consume one answer for the exact installed occurrence. */
export function readManagedProvisionerAvailability(input: ReadInput & Check): Promise<AvailabilityResult> {
    return readManagedProvisionerAvailabilities(input, [input])[0]!;
}

export function readManagedProvisionerAvailabilities(input: ReadInput, checks: readonly Check[]): Promise<AvailabilityResult>[] {
    const owner = readServerAccountScopeOwnerLifetime(input.binding);
    if (input.signal.aborted || !input.binding.isCurrent() || !owner.isCurrent()) return checks.map(() => Promise.resolve(aborted));
    const entries = availability.get(owner) ?? new Map<string, Entry>();
    if (!availability.has(owner)) {
        availability.set(owner, entries);
        owner.onRetire(() => { for (const entry of entries.values()) retireEntry(entry); entries.clear(); });
    }
    const keyed = checks.map(check => ({ key: stableJsonStringify([check.occurrenceId, check.nativeInput]), nativeInput: check.nativeInput }));
    const groups = new Map<string, Map<string, CheckInput>>();
    for (const { key, nativeInput } of keyed) {
        if (entries.has(key)) continue;
        const { homeId, controller, credentials, selectors } = nativeInput;
        const groupKey = controller && credentials === undefined && selectors === undefined
            ? stableJsonStringify([homeId, controller]) : key;
        let group = groups.get(groupKey);
        if (!group) groups.set(groupKey, group = new Map());
        group.set(key, nativeInput);
    }
    for (const group of groups.values()) {
        const operation: Operation = { abort: new AbortController(), remaining: group.size, readers: new Set() };
        const options = { signal: operation.abort.signal, onApprovalPending: (approval: ActionApprovalRegistration) => {
            operation.approval = approval;
            for (const notify of new Set(Array.from(operation.readers, reader => reader.notify))) notify(approval);
        } };
        const first = group.values().next().value!;
        const read = async (): Promise<readonly AvailabilityResult[]> => {
            if (group.size === 1 || !first.controller) return [await input.client.readCheck(first, options)];
            const result = await input.client.read('machines.provisioners.check', { homeId: first.homeId, controller: first.controller,
                contributions: Array.from(group.values(), check => check.contribution) }, options);
            if (result.kind === 'failed') return Array.from(group.values(), () => result);
            if (!('checks' in result.value) || result.value.checks.length !== group.size) return [];
            return result.value.checks.map(check => check.ok ? { kind: 'succeeded', value: check.result }
                : projectManagedProvisionerFailure(check.errorCode, check.details, check.requestId, check.failureCause));
        };
        const results = read().finally(() => { operation.approval = undefined; });
        let index = 0;
        for (const [key, nativeInput] of group) {
            const row = index++;
            const entry: Entry = { input: nativeInput, abort: new AbortController(), operation,
                result: results.then(batch => batch[row] ?? invalid).then(result => {
                    // A transport/approval failure is not an availability answer.
                    if (result.kind === 'failed' && entries.get(key) === entry) entries.delete(key);
                    return result;
                }, error => { if (entries.get(key) === entry) entries.delete(key); throw error; }),
            };
            entries.set(key, entry);
        }
    }
    return keyed.map(({ key }) => {
        const selected = entries.get(key)!;
        const { operation } = selected;
        const reader = { notify: input.onApprovalPending };
        if (operation.approval && !Array.from(operation.readers).some(other => other.notify === reader.notify)) reader.notify(operation.approval);
        operation.readers.add(reader);
        return new Promise((resolve, reject) => {
            const release = () => {
                input.signal.removeEventListener('abort', cancel);
                selected.abort.signal.removeEventListener('abort', cancel);
                operation.readers.delete(reader);
            };
            const cancel = () => {
                release();
                if (operation.readers.size === 0 && operation.approval && entries.get(key) === selected) {
                    for (const [operationKey, entry] of entries) {
                        if (entry.operation !== operation) continue;
                        entries.delete(operationKey);
                        retireEntry(entry);
                    }
                }
                resolve(aborted);
            };
            input.signal.addEventListener('abort', cancel, { once: true });
            selected.abort.signal.addEventListener('abort', cancel, { once: true });
            selected.result.then(result => { release(); resolve(result); }, error => { release(); reject(error); });
        });
    });
}

/** Repairs and an explicit refresh ask again; editing launch options does not. */
export function refreshManagedProvisionerAvailability(binding: ServerCredentialAccountScopeBinding,
    input: Pick<CheckInput, 'homeId' | 'controller'> & Readonly<{ contribution?: CheckInput['contribution']; includeAccount?: boolean }>) {
    const entries = availability.get(readServerAccountScopeOwnerLifetime(binding));
    if (!entries) return;
    const controllerKey = stableJsonStringify(input.controller);
    const contributionKey = input.contribution && stableJsonStringify(input.contribution);
    for (const [key, entry] of entries) {
        if (entry.input.homeId !== input.homeId) continue;
        if (!(input.includeAccount && !entry.input.controller) && stableJsonStringify(entry.input.controller) !== controllerKey) continue;
        if (contributionKey && stableJsonStringify(entry.input.contribution) !== contributionKey) continue;
        entries.delete(key);
        retireEntry(entry);
    }
}
