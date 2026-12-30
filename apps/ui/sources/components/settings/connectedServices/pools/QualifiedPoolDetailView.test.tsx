import * as React from 'react';
import { act } from 'react-test-renderer';
import { View } from 'react-native';
import type { ReactTestInstance } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reportPopoverContentLayout, withPopoverWebGlobals } from '@/dev/testkit/harness/popoverHarness';

import { SettingsPageHeader } from '@/components/settings/shell/SettingsPageHeader';
import { SurfaceAsOfLabel } from '@/components/ui/surfaces/SurfaceAsOfLabel';
import { CredentialShareButton } from '@/components/sharing/credentials/CredentialShareSheet';
import { PageHeaderMenu } from '@/components/ui/layout/PageHeaderEntityParts';
import { ServerCredentialAccountScopeBindingProvider } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { renderScreen } from '@/dev/testkit';
import { resolveAgentUiBehavior } from '@/agents/registry/registryUiBehavior';
import { presentConnectedAccountIdentity } from '@/sync/domains/connectedServices/maskAccountEmail';
import { t } from '@/text';
import type { QualifiedConnectedAccountUiGroup } from '@/sync/domains/connectedServices/qualifiedConnectedAccountUiSource';
import {
    ConnectedServiceAuthGroupPolicyV2Schema,
    type ConnectedServiceAuthGroupPolicyV2,
    type ConnectedServiceQuotaSnapshotV1} from '@happier-dev/protocol/connect/connected-service-schemas';
import {
    type QualifiedConnectedAccountRef,
} from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';

import type { PoolMemberRow } from './PoolMemberRow';
import { connectedEntitySubjectKeyV1 } from '@happier-dev/protocol/connect/connectedAccountPresentationRowsV1';
import { EntityFlatReorderList } from '@/components/ui/treeDragDrop/ui/EntityFlatReorder';
import { storage } from '@/sync/domains/state/storageStore';
import {
    buildPoolQuotaLimitCandidates,
    QualifiedPoolDetailView,
    type PoolMemberQuota,
    type QualifiedPoolDetailAccount,
    type QualifiedPoolDetailMutations,
} from './QualifiedPoolDetailView';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let restorePopoverGlobals: (() => void) | undefined;
const initialScope = storage.getState().profileScope;
beforeEach(() => { restorePopoverGlobals = withPopoverWebGlobals(); });
afterEach(async () => {
    await act(async () => storage.setState({ profileScope: initialScope }));
    restorePopoverGlobals?.();
});

const modalSpies = vi.hoisted(() => ({
    prompt: vi.fn(),
    confirm: vi.fn(),
    alert: vi.fn(),
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    return createReanimatedModuleMock();
});

vi.mock('react-native-gesture-handler', async () => {
    const { createGestureHandlerMock } = await import('@/dev/testkit/mocks/gestureHandler');
    return createGestureHandlerMock();
});

vi.mock('react-native-worklets', () => ({
    scheduleOnRN: (fn: (...args: unknown[]) => void, ...args: unknown[]) => fn(...args),
}));

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({
        spies: {
            prompt: modalSpies.prompt as never,
            confirm: modalSpies.confirm as never,
            alert: modalSpies.alert as never,
        },
    }).module;
});

const SERVICE = { pluginId: 'acme.accounts', localId: 'openai-codex' } as const;

function accountRef(accountId: string): QualifiedConnectedAccountRef {
    return { service: { ...SERVICE }, accountId };
}

function policy(
    overrides: Partial<ConnectedServiceAuthGroupPolicyV2> = {},
): ConnectedServiceAuthGroupPolicyV2 {
    return { ...ConnectedServiceAuthGroupPolicyV2Schema.parse({}), ...overrides };
}

/** Members intentionally out of priority order so ordering is proven, not luck. */
function createGroup(
    overrides: Partial<QualifiedConnectedAccountUiGroup> = {},
): QualifiedConnectedAccountUiGroup {
    return {
        ref: { service: { ...SERVICE }, groupId: 'primary' },
        displayName: 'Team pool',
        policy: policy(),
        activeAccountId: 'work',
        revision: {
            protocol: 'v4',
            incarnation: 'qualified-group-row-primary',
            generation: 2,
            runtimeStateRevision: 1,
        },
        state: { status: 'ready' },
        members: [
            { ref: accountRef('backup'), priority: 200, enabled: true, state: {} },
            { ref: accountRef('work'), priority: 100, enabled: true, state: {} },
        ],
        ...overrides,
    };
}

const ACCOUNTS: ReadonlyArray<QualifiedPoolDetailAccount> = [
    {
        ref: accountRef('work'),
        displayName: 'Work workspace',
        providerIdentity: { email: 'work@example.com' },
        status: 'connected',
    },
    { ref: accountRef('backup'), displayName: 'backup@example.com', status: 'connected' },
    { ref: accountRef('spare'), displayName: 'spare@example.com', status: 'connected' },
];

type PatchMemberInput = Parameters<QualifiedPoolDetailMutations['patchMember']>[0];

const mutationResults = {
    patchMember: [] as QualifiedConnectedAccountUiGroup[],
    addMember: [] as QualifiedConnectedAccountUiGroup[],
    removeMember: [] as QualifiedConnectedAccountUiGroup[],
};

const patch = vi.fn<QualifiedPoolDetailMutations['patch']>();
const patchMember = vi.fn<QualifiedPoolDetailMutations['patchMember']>();
const addMember = vi.fn<QualifiedPoolDetailMutations['addMember']>();
const removeMember = vi.fn<QualifiedPoolDetailMutations['removeMember']>();
const setActiveAccount = vi.fn<QualifiedPoolDetailMutations['setActiveAccount']>();
const deleteGroup = vi.fn<QualifiedPoolDetailMutations['delete']>();

function createMutations(): QualifiedPoolDetailMutations {
    return {
        mutating: false,
        patch,
        patchMember,
        addMember,
        removeMember,
        setActiveAccount,
        delete: deleteGroup,
    };
}

async function flush(times = 8): Promise<void> {
    for (let index = 0; index < times; index += 1) {
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
    }
}

type ViewOverrides = Partial<Omit<React.ComponentProps<typeof QualifiedPoolDetailView>, 'group' | 'mutations'>>;

async function renderPoolDetail(
    overrides: Partial<QualifiedConnectedAccountUiGroup> = {},
    viewOverrides: ViewOverrides = {},
) {
    const group = createGroup(overrides);
    const props: React.ComponentProps<typeof QualifiedPoolDetailView> = {
        accounts: ACCOUNTS,
        serviceLabel: 'Codex',
        now: NOW,
        ...viewOverrides,
        group,
        mutations: createMutations(),
    };
    const screen = await renderScreen(
        <QualifiedPoolDetailView {...props} />,
    );
    await flush(2);
    return { screen, group, props };
}

it.each(['claude-subscription', 'anthropic'].flatMap((localId) =>
    [undefined, false, true].map((currentValue) => ({ localId, currentValue })),
))('edits native usage-limit waiting for $localId ($currentValue) through the qualified pool mutation', async ({ localId, currentValue }) => {
    const service = { pluginId: 'happier.agent.claude', localId };
    const { screen, group } = await renderPoolDetail({
        ref: { service, groupId: 'primary' },
        policy: policy(currentValue === undefined ? {} : { nativeUsageLimitContinuation: currentValue }),
    }, { poolSettings: resolveAgentUiBehavior('claude').connectedServices?.poolSettings });
    const toggle = screen.findByTestId('connected-services-pool-detail:claude-auto-continue:toggle');
    expect(toggle).not.toBeNull();
    expect(toggle?.props.value).toBe(currentValue === true);
    await act(async () => { toggle?.props.onValueChange(currentValue !== true); });
    expect(patch).toHaveBeenCalledWith({ group, policy: { nativeUsageLimitContinuation: currentValue !== true } });
});

it('keeps native usage-limit waiting disabled when fallback controls are unavailable', async () => {
    const { screen } = await renderPoolDetail({
        ref: { service: { pluginId: 'happier.agent.claude', localId: 'claude-subscription' }, groupId: 'primary' },
    }, { poolSettings: resolveAgentUiBehavior('claude').connectedServices?.poolSettings, fallbackControlsEnabled: false });
    const toggle = screen.findByTestId('connected-services-pool-detail:claude-auto-continue:toggle');
    expect(toggle?.props.disabled).toBe(true);
    expect(toggle?.props.onValueChange).toBeUndefined();
});

it('does not lend native usage-limit waiting to another plugin with the same service name', async () => {
    const { screen } = await renderPoolDetail({
        ref: { service: { pluginId: 'acme.accounts', localId: 'claude-subscription' }, groupId: 'primary' },
    }, { poolSettings: resolveAgentUiBehavior('claude').connectedServices?.poolSettings });
    expect(screen.findByTestId('connected-services-pool-detail:claude-auto-continue:toggle')).toBeNull();
});

it('keeps an empty pool focused on adding its first members rather than unusable policy controls', async () => {
    const { screen } = await renderPoolDetail({ members: [], activeAccountId: null });
    expect(screen.findByTestId('connected-services-pool-detail:no-members')).not.toBeNull();
    expect(screen.findByTestId('connected-services-pool-detail:auto-switch:toggle')).toBeNull();
    expect(screen.findByTestId('connected-services-pool-detail:strategy')).toBeNull();
});
it('keeps the pool summary on a phone and offers its operations as one menu: Share, Rename, Switch, Delete', async () => {
    const setDefault = vi.fn();
    const share = { kind: 'connected_pool' as const, serverId: 'server-a', service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, groupId: 'pool-1' };
    // Share is offered only for a Home this device has an Account on (the share action's own owner).
    const screen = await renderScreen(
        <ServerCredentialAccountScopeBindingProvider serverId="server-a" state={{ resolution: { kind: 'bound', scope: { serverId: 'server-a', accountId: 'account-a' } }, binding: null }}>
            <QualifiedPoolDetailView
                accounts={ACCOUNTS}
                serviceLabel="Codex"
                now={NOW}
                agentDefaults={{ choices: [{ agentId: 'codex', title: 'Codex', isDefault: true }], setDefault }}
                shareSource={share}
                group={createGroup({ policy: policy({ strategy: 'priority', autoSwitch: true }) })}
                mutations={createMutations()}
            />
        </ServerCredentialAccountScopeBindingProvider>,
    );
    await flush(2);
    act(() => screen.findHostByTestId('connected-services-pool-detail')?.props.onLayout?.({ nativeEvent: { layout: { width: 390, height: 800, x: 0, y: 0 } } }));
    // "Left across the pool" stays on a phone.
    expect(screen.findByTestId('connected-services-pool-detail:left:none')).not.toBeNull();
    const header = screen.findAllByType(SettingsPageHeader)[0]!.props;
    // No filled Rename primary: renaming is a rare operation in the menu.
    expect(header.primaryAction).toBeUndefined();
    // One alignment: the title block keeps the page's leading edge, like the sections under it.
    expect(header.compactPresentation).toBeUndefined();
    // One real menu that the navigation fold lifts into rows: no Share button or second ⋯ beside it.
    const elements = (node: React.ReactNode): React.ReactElement[] => React.Children.toArray(node).flatMap((child) => {
        if (!React.isValidElement<{ children?: React.ReactNode }>(child)) return [];
        return [child, ...elements(child.props.children)];
    });
    const headerElements = elements(header.actions as React.ReactNode);
    expect(headerElements.filter((element) => element.type === CredentialShareButton)).toHaveLength(0);
    const menus = headerElements.filter((element) => element.type === PageHeaderMenu) as React.ReactElement<React.ComponentProps<typeof PageHeaderMenu>>[];
    expect(menus).toHaveLength(1);
    expect(headerElements.filter((element) => element.type !== PageHeaderMenu && element.type !== View)).toHaveLength(0);
    expect(menus[0]!.props.actions.map((action) => action.id)).toEqual(['share', 'rename', 'switch', 'delete']);
    await act(async () => { await menus[0]!.props.actions.find((action) => action.id === 'switch')!.onSelect(); });
    expect(setActiveAccount).toHaveBeenCalledWith(expect.objectContaining({ account: expect.objectContaining({ accountId: 'backup' }) }));
    await screen.pressByTestIdAsync('connected-services-pool-detail:default-for');
    const defaultChoice = 'connected-services-pool-detail:default-for:agent:codex';
    await vi.waitFor(() => {
        act(() => reportPopoverContentLayout(screen, { width: 280, height: 180 }));
        expect(screen.findByTestId(defaultChoice)).not.toBeNull();
    });
    await screen.pressByTestIdAsync(defaultChoice);
    await vi.waitFor(() => expect(setDefault).toHaveBeenCalledWith('codex', false));
    expect(memberRows(screen)).toHaveLength(2);
});

const NOW = 1_800_000_000_000;
const MIN = 60_000;

function snapshot(profileId: string, meters: ReadonlyArray<Readonly<{ id: string; label: string; left: number; resetsInMs: number }>>, extra: Partial<ConnectedServiceQuotaSnapshotV1> = {}): ConnectedServiceQuotaSnapshotV1 {
    return {
        v: 1,
        serviceId: 'openai-codex',
        profileId,
        fetchedAt: NOW - MIN,
        staleAfterMs: 15 * MIN,
        planLabel: 'Pro',
        accountLabel: null,
        meters: meters.map((meter) => ({
            meterId: meter.id,
            label: meter.label,
            used: null,
            limit: null,
            remainingPct: meter.left,
            unit: 'percent',
            utilizationPct: 100 - meter.left,
            resetsAt: NOW + meter.resetsInMs,
            status: 'ok',
            details: {},
        })),
        ...extra,
    } as ConnectedServiceQuotaSnapshotV1;
}

function quota(entries: Readonly<Record<string, ConnectedServiceQuotaSnapshotV1 | null>>): Record<string, PoolMemberQuota> {
    return Object.fromEntries(Object.entries(entries).map(([accountId, value]) => [accountId, { snapshot: value, loading: false }]));
}

type Screen = Awaited<ReturnType<typeof renderPoolDetail>>['screen'];
type MemberRowProps = React.ComponentProps<typeof PoolMemberRow>;

function memberRows(screen: Screen): MemberRowProps[] {
    // The row's own element carries its actions and usage. Its nested Item reuses the test id.
    return screen.root
        .findAll((node) => /^connected-services-pool-detail:member:(?:team:)?[^:]+$/.test(String(node.props?.testID ?? ''))
            && Array.isArray(node.props?.actions) && node.props?.usage !== undefined)
        .map((node) => node.props as MemberRowProps);
}

function memberRow(screen: Screen, accountId: string): MemberRowProps {
    const row = memberRows(screen).find((candidate) => candidate.testID.endsWith(`:member:${accountId}`));
    if (!row) throw new Error(`no member row for "${accountId}"`);
    return row;
}

function memberAction(screen: Screen, accountId: string, suffix: string) {
    const action = memberRow(screen, accountId).actions.find((candidate) => candidate.id.endsWith(`:${suffix}`));
    if (!action) throw new Error(`no "${suffix}" action for "${accountId}"`);
    return action;
}

function itemProps(screen: Screen, testID: string): Record<string, any> {
    const node = screen.root.findAll((candidate) => candidate.props?.testID === testID && candidate.props?.title !== undefined)[0];
    if (!node) throw new Error(`no item "${testID}"`);
    return node.props;
}

function dropdownByTriggerTestId(screen: Screen, testID: string): ReactTestInstance {
    const node = screen.root
        .findAll((candidate) => typeof candidate.type !== 'string' && Array.isArray(candidate.props.items) && typeof candidate.props.onSelect === 'function')
        .find((candidate) => candidate.props.itemTrigger?.itemProps?.testID === testID);
    if (!node) throw new Error(`no dropdown with trigger testID "${testID}"`);
    return node;
}

/** The membership multi-select is the only menu that stays open across selections. */
function membersDropdown(screen: Screen): ReactTestInstance {
    const node = screen.root
        .findAll((candidate) => typeof candidate.type !== 'string' && Array.isArray(candidate.props.items) && typeof candidate.props.onSelect === 'function')
        .find((candidate) => candidate.props.closeOnSelect === false);
    if (!node) throw new Error('no members multi-select dropdown');
    return node;
}

function switchByTestId(screen: Screen, testID: string): ReactTestInstance {
    const node = screen.root
        .findAll((candidate) => typeof candidate.type !== 'string' && typeof candidate.props.value === 'boolean')
        .find((candidate) => candidate.props.testID === testID);
    if (!node) throw new Error(`no switch with testID "${testID}"`);
    return node;
}

async function press(target: { onPress?: () => void } | null | undefined): Promise<void> {
    await act(async () => {
        target?.onPress?.();
    });
    await flush();
}

async function pressRow(screen: Screen, testID: string): Promise<void> {
    await act(async () => {
        screen.pressByTestId(testID);
    });
    await flush();
}


beforeEach(() => {
    modalSpies.prompt.mockReset();
    modalSpies.confirm.mockReset();
    modalSpies.alert.mockReset();
    modalSpies.prompt.mockResolvedValue(null);
    modalSpies.confirm.mockResolvedValue(false);
    modalSpies.alert.mockResolvedValue(undefined);
    mutationResults.patchMember = [];
    mutationResults.addMember = [];
    mutationResults.removeMember = [];
    patch.mockReset();
    patch.mockImplementation(async ({ group, displayName, policy: policyPatch }) => ({
        ...group,
        ...(displayName === undefined ? null : { displayName }),
        ...(policyPatch ? { policy: {
            ...group.policy,
            ...policyPatch,
            switchOn: { ...group.policy.switchOn, ...policyPatch.switchOn },
        } } : null),
    }));
    patchMember.mockReset();
    patchMember.mockImplementation(async (input: PatchMemberInput) => {
        const { group, enabled, priority } = input;
        const next: QualifiedConnectedAccountUiGroup = {
            ...group,
            members: group.members.map((member) => (
                ('account' in input
                    ? 'ref' in member && member.ref.accountId === input.account.accountId
                    : 'memberKey' in member && member.memberKey === input.memberKey)
                    ? {
                        ...member,
                        ...(enabled === undefined ? null : { enabled }),
                        ...(priority === undefined ? null : { priority }),
                    }
                    : member
            )),
        };
        mutationResults.patchMember.push(next);
        return next;
    });
    addMember.mockReset();
    addMember.mockImplementation(async (input) => {
        const { group } = input;
        const selector = 'account' in input ? { ref: input.account } : { teamCredential: input.teamCredential, memberKey: 'added-shared-member' };
        const next: QualifiedConnectedAccountUiGroup = {
            ...group,
            members: [
                ...group.members,
                { ...selector, priority: (group.members.length + 1) * 100, enabled: true, state: {} },
            ],
        };
        mutationResults.addMember.push(next);
        return next;
    });
    removeMember.mockReset();
    removeMember.mockImplementation(async (input) => {
        const { group } = input;
        const next: QualifiedConnectedAccountUiGroup = {
            ...group,
            members: group.members.filter(member => 'account' in input
                ? !('ref' in member) || member.ref.accountId !== input.account.accountId
                : !('memberKey' in member) || member.memberKey !== input.memberKey),
        };
        mutationResults.removeMember.push(next);
        return next;
    });
    setActiveAccount.mockReset();
    setActiveAccount.mockResolvedValue({ applied: true });
    deleteGroup.mockReset();
    deleteGroup.mockResolvedValue({ applied: true, metadataCleanup: { status: 'complete' } });
});

describe('QualifiedPoolDetailView', () => {
    it('keeps provider allowance names, deduplicates windows, and reports enabled-member coverage', () => {
        const candidates = buildPoolQuotaLimitCandidates({
            enabledMemberCount: 3,
            selectedProviderLimitIds: ['iguana_necktie', 'saved-but-unreported', 'seven_day_all'],
            snapshots: [
                {
                    v: 1,
                    serviceId: 'openai-codex',
                    profileId: 'work',
                    fetchedAt: 1_000,
                    staleAfterMs: 60_000,
                    planLabel: null,
                    accountLabel: null,
                    meters: [
                        {
                            meterId: 'spark:primary', label: 'Spark · Primary', providerLimitId: 'spark', modelId: 'gpt-spark',
                            windowDurationMs: 5 * 60 * 60_000,
                            used: null, limit: null, unit: 'unknown', utilizationPct: 10, resetsAt: null, status: 'ok', details: {},
                        },
                        {
                            meterId: 'spark:secondary', label: 'Spark · Secondary', providerLimitId: 'spark', modelId: 'gpt-spark',
                            windowDurationMs: 7 * 24 * 60 * 60_000,
                            used: null, limit: null, unit: 'unknown', utilizationPct: 20, resetsAt: null, status: 'ok', details: {},
                        },
                        {
                            meterId: 'seven_day_fable', label: 'seven_day_fable', providerLimitId: 'seven_day_fable', modelId: null,
                            used: null, limit: null, unit: 'unknown', utilizationPct: 30, resetsAt: null, status: 'ok', details: { rawScope: 'weekly_scoped' },
                        },
                        {
                            meterId: 'iguana_necktie', label: 'Unknown', providerLimitId: 'iguana_necktie', modelId: null,
                            used: null, limit: null, unit: 'unknown', utilizationPct: 40, resetsAt: null, status: 'ok', details: {},
                        },
                        {
                            meterId: 'legacy-session', label: 'Legacy session', modelId: null,
                            used: null, limit: null, unit: 'unknown', utilizationPct: 50, resetsAt: null, status: 'ok', details: {},
                        },
                    ],
                },
                {
                    v: 1,
                    serviceId: 'openai-codex',
                    profileId: 'backup',
                    fetchedAt: 1_000,
                    staleAfterMs: 60_000,
                    planLabel: null,
                    accountLabel: null,
                    meters: [{
                        meterId: 'spark:primary', label: 'Spark · Primary', providerLimitId: 'spark', modelId: 'gpt-spark',
                        windowDurationMs: 5 * 60 * 60_000,
                        used: null, limit: null, unit: 'unknown', utilizationPct: 15, resetsAt: null, status: 'ok', details: {},
                    }],
                },
            ],
        });

        expect(candidates).toEqual(expect.arrayContaining([
            expect.objectContaining({
                providerLimitId: 'spark',
                title: 'Spark',
                modelIds: ['gpt-spark'],
                windowCount: 2,
                windowSummary: '5h + 7d',
                reportingMemberCount: 2,
                enabledMemberCount: 3,
            }),
            expect.objectContaining({
                providerLimitId: 'seven_day_fable',
                title: 'Weekly (Fable)',
                windowCount: 1,
                reportingMemberCount: 1,
            }),
            expect.objectContaining({
                providerLimitId: 'iguana_necktie',
                title: 'connectedServices.detail.groupDetail.quotaLimitProviderAllowanceTitle',
                technicalId: 'iguana_necktie',
            }),
            expect.objectContaining({
                providerLimitId: 'saved-but-unreported',
                technicalId: 'saved-but-unreported',
                unavailable: true,
                reportingMemberCount: 0,
            }),
            expect.objectContaining({ providerLimitId: 'seven_day_all', title: 'Weekly (all models)', unavailable: true }),
            expect.objectContaining({
                providerLimitId: 'legacy-session',
                title: 'Legacy session',
                reportingMemberCount: 1,
            }),
        ]));
        expect(candidates.filter((candidate) => candidate.providerLimitId === 'spark')).toHaveLength(1);
    });

    it('authors one nonempty custom quota-family selection and preserves unavailable saved limits', async () => {
        const { screen } = await renderPoolDetail({
            policy: policy({ quotaLimitSelection: { mode: 'selected', providerLimitIds: ['legacy-limit'] } }),
        }, {
            quotaLimitSelectionEnabled: true,
            memberQuotaByAccountId: quota({
                work: {
                    ...snapshot('work', []),
                    meters: [{
                        meterId: 'spark:primary', label: 'Spark · Primary', providerLimitId: 'spark',
                        used: null, limit: null, unit: 'unknown', utilizationPct: 10, resetsAt: null, status: 'ok', details: {},
                    }],
                } as ConnectedServiceQuotaSnapshotV1,
            }),
        });
        const menu = quotaLimitsMenu(screen);
        expect(menu?.props.items).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: 'spark', title: 'Spark' }),
            expect.objectContaining({
                id: 'legacy-limit',
                subtitle: expect.stringMatching(/quotaLimitUnavailableSubtitle.*quotaLimitTechnicalIdSubtitle/),
            }),
        ]));

        await act(async () => menu?.props.onOpenChange(true));
        await act(async () => quotaLimitsMenu(screen)?.props.onSelect('legacy-limit'));
        await act(async () => quotaLimitsMenu(screen)?.props.onOpenChange(false));
        expect(patch).not.toHaveBeenCalled();

        await act(async () => quotaLimitsMenu(screen)?.props.onOpenChange(true));
        await act(async () => quotaLimitsMenu(screen)?.props.onSelect('spark'));
        await act(async () => quotaLimitsMenu(screen)?.props.onOpenChange(false));
        expect(patch).toHaveBeenCalledWith(expect.objectContaining({
            policy: expect.objectContaining({
                quotaLimitSelection: { mode: 'selected', providerLimitIds: ['legacy-limit', 'spark'] },
            }),
        }));
    });

    it('does not expose quota policy authoring when the negotiated feature is absent', async () => {
        const { screen } = await renderPoolDetail();
        expect(quotaLimitsMenu(screen)).toBeUndefined();
    });

    it('marks the reported-limit inventory incomplete while enabled member quotas load', async () => {
        const { screen } = await renderPoolDetail({}, {
            quotaLimitSelectionEnabled: true,
            memberQuotaByAccountId: { work: { snapshot: null, loading: true }, backup: { snapshot: null, loading: false } },
        });
        expect(quotaLimitsMenu(screen)?.props.items).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: ' ', subtitle: expect.stringContaining('quotaLimitsAllLoadingSubtitle') }),
        ]));
    });

    it('shares the current Pool from its header Share action, not the pool menu', async () => {
        const source = { kind: 'connected_pool' as const, serverId: 'server-a', service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, groupId: 'pool-1' };
        const { screen } = await renderPoolDetail({}, { shareSource: source });
        expect(screen.findAllByType(CredentialShareButton).map((button) => button.props.source)).toEqual([source]);
        expect(moreMenu(screen).props.items.map((item: { id: string }) => item.id)).not.toContain('share');

        const withoutTeams = await renderPoolDetail();
        expect(moreMenu(withoutTeams.screen).props.items.map((item: { id: string }) => item.id)).not.toContain('share');
    });

    it('offers to drop a personal pool label, which otherwise hides the pool name, only while one is set', async () => {
        const onResetLabel = vi.fn();
        const plain = await renderPoolDetail({}, { onResetLabel });
        expect(moreMenu(plain.screen).props.items.map((item: { id: string }) => item.id)).not.toContain('resetLabel');

        const group = createGroup();
        const labelled = await renderPoolDetail({}, { onResetLabel, labelsByKey: {
            [connectedEntitySubjectKeyV1({ kind: 'group', service: group.ref.service, groupId: group.ref.groupId })]: 'Night shift',
        } });
        expect(moreMenu(labelled.screen).props.items.map((item: { id: string }) => item.id)).toContain('resetLabel');
        await act(async () => { moreMenu(labelled.screen).props.onSelect('resetLabel'); });
        expect(onResetLabel).toHaveBeenCalledTimes(1);
    });

    it('offers explicit quota-reset spending only when the owning service and server support it', async () => {
        const { screen } = await renderPoolDetail({}, { autoQuotaResetEnabled: true });
        const toggle = screen.findByTestId('connected-services-pool-detail:auto-quota-reset:toggle');
        expect(toggle?.props.value).toBe(false);
        await act(async () => { await toggle?.props.onValueChange(true); });
        expect(patch).toHaveBeenCalledWith(expect.objectContaining({
            policy: expect.objectContaining({ autoUseQuotaResetsWhenExhausted: true }),
        }));
        const absent = await renderPoolDetail();
        expect(absent.screen.findByTestId('connected-services-pool-detail:auto-quota-reset:toggle')).toBeNull();
    });

    it('offers opt-in model-entitlement auto-disable only when the server enables it', async () => {
        const { screen } = await renderPoolDetail({}, { autoDisablePlanInvalidEnabled: true });
        const toggle = screen.findByTestId('connected-services-pool-detail:auto-disable-plan-invalid:toggle');
        expect(toggle?.props.value).toBe(false);
        await act(async () => { await toggle?.props.onValueChange(true); });
        expect(patch).toHaveBeenCalledWith(expect.objectContaining({
            policy: expect.objectContaining({ autoDisablePlanInvalidAccounts: true }),
        }));
        const unavailable = await renderPoolDetail();
        expect(unavailable.screen.findByTestId('connected-services-pool-detail:auto-disable-plan-invalid:toggle')).toBeNull();
    });

    it('lists members in priority order with the active one marked and reorder live', async () => {
        const { screen } = await renderPoolDetail();
        expect(memberRows(screen).map((row) => row.testID)).toEqual([
            'connected-services-pool-detail:member:work',
            'connected-services-pool-detail:member:backup',
        ]);
        expect(memberRow(screen, 'work').active).toBe(true);
        expect(memberRow(screen, 'backup').active).toBe(false);
        expect(screen.root.findByType(EntityFlatReorderList).props.binding.items.map((item: { id: string }) => item.id)).toEqual(['owned:work', 'owned:backup']);
    });

    it('says why the pool turned a member off, and that an off member is not used', async () => {
        const { screen } = await renderPoolDetail({
            members: [
                { ref: accountRef('work'), priority: 100, enabled: true, state: {} },
                { ref: accountRef('backup'), priority: 200, enabled: false, state: { autoDisabledReason: 'model_not_entitled' } },
            ],
        });
        expect(memberRow(screen, 'backup').note).toEqual({ icon: 'info', text: 'connectedServicesPool.autoOffModel' });
        expect(memberRow(screen, 'backup').usage).toEqual({ kind: 'off' });
    });

    it('names a member by its personal label, native name or email, never the raw account id', async () => {
        const { screen } = await renderPoolDetail({}, {
            memberQuotaByAccountId: quota({ work: snapshot('work', [{ id: '5h', label: '5-hour', left: 40, resetsInMs: 60 * MIN }]) }),
        });
        // A real native name wins over email; the distinct email remains beside it.
        expect(memberRow(screen, 'work').title).toBe('Work workspace');
        expect(memberRow(screen, 'work').identityLabel).toBe('work@example.com · Pro');

        const labelled = await renderPoolDetail({}, { accountLabels: { work: 'Primary' } });
        expect(memberRow(labelled.screen, 'work').title).toBe('Primary');
        expect(memberRow(labelled.screen, 'work').identityLabel).toBe('work@example.com');

        const unnamed = await renderPoolDetail({}, {
            accounts: [
                { ref: accountRef('work'), providerIdentity: { email: 'work@example.com' }, status: 'connected' },
                { ref: accountRef('backup'), status: 'connected' },
            ],
        });
        expect(memberRow(unnamed.screen, 'backup').title).toBe(t('connectedServicesCollection.accountLabel', { service: 'Codex' }));
        expect(memberRow(unnamed.screen, 'backup').identityLabel ?? '').not.toContain('backup');
    });

    it('shows each member mode and never lends an old subscription plan to an API key', async () => {
        const { screen } = await renderPoolDetail({}, {
            accounts: [
                { ref: accountRef('work'), displayName: 'Work', providerIdentity: { email: 'work@example.com' }, accessMode: 'apiKey' },
                { ref: accountRef('backup'), displayName: 'Backup', accessMode: 'subscription' },
            ],
            memberQuotaByAccountId: quota({
                work: snapshot('work', [], { planLabel: 'Old subscription' }),
                backup: snapshot('backup', [], { planLabel: 'Pro' }),
            }),
        });
        expect(memberRow(screen, 'work').identityLabel).toBe('work@example.com · connectedServicesSettings.accessApiKey');
        expect(memberRow(screen, 'backup').identityLabel).toBe('Pro');
        const candidates = membersDropdown(screen).props.items;
        expect(candidates.find((candidate: { id: string }) => candidate.id === 'owned:work')?.subtitle)
            .toBe('work@example.com · connectedServicesSettings.accessApiKey');
        expect(candidates.find((candidate: { id: string }) => candidate.id === 'owned:backup')?.subtitle).toBe('Pro');
    });

    it('does not promote provider IDs into names across members, choices and Now while retaining user names', async () => {
        const { screen } = await renderPoolDetail({}, {
            accounts: [
                { ref: accountRef('work'), providerIdentity: { accountId: 'provider-account-42' } },
                { ref: accountRef('backup'), providerIdentity: { accountId: 'provider-account-43' } },
            ],
            accountLabels: { backup: 'provider-account-43' },
            presentIdentity: (input) => presentConnectedAccountIdentity({
                ...input, hidden: true, label: input.label ?? null,
                email: input.email ?? null, accountId: input.accountId ?? null,
            }),
        });
        const fallback = t('connectedServicesCollection.accountLabel', { service: 'Codex' });
        expect(memberRow(screen, 'work').title).toBe(fallback);
        expect(memberRow(screen, 'backup').title).toBe('provider-account-43');
        expect(membersDropdown(screen).props.items[0]).toMatchObject({ title: fallback });
        expect(screen.getTextContent()).toContain(t('connectedServicesPool.using', { name: fallback }));
        expect(screen.getTextContent()).not.toContain('provider-account-42');
    });

    it('hides provider names on member rows, in the picker and in Now', async () => {
        const { screen } = await renderPoolDetail({}, {
            accounts: [
                { ref: accountRef('work'), displayName: 'Provider Person' },
                { ref: accountRef('backup'), displayName: 'Another Provider Person' },
            ],
            accountLabels: { backup: 'My backup' },
            presentIdentity: (input) => presentConnectedAccountIdentity({
                ...input, hidden: true, label: input.label ?? null,
                email: input.email ?? null, accountId: input.accountId ?? null,
            }),
        });
        const fallback = t('connectedServicesCollection.accountLabel', { service: 'Codex' });
        expect(memberRow(screen, 'work').title).toBe(fallback);
        expect(memberRow(screen, 'backup').title).toBe('My backup');
        expect(membersDropdown(screen).props.items[0]).toMatchObject({ title: fallback });
        expect(screen.getTextContent()).toContain(t('connectedServicesPool.using', { name: fallback }));
        expect(screen.getTextContent()).not.toContain('Provider Person');
    });

    it('averages what is left across the members that are on, with who has room and who is not reported', async () => {
        const { screen } = await renderPoolDetail({
            members: [
                { ref: accountRef('work'), priority: 100, enabled: true, state: {} },
                { ref: accountRef('backup'), priority: 200, enabled: true, state: {} },
                { ref: accountRef('spare'), priority: 300, enabled: true, state: {} },
            ],
        }, {
            memberQuotaByAccountId: quota({
                work: snapshot('work', [{ id: '5h', label: '5-hour', left: 40, resetsInMs: 90 * MIN }]),
                backup: snapshot('backup', [{ id: '5h', label: '5-hour', left: 0, resetsInMs: 30 * MIN }]),
                spare: null,
            }),
        });
        const meter = screen.root.findAll((node) => node.props?.testID === 'connected-services-pool-detail:left:5h' && node.props?.remainingPct !== undefined)[0];
        expect(meter?.props).toMatchObject({ remainingPct: 20, resetsAt: NOW + 30 * MIN, resetPrefix: 'next', size: 'wide' });
        const room = screen.root.findAll((node) => node.props?.testID === 'connected-services-pool-detail:left:room' && typeof node.props?.children === 'string')[0];
        expect(room?.props.children).toBe('connectedServicesPool.roomCount(count=1,total=3) · connectedServicesPool.notReported(count=1)');
    });

    it('names who is in use and what happens when it runs out, and switches by hand to the next member', async () => {
        const { screen, group } = await renderPoolDetail({
            policy: policy({ strategy: 'priority', autoSwitch: true }),
            activeSince: { accountId: 'work', atMs: NOW - 30 * MIN },
        });
        // A healthy pool is quiet: who is in use and what happens next head the page; no separate card.
        expect(screen.findByTestId('connected-services-pool-detail:now')).toBeNull();
        expect(itemProps(screen, 'connected-services-pool-detail:summary').description)
            .toBe('connectedServicesPool.leadInOrder connectedServicesPool.fallbackDescription');
        expect(screen.getTextContent()).toMatch(/connectedServicesPool\.usingSince\(name=Work workspace,time=/);

        await pressRow(screen, 'connected-services-pool-detail:now:switch');
        expect(setActiveAccount).toHaveBeenCalledWith(expect.objectContaining({ group, account: expect.objectContaining({ accountId: 'backup' }) }));
    });

    it.each([
        ['switch_or_wait', 'connectedServicesPool.leadExpiryFirst'],
        ['off', 'connectedServices.detail.groupDetail.recoveryModeOffSubtitle'],
        ['wait_until_reset', 'connectedServices.detail.groupDetail.recoveryModeWaitUntilResetSubtitle'],
    ] as const)('shows the expiry-first pool summary with %s recovery', async (recoveryMode, expected) => {
        const { screen } = await renderPoolDetail({
            policy: policy({ strategy: 'expiry_first', autoSwitch: true, recoveryMode }),
            members: [
                ...createGroup().members,
                { ref: accountRef('spare'), priority: 300, enabled: true, state: {} },
            ],
        }, { memberQuotaByAccountId: quota({
            work: snapshot('work', [{ id: '5h', label: '5-hour', left: 0, resetsInMs: 2 * 60 * MIN }]),
            backup: snapshot('backup', [{ id: '5h', label: '5-hour', left: 20, resetsInMs: 30 * MIN }]),
            spare: snapshot('spare', [{ id: '5h', label: '5-hour', left: 90, resetsInMs: 60 * MIN }]),
        }) });
        expect(itemProps(screen, 'connected-services-pool-detail:summary').description).toContain(expected);
    });

    it('offers to switch to a connected backup and hides the shortcut when every backup is signed out', async () => {
        const members = [...createGroup().members, { ref: accountRef('spare'), priority: 300, enabled: true, state: {} }];
        const accounts = ACCOUNTS.map(account => account.ref.accountId === 'backup'
            ? { ...account, status: 'needs_reauth' as const } : account);
        const { screen, group } = await renderPoolDetail({ members }, { accounts });
        await pressRow(screen, 'connected-services-pool-detail:now:switch');
        expect(setActiveAccount).toHaveBeenCalledWith(expect.objectContaining({ group, account: accountRef('spare') }));
        await screen.unmount();

        const signedOut = await renderPoolDetail({ members }, {
            accounts: accounts.map(account => account.ref.accountId === 'spare'
                ? { ...account, status: 'needs_reauth' as const } : account),
        });
        expect(signedOut.screen.findByTestId('connected-services-pool-detail:now:switch')).toBeNull();
    });

    it('says that a member kept with a sign-in that no longer exists needs another way to connect', async () => {
        const { screen } = await renderPoolDetail({}, { accounts: ACCOUNTS.map(account => account.ref.accountId === 'backup'
            ? { ...account, status: 'needs_reauth' as const, authenticationModeId: null } : account) });
        expect(screen.getTextContent()).toContain('connectedServicesSettings.signInRetired');
        expect(screen.getTextContent()).not.toContain('connectedServicesSettings.signInAgain');
    });

    it('does not claim a since time the pool has not tied to the active member', async () => {
        const { screen } = await renderPoolDetail({ activeSince: null });
        expect(screen.getTextContent()).toContain('connectedServicesPool.using(name=Work workspace)');
        expect(screen.getTextContent()).not.toContain('connectedServicesPool.usingSince');
    });

    it('keeps the active account when usage-limit switching is disabled, while still allowing Switch now', async () => {
        const { screen, group } = await renderPoolDetail({
            policy: policy({
                strategy: 'priority',
                autoSwitch: true,
                switchOn: { ...policy().switchOn, usageLimit: false },
            }),
        });
        expect(itemProps(screen, 'connected-services-pool-detail:summary').description)
            .toBe('connectedServicesPool.leadInOrder connectedServicesPool.fallbackOff(name=Work workspace)');
        await pressRow(screen, 'connected-services-pool-detail:now:switch');
        expect(setActiveAccount).toHaveBeenCalledWith(expect.objectContaining({ group, account: expect.objectContaining({ accountId: 'backup' }) }));
    });

    it('with one member on, says there is nothing to fall back to and offers to turn the next one on', async () => {
        const { screen, group } = await renderPoolDetail({
            members: [
                { ref: accountRef('work'), priority: 100, enabled: true, state: {} },
                { ref: accountRef('backup'), priority: 200, enabled: false, state: {} },
            ],
        });
        expect(itemProps(screen, 'connected-services-pool-detail:summary').description).toBe('connectedServicesPool.onlyOneOn(name=Work workspace)');
        await pressRow(screen, 'connected-services-pool-detail:now:turn-on');
        expect(patchMember).toHaveBeenCalledWith(expect.objectContaining({ group, account: expect.objectContaining({ accountId: 'backup' }), enabled: true }));
    });

    it('when every member is waiting, names the first one back', async () => {
        const { screen } = await renderPoolDetail({}, {
            memberQuotaByAccountId: quota({
                work: snapshot('work', [{ id: '5h', label: '5-hour', left: 0, resetsInMs: 90 * MIN }]),
                backup: snapshot('backup', [{ id: '5h', label: '5-hour', left: 0, resetsInMs: 30 * MIN }]),
            }),
        });
        const now = itemProps(screen, 'connected-services-pool-detail:now');
        expect(now.title).toBe('connectedServicesPool.allWaitingTitle');
        expect(now.subtitle).toMatch(/^connectedServicesPool\.allWaitingFirst\(name=backup@example\.com,/);
        expect(itemProps(screen, 'connected-services-pool-detail:summary').description).toBeTruthy();
    });

    it('reads old readings as their age, not as a failure, on wide and compact pages', async () => {
        const { screen } = await renderPoolDetail({}, {
            memberQuotaByAccountId: quota({
                work: snapshot('work', [{ id: '5h', label: 'Session', left: 86, resetsInMs: 90 * MIN }], { fetchedAt: NOW - 20 * MIN }),
                backup: snapshot('backup', [{ id: '5h', label: 'Session', left: 0, resetsInMs: 30 * MIN }], { fetchedAt: NOW - 20 * MIN + 1000 }),
            }),
        });
        for (const width of [1440, 390]) {
            act(() => screen.findHostByTestId('connected-services-pool-detail')?.props.onLayout?.({ nativeEvent: { layout: { width, height: 800, x: 0, y: 0 } } }));
            expect(memberRows(screen).every((row) => row.note === null)).toBe(true);
            expect(screen.findByTestId('connected-services-pool-detail:members:stale')).toBeNull();
            expect(screen.getTextContent()).not.toContain('connectedServicesPool.usageNotAnswering');
            expect(screen.findAllByType(SurfaceAsOfLabel).map((label) => label.props.at)).toEqual([NOW - 20 * MIN]);
            expect(screen.findByTestId('connected-services-pool-detail:now')).toBeNull();
            expect(itemProps(screen, 'connected-services-pool-detail:summary').description).toBeTruthy();
        }
    });

    it('says the service did not answer only when a member\'s last check failed', async () => {
        const memberQuotaByAccountId = {
            ...quota({
                work: snapshot('work', [{ id: '5h', label: 'Session', left: 86, resetsInMs: 90 * MIN }], { fetchedAt: NOW - 20 * MIN }),
                backup: snapshot('backup', [{ id: '5h', label: 'Session', left: 0, resetsInMs: 30 * MIN }], { fetchedAt: NOW - 20 * MIN }),
            }),
        };
        memberQuotaByAccountId.work = { ...memberQuotaByAccountId.work!, failed: true };
        const { screen } = await renderPoolDetail({}, { memberQuotaByAccountId });
        expect(screen.findByTestId('connected-services-pool-detail:members:stale')).not.toBeNull();
        expect(screen.getTextContent()).toContain('connectedServicesPool.usageNotAnswering');
        expect(screen.findAllByType(SurfaceAsOfLabel)).toHaveLength(0);
    });

    it('keeps settled capacity as the active reading ages during a refresh, then accepts fresh room', async () => {
        const memberQuotaByAccountId = quota({
            work: snapshot('work', [{ id: '5h', label: 'Session', left: 86, resetsInMs: 90 * MIN }], { staleAfterMs: 2 * MIN }),
            backup: snapshot('backup', [{ id: '5h', label: 'Session', left: 0, resetsInMs: 30 * MIN }]),
        });
        const { screen, group, props: currentProps } = await renderPoolDetail({}, { memberQuotaByAccountId });
        expect(screen.getTextContent()).toContain('connectedServicesPool.roomCount(count=1,total=2)');
        await screen.update(<QualifiedPoolDetailView {...currentProps} now={NOW + 2 * MIN}
            memberQuotaByAccountId={{ ...memberQuotaByAccountId, work: { ...memberQuotaByAccountId.work!, loading: true } }} />);
        expect(screen.getTextContent()).toContain('connectedServicesPool.roomCount(count=1,total=2)');
        expect(screen.getTextContent()).not.toContain('connectedServicesPool.notReported');
        expect(screen.findByTestId('connected-services-pool-detail:now')).toBeNull();
        expect(memberRow(screen, 'work').usage).toMatchObject({ kind: 'meters', meters: [expect.objectContaining({ remainingPct: 86 })] });
        expect(memberRow(screen, 'work').note).toBeNull();
        expect(itemProps(screen, 'connected-services-pool-detail:summary').description).toBeTruthy();
        await screen.update(<QualifiedPoolDetailView {...currentProps} group={group} now={NOW + 2 * MIN}
            memberQuotaByAccountId={quota({ ...Object.fromEntries(Object.entries(memberQuotaByAccountId).map(([id, entry]) => [id, entry.snapshot])),
                work: snapshot('work', [{ id: '5h', label: 'Session', left: 85, resetsInMs: 90 * MIN }], { fetchedAt: NOW + 2 * MIN }),
            })} />);
        expect(screen.getTextContent()).toContain('connectedServicesPool.roomCount(count=1,total=2)');
        expect(memberRow(screen, 'work').usage).toMatchObject({ kind: 'meters', meters: [expect.objectContaining({ remainingPct: 85 })] });
    });

    it('keeps a stale positive member reading on a phone without claiming every member is waiting', async () => {
        const { screen } = await renderPoolDetail({}, {
            memberQuotaByAccountId: quota({
                work: snapshot('work', [{ id: '5h', label: 'Session', left: 86, resetsInMs: 90 * MIN }], { fetchedAt: NOW - 20 * MIN }),
                backup: snapshot('backup', [{ id: '5h', label: 'Session', left: 0, resetsInMs: 30 * MIN }]),
            }),
        });
        act(() => screen.findHostByTestId('connected-services-pool-detail')?.props.onLayout?.({ nativeEvent: { layout: { width: 390, height: 800, x: 0, y: 0 } } }));
        expect(memberRow(screen, 'work').usage).toMatchObject({ kind: 'meters', meters: [expect.objectContaining({ remainingPct: 86 })] });
        expect(screen.findByTestId('connected-services-pool-detail:now')).toBeNull();
        expect(screen.getTextContent()).not.toContain('connectedServicesPool.allWaitingTitle');
    });

    it('states freshness once in the pool header, as of its oldest reading; member rows carry only their own usage', async () => {
        const { screen } = await renderPoolDetail({}, {
            memberQuotaByAccountId: quota({
                work: snapshot('work', [{ id: '5h', label: 'Session', left: 86, resetsInMs: 90 * MIN }], { fetchedAt: NOW - 20 * MIN }),
                backup: snapshot('backup', [{ id: '5h', label: 'Session', left: 0, resetsInMs: 30 * MIN }]),
            }),
        });
        for (const width of [1440, 390]) {
            act(() => screen.findHostByTestId('connected-services-pool-detail')?.props.onLayout?.({ nativeEvent: { layout: { width, height: 800, x: 0, y: 0 } } }));
            expect(memberRows(screen).map((row) => row.note)).toEqual([null, null]);
            const asOf = screen.findAllByType(SurfaceAsOfLabel);
            expect(asOf).toHaveLength(1);
            expect(asOf[0]!.props.at).toBe(NOW - 20 * MIN);
        }
    });

    it('keeps the room count and rows unchanged across repeated pushes of current reports while readings age', async () => {
        const reading = (at: number) => quota({
            work: snapshot('work', [{ id: '5h', label: 'Session', left: 86, resetsInMs: 90 * MIN }], { fetchedAt: at, staleAfterMs: MIN }),
            backup: snapshot('backup', [{ id: '5h', label: 'Session', left: 0, resetsInMs: 30 * MIN }], { fetchedAt: at - 30_000, staleAfterMs: MIN }),
        });
        const { screen, props: currentProps } = await renderPoolDetail({}, { memberQuotaByAccountId: reading(NOW - 10_000) });
        const observed: string[] = [];
        // Pushes every 30 s; between them each reading passes its one-minute freshness deadline.
        for (let step = 0; step < 7; step++) {
            const now = NOW + step * 30_000;
            await screen.update(<QualifiedPoolDetailView {...currentProps} now={now + 50_000} memberQuotaByAccountId={reading(now)} />);
            const rows = memberRows(screen);
            observed.push(JSON.stringify([
                screen.findByTestId('connected-services-pool-detail:left:room')?.props.children,
                rows.map((row) => [row.note, row.usage.kind]),
            ]));
        }
        expect(new Set(observed).size).toBe(1);
        expect(observed[0]).toContain('connectedServicesPool.roomCount(count=1,total=2)');
    });

    it('★ makes the pool an agent\'s default and Used by names the agents that use it', async () => {
        const setDefault = vi.fn();
        const { screen } = await renderPoolDetail({}, {
            agentDefaults: {
                choices: [
                    { agentId: 'codex', title: 'Codex', isDefault: true },
                    { agentId: 'opencode', title: 'OpenCode', isDefault: false },
                ],
                setDefault,
            },
        });
        const star = screen.root.findAll((candidate) => typeof candidate.type !== 'string' && Array.isArray(candidate.props.items) && typeof candidate.props.onSelect === 'function')
            .find((node) => node.props.items?.some((item: { id: string }) => item.id === 'opencode'));
        await act(async () => { star?.props.onSelect('opencode'); });
        expect(setDefault).toHaveBeenCalledWith('opencode', true);
        await act(async () => { star?.props.onSelect('codex'); });
        expect(setDefault).toHaveBeenCalledWith('codex', false);
        // Used by owns the default: one Agents row names the agents and carries the default menu.
        expect(itemProps(screen, 'connected-services-pool-detail:used-by').title).toBe('Codex');
        expect(screen.findByTestId('connected-services-pool-detail:used-by:OpenCode')).toBeNull();
        const usedBy = screen.root.findAll((node) => node.props?.testID === 'connected-services-pool-detail:used-by' && node.props?.rightElement !== undefined)[0];
        expect(usedBy?.findAll((node) => node.props?.testID === 'connected-services-pool-detail:default-for').length ?? 0).toBeGreaterThan(0);
    });

    it('offers each membership candidate with its name and identity line', async () => {
        const { screen } = await renderPoolDetail();
        const options = membersDropdown(screen).props.items as ReadonlyArray<{ id: string; title: string; subtitle?: string }>;
        expect(options.map((option) => option.id)).toEqual(['owned:work', 'owned:backup', 'owned:spare']);
        expect(options[0]).toMatchObject({ title: 'Work workspace', subtitle: 'work@example.com' });
    });

    it('toggling a member switch patches that member', async () => {
        const { screen, group } = await renderPoolDetail();
        await act(async () => { memberRow(screen, 'backup').onEnabledChange?.(false); });
        await flush();
        expect(patchMember).toHaveBeenCalledTimes(1);
        expect(patchMember.mock.calls[0]?.[0]).toMatchObject({ group, account: { accountId: 'backup' }, enabled: false });
    });

    it('admits a qualified semantic move and refuses stale membership and no-ops', async () => {
        await act(async () => storage.setState({ profileScope: { serverId: 'home-a', accountId: 'account-a' } }));
        const { screen, group } = await renderPoolDetail();
        const binding = screen.root.findByType(EntityFlatReorderList).props.binding;
        const workItem = binding.getItem('owned:work');
        expect(workItem).toMatchObject({ kind: 'pool-member', scope: { serverId: 'home-a', accountId: 'account-a' }, pool: group.ref, member: accountRef('work') });
        if (workItem?.kind !== 'pool-member') throw new Error('Expected the work pool member drag item');
        expect(binding.resolve('owned:work', { anchorId: 'owned:backup', placement: 'after' })).toMatchObject({ status: 'allowed', effect: { actionId: 'connectedServices.pools.reorder', input: { group: group.ref, move: { accountId: 'work', position: { anchorId: 'backup', placement: 'after' } } } } });
        expect(binding.resolve('owned:work', { anchorId: 'owned:backup', placement: 'before' }).status).toBe('refused');
        expect(binding.resolve('missing', { anchorId: 'owned:backup', placement: 'after' }).status).toBe('refused');
        expect(binding.getSourceId({ ...workItem, pool: { ...group.ref, groupId: 'other' } })).toBeNull();
        const currentProps = { accounts: ACCOUNTS, serviceLabel: 'Codex', now: NOW, mutations: createMutations() };
        await screen.update(<QualifiedPoolDetailView {...currentProps} group={{ ...group, members: [
            ...group.members, { ref: accountRef('spare'), priority: 150, enabled: true, state: {} },
        ] }} />);
        const latest = screen.root.findByType(EntityFlatReorderList).props.binding;
        expect(latest.items.map((item: { id: string }) => item.id)).toEqual(['owned:work', 'owned:spare', 'owned:backup']);
        expect(latest.resolve('owned:work', { anchorId: 'owned:backup', placement: 'after' })).toMatchObject({ status: 'allowed', effect: { input: { move: { accountId: 'work', position: { anchorId: 'backup', placement: 'after' } } } } });
        await screen.update(<QualifiedPoolDetailView {...currentProps} group={{ ...group, members: group.members.filter(member => !('ref' in member) || member.ref.accountId !== 'backup') }} />);
        expect(screen.root.findByType(EntityFlatReorderList).props.binding.resolve('owned:work', { anchorId: 'owned:backup', placement: 'after' }).status).toBe('refused');
        expect(patchMember).not.toHaveBeenCalled();
    });

    it('edits and moves the shared member when its key matches an owned account id', async () => {
        await act(async () => storage.setState({ profileScope: { serverId: 'home-a', accountId: 'account-a' } }));
        const teamCredential = { teamId: 'design-team', resourceId: 'shared-one' };
        const { screen, group } = await renderPoolDetail({
            members: [
                { ref: accountRef('work'), priority: 100, enabled: true, state: {} },
                { teamCredential, memberKey: 'work', priority: 200, enabled: true, state: {} },
            ],
        }, { sharedCandidates: [{ teamCredential, title: 'Team subscription', subtitle: 'Design', eligible: true }] });
        const sharedRow = memberRow(screen, 'team:work');
        expect(sharedRow).toMatchObject({ title: 'Team subscription', identityLabel: 'Design', active: false, usage: { kind: 'none' } });
        await act(async () => sharedRow.onMakeActive?.());
        await act(async () => sharedRow.onEnabledChange?.(false));
        expect(setActiveAccount).toHaveBeenCalledWith({ group, memberKey: 'work' });
        expect(patchMember).toHaveBeenCalledWith({ group, memberKey: 'work', enabled: false });
        const binding = screen.root.findByType(EntityFlatReorderList).props.binding;
        expect(binding.resolve('team:work', { anchorId: 'owned:work', placement: 'before' })).toMatchObject({
            status: 'allowed', effect: { input: { move: { member: { memberKey: 'work' }, position: { anchor: { connectedAccountId: 'work' }, placement: 'before' } } } },
        });
    });

    it('disables move-up on the first member and move-down on the last', async () => {
        const { screen } = await renderPoolDetail();
        expect(memberAction(screen, 'work', 'move-up').disabled).toBe(true);
        expect(memberAction(screen, 'backup', 'move-down').disabled).toBe(true);
        expect(memberAction(screen, 'work', 'move-down').disabled).toBe(false);
    });

    it('the radio makes a non-active member the active one', async () => {
        const { screen, group } = await renderPoolDetail();
        expect(memberRow(screen, 'work').onMakeActive).toBeNull();
        await act(async () => { memberRow(screen, 'backup').onMakeActive?.(); });
        await flush();
        expect(setActiveAccount).toHaveBeenCalledTimes(1);
        expect(setActiveAccount.mock.calls[0]?.[0]).toMatchObject({ group, account: { accountId: 'backup' } });
    });

    it('Manage members adds the accounts checked in its list', async () => {
        const { screen } = await renderPoolDetail();
        await act(async () => { membersDropdown(screen).props.onOpenChange?.(true); });
        await act(async () => { membersDropdown(screen).props.onSelect?.('owned:spare'); });
        await act(async () => { membersDropdown(screen).props.onOpenChange?.(false); });
        await flush();
        expect(addMember).toHaveBeenCalledTimes(1);
        expect(addMember.mock.calls[0]?.[0]).toMatchObject({ account: { accountId: 'spare' } });
    });

    it('heads the page with the pool name and how many members are on', async () => {
        const { screen } = await renderPoolDetail({
            members: [
                { ref: accountRef('work'), priority: 100, enabled: true, state: {} },
                { ref: accountRef('backup'), priority: 200, enabled: false, state: {} },
            ],
        });
        expect(screen.getTextContent()).toContain('Team pool');
        expect(screen.getTextContent()).toContain('connectedServicesPool.membersOn(service=Codex,on=1,total=2)');
    });

    it('names a pool whose display name is only whitespace by its service title', async () => {
        const { screen } = await renderPoolDetail({ displayName: '   ' });
        expect(screen.getTextContent()).toContain('Codex');
    });

    it('presents a personal group label without changing the pool definition rename draft', async () => {
        const viewOverrides = {
            serviceLabel: 'Codex',
            labelsByKey: { [connectedEntitySubjectKeyV1({ kind: 'group', service: SERVICE, groupId: 'primary' })]: 'Personal pool' },
        };
        const { screen, group } = await renderPoolDetail({}, viewOverrides);
        expect(screen.getTextContent()).toContain('Personal pool');
        expect(group.displayName).toBe('Team pool');
        await pressRow(screen, 'connected-services-pool-detail:rename');
        expect(screen.findByTestId('connected-services-pool-detail:name-field')?.props.value).toBe('Team pool');
        expect(patch).not.toHaveBeenCalled();
    });

    it('edits the personal pool label through the same inline name editor without patching its definition', async () => {
        const onSetLabel = vi.fn(async () => true);
        const key = connectedEntitySubjectKeyV1({ kind: 'group', service: SERVICE, groupId: 'primary' });
        const { screen, group } = await renderPoolDetail({}, { onSetLabel, labelsByKey: { [key]: 'Night shift' } });
        await act(async () => { moreMenu(screen).props.onSelect('editLabel'); });
        const field = screen.findByTestId('connected-services-pool-detail:name-field');
        expect(field?.props.value).toBe('Night shift');
        await act(async () => { field!.props.onChangeText('  Weekend pool  '); });
        await pressRow(screen, 'connected-services-pool-detail:name-save');
        expect(onSetLabel).toHaveBeenCalledWith('Weekend pool');
        expect(patch).not.toHaveBeenCalled();
        expect(group.displayName).toBe('Team pool');
        expect(screen.findByTestId('connected-services-pool-detail:name-field')).toBeNull();
    });

    it('renames the pool inline only after saving the draft', async () => {
        const { screen, group } = await renderPoolDetail();
        await pressRow(screen, 'connected-services-pool-detail:rename');
        expect(patch).not.toHaveBeenCalled();
        const field = screen.findByTestId('connected-services-pool-detail:name-field');
        expect(field).not.toBeNull();
        await act(async () => { field!.props.onChangeText('  Renamed pool  '); });
        await pressRow(screen, 'connected-services-pool-detail:name-save');
        expect(modalSpies.prompt).not.toHaveBeenCalled();
        expect(patch).toHaveBeenCalledTimes(1);
        expect(patch.mock.calls[0]?.[0]).toMatchObject({ group, displayName: 'Renamed pool' });
    });

    it('does not offer one pool name draft to a different pool', async () => {
        const { screen, group } = await renderPoolDetail();
        await pressRow(screen, 'connected-services-pool-detail:rename');
        await act(async () => { screen.findByTestId('connected-services-pool-detail:name-field')!.props.onChangeText('First pool draft'); });
        await screen.update(<QualifiedPoolDetailView accounts={ACCOUNTS} serviceLabel="Codex" now={NOW}
            group={{ ...group, ref: { ...group.ref, groupId: 'another-pool' } }} mutations={createMutations()} />);
        expect(screen.findByTestId('connected-services-pool-detail:name-field') === null).toBe(true);
        expect(patch).not.toHaveBeenCalled();
    });

    it('patches automatic fallback, strategy and the switch-early threshold', async () => {
        const { screen, group } = await renderPoolDetail();
        const strategy = itemProps(screen, 'connected-services-pool-detail:strategy');
        expect(strategy.value).toBe('expiry_first');
        expect(strategy.options.map((option: { id: string }) => option.id)).toContain('expiry_first');
        await act(async () => {
            switchByTestId(screen, 'connected-services-pool-detail:auto-switch:toggle').props.onValueChange?.(true);
        });
        await flush();
        expect(patch.mock.calls[0]?.[0]).toMatchObject({ group, policy: { autoSwitch: true } });

        await act(async () => { itemProps(screen, 'connected-services-pool-detail:strategy').onChange?.('expiry_first'); });
        await flush();
        expect(patch.mock.calls[1]?.[0]).toMatchObject({ policy: { strategy: 'expiry_first' } });

        await act(async () => { itemProps(screen, 'connected-services-pool-detail:soft-switch-threshold').onCommit('25'); });
        await flush();
        expect(patch.mock.calls[2]?.[0]).toMatchObject({ policy: { softSwitchRemainingPercent: 25 } });
    });

    it('names the Agents that take an early switch only once their turn ends', async () => {
        const plain = await renderPoolDetail();
        expect(String(itemProps(plain.screen, 'connected-services-pool-detail:soft-switch-threshold').subtitle)).not.toContain('Antigravity');
        const { screen } = await renderPoolDetail({}, { turnEndSwitchAgents: ['Antigravity', 'Gemini'] });
        const subtitle = String(itemProps(screen, 'connected-services-pool-detail:soft-switch-threshold').subtitle);
        expect(subtitle).toContain('Antigravity, Gemini');
        expect(subtitle.length).toBeGreaterThan('Antigravity, Gemini'.length);
    });

    it('keeps an out-of-range switch-early value out of the policy and restores the saved one', async () => {
        const { screen } = await renderPoolDetail();
        let shown: string | void = undefined;
        await act(async () => { shown = itemProps(screen, 'connected-services-pool-detail:soft-switch-threshold').onCommit('180'); });
        expect(shown).toBe('15');
        expect(patch).not.toHaveBeenCalled();
    });

    it('patches every advanced policy control', async () => {
        const { screen } = await renderPoolDetail({}, { initialAdvancedExpanded: true });

        await act(async () => {
            switchByTestId(screen, 'connected-services-pool-detail:auto-restore-primary:toggle').props.onValueChange?.(true);
        });
        await flush();
        expect(patch.mock.calls.at(-1)?.[0]).toMatchObject({ policy: { autoRestorePrimaryWhenReset: true } });

        for (const key of ['usageLimit', 'authExpired', 'accountChanged', 'refreshFailure'] as const) {
            const current = createGroup().policy.switchOn[key];
            await pressRow(screen, `connected-services-pool-detail:switch-on:${key}`);
            expect(patch.mock.calls.at(-1)?.[0].policy).toEqual({ switchOn: { [key]: !current } });
        }

        await act(async () => { itemProps(screen, 'connected-services-pool-detail:stale-probe-after').onCommit('10'); });
        expect(patch.mock.calls.at(-1)?.[0]).toMatchObject({ policy: { probeIfSnapshotOlderThanMs: 600_000 } });

        await act(async () => {
            dropdownByTriggerTestId(screen, 'connected-services-pool-detail:recovery-mode').props.onSelect?.('off');
        });
        await flush();
        expect(patch.mock.calls.at(-1)?.[0]).toMatchObject({ policy: { recoveryMode: 'off' } });
        expect(screen.findByTestId('connected-services-pool-detail:recovery-prompt')).not.toBeNull();
    });

    it('keeps the advanced controls collapsed until the disclosure is opened', async () => {
        const { screen } = await renderPoolDetail();
        expect(screen.findByTestId('connected-services-pool-detail:stale-probe-after')).toBeNull();
        await pressRow(screen, 'connected-services-pool-detail:advanced:header');
        expect(screen.findByTestId('connected-services-pool-detail:stale-probe-after')).not.toBeNull();
    });

    it('disables the fallback controls when automatic fallback is unavailable', async () => {
        const { screen } = await renderPoolDetail({}, { fallbackControlsEnabled: false, fallbackDisabledSubtitle: 'unsupported' });
        expect(switchByTestId(screen, 'connected-services-pool-detail:auto-switch:toggle').props.disabled).toBe(true);
        await act(async () => {
            switchByTestId(screen, 'connected-services-pool-detail:auto-switch:toggle').props.onValueChange?.(true);
        });
        await flush();
        expect(patch).not.toHaveBeenCalled();
        expect(memberRow(screen, 'backup').onMakeActive).toBeNull();
    });

    it('anchors Manage members to the empty pool invitation and adds the first shared member', async () => {
        const teamCredential = { teamId: 'design-team', resourceId: 'shared-one' };
        const { screen, group } = await renderPoolDetail({ members: [], activeAccountId: null }, {
            sharedCandidates: [{ teamCredential, title: 'Team subscription', eligible: true }],
        });
        expect(memberRows(screen)).toHaveLength(0);
        const empty = membersDropdown(screen).find((node) =>
            node.props.testID === 'connected-services-pool-detail:no-members' && node.props.action !== undefined);
        await act(async () => { empty.props.action.onPress(); });
        await vi.waitFor(() => expect(membersDropdown(screen).props.open).toBe(true));
        expect(membersDropdown(screen).props.items).toContainEqual(expect.objectContaining({
            id: 'team:shared-one', title: 'Team subscription',
        }));
        await act(async () => { membersDropdown(screen).props.onSelect('team:shared-one'); });
        await act(async () => { membersDropdown(screen).props.onOpenChange(false); });
        expect(mutationResults.addMember[0]?.members).toEqual([
            expect.objectContaining({ teamCredential, enabled: true }),
        ]);
        expect(addMember).toHaveBeenCalledWith({ group, teamCredential });
    });

    it('surfaces a failed mutation instead of letting the change fail silently', async () => {
        const { screen } = await renderPoolDetail({}, { error: 'connect_group_generation_conflict' });
        const errorNode = screen.root
            .findAll((node) => node.props?.testID === 'connected-services-pool-detail:error')
            .find((node) => node.props?.description === 'connect_group_generation_conflict');
        expect(errorNode).toBeTruthy();
        const none = await renderPoolDetail();
        expect(none.screen.root.findAll((node) => node.props?.testID === 'connected-services-pool-detail:error')).toHaveLength(0);
    });
});

function quotaLimitsMenu(screen: Screen) {
    return screen.root
        .findAll((candidate) => typeof candidate.type !== 'string' && Array.isArray(candidate.props.items) && typeof candidate.props.onSelect === 'function')
        .find((candidate) => candidate.props.items?.some((item: { title?: string }) => (
            item.title === 'connectedServices.detail.groupDetail.quotaLimitsAllTitle'
        )));
}

function moreMenu(screen: Screen) {
    const node = screen.root.findAll((candidate) => typeof candidate.type !== 'string' && Array.isArray(candidate.props.items) && typeof candidate.props.onSelect === 'function')
        .find((candidate) => candidate.props.items?.some((item: { id: string }) => item.id === 'delete'));
    if (!node) throw new Error('no pool menu');
    return node;
}
