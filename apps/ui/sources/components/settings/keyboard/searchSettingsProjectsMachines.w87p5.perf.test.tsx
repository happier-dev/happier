import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CoreMachineRoleIdV1Schema } from '@happier-dev/protocol/machines/roles/machineRolesV1';
import { renderScreen, standardCleanup } from '@/dev/testkit';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

function createCountingArrayProxy<T>(items: readonly T[], counter: { reads: number }): readonly T[] {
    return new Proxy(items as T[], {
        get(target, prop, receiver) {
            if (typeof prop === 'string' && /^\d+$/.test(prop)) {
                counter.reads += 1;
            }
            return Reflect.get(target, prop, receiver);
        },
    });
}

afterEach(() => {
    standardCleanup();
    vi.restoreAllMocks();
});

describe('W87-P5 Corridor 3: Search, Keyboard Shortcuts, Usage, Projects/Deployments, and Machines cost contracts', () => {
    it('W8: describeConversationSearchCoverage scans machines & failures once in O(M + F)', async () => {
        const { describeConversationSearchCoverage } = await import('@/components/appShell/search/conversationSearchCoverage');

        const reads = { reads: 0 };
        const machinesRaw = Array.from({ length: 120 }, (_, i) => ({
            machineId: `m-${i}`,
            status: (i % 4 === 0 ? 'partial' : i % 4 === 1 ? 'offline' : i % 4 === 2 ? 'outdated' : 'ok') as any,
        }));
        const failuresRaw = Array.from({ length: 40 }, (_, i) => ({
            machineId: `m-${i * 4}`,
            source: 'local',
        }));

        const text = describeConversationSearchCoverage({
            machines: createCountingArrayProxy(machinesRaw, reads) as any,
            failures: createCountingArrayProxy(failuresRaw, reads) as any,
            machineName: (id) => id,
        });

        expect(text.length).toBeGreaterThan(0);
        // Base HEAD scans machines 4x + failures.some per partial machine (~1,680+ reads).
        // Single-pass O(M + F) stays <= 300 reads!
        expect(reads.reads).toBeLessThan(300);
    });

    it('W9: buildKeyboardShortcutSettingsModel resolves bindings once per command and buckets groups in O(C)', async () => {
        const registry = await import('@/keyboard/runtime');
        const { resolveKeyboardCommands } = await import('@/keyboard/commands');
        const { buildKeyboardShortcutSettingsModel } = await import('./keyboardShortcutsSettingsModel');

        const allCommands = resolveKeyboardCommands({});
        expect(allCommands.length).toBeGreaterThan(10);
        const effectiveSpy = vi.spyOn(registry, 'getEffectiveKeyboardBindings');

        const model = buildKeyboardShortcutSettingsModel({
            commands: allCommands,
            settings: {
                keyboardShortcutDisabledCommandIdsV1: [],
                keyboardShortcutOverridesV1: {},
                keyboardSingleKeyShortcutsEnabled: false,
            },
            platform: 'macos',
            surface: 'web',
            webHost: 'browser',
        });
        const effectiveCalls = effectiveSpy.mock.calls.length;
        effectiveSpy.mockRestore();

        expect(model.commandRows.length).toBe(allCommands.length);
        expect(model.commandGroups.length).toBeGreaterThan(0);
        // Base HEAD calls getEffectiveKeyboardBindings 4x per command (4 * N calls)!
        // Single-pass resolves each non-overridden command ONCE (= N calls)!
        expect(effectiveCalls).toBe(allCommands.length);
    });

    it('W10: buildUsageCapacityRuns indexes pools by account key in O(A + sum(|pool.accountKeys|))', async () => {
        const { buildUsageCapacityRuns } = await import('@/components/settings/usage/widgets/UsageCapacityWidget');

        const reads = { reads: 0 };
        const accounts = Array.from({ length: 80 }, (_, i) => ({
            key: `acct-${i}`,
            accountId: `acct-${i}`,
            quotaExhausted: i % 5 === 0,
            source: 'live',
            windows: [],
        }));
        const pools = createCountingArrayProxy(
            Array.from({ length: 40 }, (_, p) => ({
                key: `pool-${p}`,
                accountKeys: createCountingArrayProxy(
                    Array.from({ length: 15 }, (_, k) => `acct-${(p * 2 + k) % 80}`),
                    reads,
                ),
            })),
            reads,
        );

        const runs = buildUsageCapacityRuns(
            accounts as any,
            pools as any,
            null,
            new Map(),
            1_700_000_000_000,
        );

        expect(runs.length).toBe(40);
        // Base HEAD scans pools.filter(p => p.accountKeys.includes(account.key)) for every account (~50,000+ reads!).
        // Pre-indexed O(A + sum(|pool.accountKeys|)) reads <= 2,000 elements!
        expect(reads.reads).toBeLessThan(2_000);
    });

    it('W11c: MachineRolesSection uses O(1) core-role Set lookup (zero Zod safeParse) and O(R) pre-grouped plugin parts', async () => {
        const safeParseSpy = vi.spyOn(CoreMachineRoleIdV1Schema, 'safeParse');
        const { groupMachineRolesForSection } = await import('@/components/machines/security/MachineRolesSection');

        const reads = { reads: 0 };
        const roles = createCountingArrayProxy(
            [
                ...Array.from({ length: 10 }, (_, i) => ({
                    id: i === 0 ? 'sessions' : `role-${i}`,
                    title: `Role ${i}`,
                    description: `Desc ${i}`,
                })),
                ...Array.from({ length: 80 }, (_, i) => ({
                    id: `plugin/part-${i}`,
                    title: `Part ${i}`,
                    description: `Part desc ${i}`,
                    partOf: i % 10 === 0 ? 'sessions' : `role-${i % 10}`,
                })),
            ],
            reads,
        );

        const grouped = groupMachineRolesForSection(roles as any);
        expect(grouped.switchable.length).toBe(10);
        expect(grouped.partsByRoleId.get('sessions')?.length).toBe(8);
        expect(safeParseSpy).not.toHaveBeenCalled();
        // Single O(R) pass over 90 roles!
        expect(reads.reads).toBeLessThan(200);
    });

    it('W11b: buildDeploymentReviewFileDiffs indexes current & proposed files in O(F) with exact order & parity', async () => {
        const { buildDeploymentReviewFileDiffs } = await import('@/components/projects/deployments/DeploymentAddReview');
        const reads = { reads: 0 };
        const currentFiles = createCountingArrayProxy(
            Array.from({ length: 100 }, (_, i) => ({ path: `cfg/file-${i}.yaml`, content: `old-${i}` })),
            reads,
        );
        const proposedFiles = createCountingArrayProxy(
            Array.from({ length: 100 }, (_, i) => ({ path: `cfg/file-${i + 20}.yaml`, content: `new-${i + 20}` })),
            reads,
        );
        const diffs = buildDeploymentReviewFileDiffs(currentFiles, proposedFiles);
        expect(diffs.length).toBe(120);
        expect(diffs[0]).toEqual({ path: 'cfg/file-0.yaml', oldText: 'old-0', newText: '' });
        expect(diffs[20]).toEqual({ path: 'cfg/file-20.yaml', oldText: 'old-20', newText: 'new-20' });
        expect(diffs[119]).toEqual({ path: 'cfg/file-119.yaml', oldText: '', newText: 'new-119' });
        // Base HEAD did currentFiles.find + proposedFiles.find per path (~14,000+ reads); Map index stays <= 220!
        expect(reads.reads).toBeLessThanOrEqual(220);
    });
});
