import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import {
    findWorkflowBlock,
    updateWorkflowBlock,
} from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import type { WorkflowCodeLeafV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { StatusPill } from '@/components/ui/status/StatusPill';
import { Text, TextInput } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';

import {
    type WorkflowEditorDraftStore,
    useWorkflowEditorSelector,
} from '../workflowEditorDraftStore';

const readDraft = (draft: WorkflowEditorDraft) => draft;

export type CodeStepDetectedToolsV1 = Readonly<{
    happierActions: readonly string[];
    mcpTools: readonly string[];
    all: readonly string[];
}>;

/**
 * Visibility-only static extractor for `happier.*` and `mcp.<server>.<tool>` calls
 * inside a `kind: 'code'` step script. Strictly for transparency in the 3-column
 * Step I/O overlay — never an allowlist or frozen-tool gate (PLAN-D1 r2 §9).
 */
export function extractUiCodeStepToolReferences(code: string): CodeStepDetectedToolsV1 {
    const stripped = code
        .replace(/\/\*[\s\S]*?\*\//g, ' ')
        .replace(/\/\/[^\n]*/g, '');
    const happierSeen = new Set<string>();
    const mcpSeen = new Set<string>();

    for (const match of stripped.matchAll(/\bhappier((?:\.[A-Za-z_$][\w$-]*)+)/g)) {
        const actionId = match[1]?.slice(1);
        if (actionId) happierSeen.add(actionId);
    }
    for (const match of stripped.matchAll(/\bmcp\.([A-Za-z_$][\w$-]*)\.([A-Za-z_$][\w$-]*)/g)) {
        const server = match[1];
        const tool = match[2];
        if (server && tool) mcpSeen.add(`mcp.${server}.${tool}`);
    }

    const happierActions = [...happierSeen];
    const mcpTools = [...mcpSeen];
    return {
        happierActions,
        mcpTools,
        all: [...happierActions, ...mcpTools],
    };
}

/**
 * Honest placement and compute disclosure for `kind: 'code'` steps.
 * Never claims "free" or general hosted read Actions.
 */
export function formatCodeStepPlacementDisclosure(params: Readonly<{
    placement: 'machine' | 'sandbox';
    machineLabel?: string | null;
}>): string {
    if (params.placement === 'sandbox') {
        return 'Uses sandbox compute · ordinary Sandbox access · per-call approvals apply';
    }
    const target = params.machineLabel?.trim() ? params.machineLabel.trim() : 'your Machine';
    return `Runs on ${target} · ordinary Machine access · per-call approvals apply`;
}

/**
 * 3-column Step I/O overlay centre tab for `kind: 'code'` steps (PLAN-D1 U3):
 * - Honest placement/cost badge
 * - JavaScript code editor receiving `{ input, steps, trigger, tools, happier, mcp, console, signal }`
 * - User-adjustable timeout (seconds)
 * - Visibility-only detected tools list
 */
export function WorkflowStepIoCodeTab(
    props: Readonly<{
        draftStore: WorkflowEditorDraftStore;
        blockId: string;
        onChange: (
            next: WorkflowEditorDraft,
            label?: string,
            committed?: boolean,
        ) => void;
        editable: boolean;
        placement?: 'machine' | 'sandbox';
        machineLabel?: string | null;
        testIDPrefix: string;
    }>,
): React.ReactElement | null {
    const { draftStore, blockId, onChange, editable, testIDPrefix } = props;
    const draft = useWorkflowEditorSelector(draftStore, readDraft);
    const block = findWorkflowBlock(draft, blockId);
    if (block === null || block.kind !== 'code') return null;

    return (
        <CodeTabBody
            draftStore={draftStore}
            block={block}
            onChange={onChange}
            editable={editable}
            placement={props.placement ?? 'machine'}
            machineLabel={props.machineLabel}
            testIDPrefix={testIDPrefix}
        />
    );
}

function CodeTabBody(
    props: Readonly<{
        draftStore: WorkflowEditorDraftStore;
        block: WorkflowCodeLeafV1;
        onChange: (
            next: WorkflowEditorDraft,
            label?: string,
            committed?: boolean,
        ) => void;
        editable: boolean;
        placement: 'machine' | 'sandbox';
        machineLabel?: string | null;
        testIDPrefix: string;
    }>,
): React.ReactElement {
    const { draftStore, block, onChange, editable, placement, machineLabel, testIDPrefix } = props;
    const detected = React.useMemo(
        () => extractUiCodeStepToolReferences(block.code),
        [block.code],
    );
    const disclosure = formatCodeStepPlacementDisclosure({ placement, machineLabel });
    const timeoutSeconds = Math.max(1, Math.round((block.timeoutMs ?? 30_000) / 1000));

    const writeCode = React.useCallback(
        (update: (current: WorkflowCodeLeafV1) => WorkflowCodeLeafV1, label: string) => {
            onChange(
                updateWorkflowBlock(draftStore.get(), block.id, (current) =>
                    current.kind === 'code' ? update(current) : current,
                ),
                label,
                true,
            );
        },
        [block.id, draftStore, onChange],
    );

    return (
        <View style={styles.root} testID={`${testIDPrefix}-code-tab`}>
            <ItemGroup
                title="Execution placement"
                description={disclosure}
            >
                <SectionContentRow>
                    <View style={styles.badgeRow}>
                        <StatusPill
                            testID={`${testIDPrefix}-code-placement`}
                            variant="neutral"
                            label={placement === 'sandbox' ? 'Uses sandbox compute' : `Runs on ${machineLabel?.trim() || 'your Machine'}`}
                        />
                    </View>
                </SectionContentRow>
            </ItemGroup>

            <ItemGroup
                title="JavaScript"
                description="Receives { input, steps, trigger, tools, happier, mcp, console, signal } and returns JSON."
            >
                <SectionContentRow>
                    <TextInput
                        testID={`${testIDPrefix}-code-editor`}
                        editable={editable}
                        multiline
                        value={block.code}
                        onChangeText={(nextCode) => writeCode((current) => ({ ...current, code: nextCode }), 'Edit code')}
                        placeholder='return { outcome: "no_work", summary: "Nothing to do" };'
                        style={styles.codeInput}
                    />
                </SectionContentRow>
            </ItemGroup>

            <ItemGroup
                title="Timeout (seconds)"
                description="Hard-kills the child process if the script does not settle in time."
            >
                <SectionContentRow>
                    <TextInput
                        testID={`${testIDPrefix}-code-timeout`}
                        editable={editable}
                        keyboardType="numeric"
                        value={String(timeoutSeconds)}
                        onChangeText={(raw) => {
                            const parsed = Number.parseInt(raw.trim(), 10);
                            if (Number.isFinite(parsed) && parsed > 0) {
                                writeCode((current) => ({ ...current, timeoutMs: parsed * 1000 }), 'Edit timeout');
                            }
                        }}
                        style={styles.timeoutInput}
                    />
                </SectionContentRow>
            </ItemGroup>

            <ItemGroup
                title="Detected tools"
                description="Visibility only — normal per-call Action and MCP approvals apply at runtime."
            >
                <SectionContentRow>
                    {detected.all.length === 0 ? (
                        <Text testID={`${testIDPrefix}-code-tools-empty`} style={styles.mutedText}>
                            No happier.* or mcp.* calls detected in this script.
                        </Text>
                    ) : (
                        <View testID={`${testIDPrefix}-code-tools-list`} style={styles.toolsList}>
                            {detected.all.map((toolName) => (
                                <StatusPill
                                    key={toolName}
                                    variant="neutral"
                                    label={toolName}
                                />
                            ))}
                        </View>
                    )}
                </SectionContentRow>
            </ItemGroup>
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    root: {
        gap: theme.space.s12,
    },
    badgeRow: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: theme.space.s4,
    },
    codeInput: {
        ...Typography.mono(),
        minHeight: 160,
        color: theme.colors.text.primary,
        backgroundColor: theme.colors.surface.base,
        borderRadius: theme.borderRadius.md,
        padding: theme.space.s8,
        textAlignVertical: 'top',
    },
    timeoutInput: {
        ...Typography.variant('body'),
        color: theme.colors.text.primary,
        backgroundColor: theme.colors.surface.base,
        borderRadius: theme.borderRadius.sm,
        paddingHorizontal: theme.space.s8,
        paddingVertical: theme.space.s4,
        width: 120,
    },
    toolsList: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: theme.space.s4,
    },
    mutedText: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
}));
