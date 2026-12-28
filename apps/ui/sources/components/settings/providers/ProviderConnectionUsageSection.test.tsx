import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ProviderUsageParseResultV1Schema, type ProviderUsageSourceV1 } from '@happier-dev/protocol/providers/contributions';
import { createProviderErrorV1, type ProviderErrorCodeV1 } from '@happier-dev/protocol/providers/errors';
import { acquireProviderConnectionUsageV1 } from '@happier-dev/protocol/providers/acquireProviderConnectionUsageV1';
import { DaemonProviderUsageRefreshResponseV1Schema } from '@happier-dev/protocol/rpc';
import { formatUsageCost } from '@happier-dev/protocol/usage/usageFormatting';

import { ItemList } from '@/components/ui/lists/ItemList';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { t } from '@/text';
import { presentProviderConnectionUsage } from '@/sync/domains/connectedServices/accountUsage/presentProviderConnectionUsage';

import { OPENROUTER_PROVIDER_CONTRIBUTION } from '../../../../../../packages/plugins/openrouter/src/provider/contribution';
import { parseOpenRouterKeyUsage } from '../../../../../../packages/plugins/openrouter/src/provider/usage/parsers';

import { ProviderConnectionUsageSectionView } from './ProviderConnectionUsageSection';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const [keySource, creditSource] = OPENROUTER_PROVIDER_CONTRIBUTION.usageSources;

/** A refresh that answered, with one failed source per entry, exactly as the daemon reports it. */
function failedRefresh(failures: Readonly<Record<string, ProviderErrorCodeV1>>) {
    return presentProviderConnectionUsage({
        sources: [keySource, creditSource],
        isBillingSlotBound: () => true,
        view: {
            result: DaemonProviderUsageRefreshResponseV1Schema.parse({
                status: 'success',
                sources: Object.entries(failures).map(([sourceId, code]) => ({ sourceId, status: 'error', error: createProviderErrorV1(code, {}) })),
            }),
            snapshotsBySourceId: {},
            stateBySourceId: {},
        },
    });
}

async function renderSection(
    presentation: ReturnType<typeof presentProviderConnectionUsage>,
    handlers: Readonly<{ onChooseApiKey?: (() => void) | null; onChooseBillingKey?: ((slotId: string) => void) | null }> = {},
) {
    const refresh = vi.fn();
    const onChooseApiKey = handlers.onChooseApiKey === undefined ? vi.fn() : handlers.onChooseApiKey;
    const onChooseBillingKey = handlers.onChooseBillingKey === undefined ? vi.fn() : handlers.onChooseBillingKey;
    const screen = await renderScreen(
        <ItemList>
            <ProviderConnectionUsageSectionView
                providerName="OpenRouter" websiteUrl="https://openrouter.ai" presentation={presentation} refreshing={false} failed={false}
                refresh={refresh} onOpenApproval={null} isBillingKeySaved={slotId => presentation.billingSlots.some(slot => slot.slotId === slotId && slot.bound)}
                onChooseBillingKey={onChooseBillingKey} onChooseApiKey={onChooseApiKey}
            />
        </ItemList>,
    );
    return { screen, refresh, onChooseApiKey, onChooseBillingKey };
}

const KEY_ACTION = 'provider-connection-usage:error:key-usage:action';
const CREDITS_ACTION = 'provider-connection-usage:error:account-credits:action';
const actionTitle = (screen: Awaited<ReturnType<typeof renderSection>>['screen'], testID: string) =>
    screen.findByTestId(testID)?.props.accessibilityLabel;

describe('ProviderConnectionUsageSectionView failure recovery', () => {
    it('formats explicit CNY and legacy USD without conversion, preserving a negative balance', async () => {
        const base = failedRefresh({});
        const presentation = { ...base, groups: [{ scope: 'account' as const, meters: [
            { meterId: 'cny', label: 'Balance (CNY)', unit: 'usd' as const, currency: 'CNY',
                amount: { kind: 'remaining' as const, remaining: -0.0123 }, remainingPct: null, tone: 'danger' as const, estimated: false },
            { meterId: 'usd', label: 'Legacy USD', unit: 'usd' as const,
                amount: { kind: 'used' as const, used: 1.25 }, remainingPct: null, tone: 'neutral' as const, estimated: false },
        ] }] };
        const { screen } = await renderSection(presentation);
        const rendered = screen.getTextContent();
        expect(rendered).toContain(`−${formatUsageCost(0.0123, 'CNY')}`);
        expect(rendered).toContain(formatUsageCost(1.25, 'USD'));
    });
    it('reads a window the provider reports only as a share, with its reset, never as unavailable', async () => {
        const base = failedRefresh({});
        const { screen } = await renderSection({ ...base, groups: [{ scope: 'account' as const, meters: [
            { meterId: 'weekly', label: 'Weekly quota', unit: 'unknown' as const, amount: null, remainingPct: 90,
                resetAtMs: Date.now() + 3 * 60 * 60_000 + 30_000, tone: 'success' as const, estimated: false },
            { meterId: 'unread', label: 'Credits', unit: 'usd' as const, amount: null, remainingPct: null,
                tone: 'neutral' as const, estimated: false },
        ] }] });
        const label = (id: string) => String(screen.findByTestId(`provider-connection-usage:meter:${id}`)?.props.accessibilityLabel);
        expect(label('weekly')).toContain('90%');
        expect(label('weekly')).toContain('3h');
        expect(label('weekly')).not.toContain(t('common.unavailable'));
        expect(label('unread')).toContain(t('common.unavailable'));
    });
    it('says a negative balance needs credit and opens the provider, and says nothing for a positive one', async () => {
        const withBalance = (remaining: number) => ({ ...failedRefresh({}), groups: [{ scope: 'account' as const, meters: [
            { meterId: 'balance', label: 'Balance (USD)', unit: 'usd' as const, amount: { kind: 'remaining' as const, remaining },
                remainingPct: null, tone: 'neutral' as const, estimated: false },
        ] }] });
        const overdrawn = await renderSection(withBalance(-0.01));
        expect(overdrawn.screen.getTextContent()).toContain(t('session.runtimeFailure.providerCreditRequired'));
        expect(actionTitle(overdrawn.screen, 'provider-connection-usage:credit-required:action')).toBe(t('settingsProviders.links.providerWebsite'));
        const funded = await renderSection(withBalance(4.2));
        expect(funded.screen.findByTestId('provider-connection-usage:credit-required')).toBeNull();
    });
    it('takes a missing API key to the API key picker instead of offering a Retry that cannot help', async () => {
        const { screen, refresh, onChooseApiKey } = await renderSection(failedRefresh({ 'key-usage': 'provider_secret_missing' }));
        expect(actionTitle(screen, KEY_ACTION)).toBe('Add key');
        await screen.pressByTestIdAsync(KEY_ACTION);
        expect(onChooseApiKey).toHaveBeenCalledOnce();
        expect(refresh).not.toHaveBeenCalled();
    });

    it('takes a rejected billing key to its own slot, and a transient failure beside it keeps the one Retry', async () => {
        const { screen, refresh, onChooseApiKey, onChooseBillingKey } = await renderSection(
            failedRefresh({ 'key-usage': 'provider_endpoint_rate_limited', 'account-credits': 'provider_endpoint_unauthorized' }),
        );
        expect(actionTitle(screen, KEY_ACTION)).toBe('Retry');
        expect(actionTitle(screen, CREDITS_ACTION)).toBe('Replace');
        await screen.pressByTestIdAsync(CREDITS_ACTION);
        expect(onChooseBillingKey).toHaveBeenCalledWith('managementKey', 'repair');
        await screen.pressByTestIdAsync(KEY_ACTION);
        expect(refresh).toHaveBeenCalledOnce();
        expect(onChooseApiKey).not.toHaveBeenCalled();
    });

    it('keeps Retry on the first failure that no key picker answers when an earlier one needs a key', async () => {
        const { screen, refresh } = await renderSection(
            failedRefresh({ 'key-usage': 'provider_secret_missing', 'account-credits': 'provider_endpoint_unreachable' }),
        );
        expect(actionTitle(screen, KEY_ACTION)).toBe('Add key');
        expect(actionTitle(screen, CREDITS_ACTION)).toBe('Retry');
        await screen.pressByTestIdAsync(CREDITS_ACTION);
        expect(refresh).toHaveBeenCalledOnce();
    });

    it('still offers Retry for a non-key failure, and when the connection has no key picker to open', async () => {
        const transient = await renderSection(failedRefresh({ 'key-usage': 'provider_endpoint_unreachable' }));
        expect(actionTitle(transient.screen, KEY_ACTION)).toBe('Retry');
        await transient.screen.pressByTestIdAsync(KEY_ACTION);
        expect(transient.refresh).toHaveBeenCalledOnce();
        expect(transient.onChooseApiKey).not.toHaveBeenCalled();

        const noPicker = await renderSection(failedRefresh({ 'key-usage': 'provider_secret_missing' }), { onChooseApiKey: null });
        expect(actionTitle(noPicker.screen, KEY_ACTION)).toBe('Retry');
    });

    it('takes a connection-level missing key to the API key picker too', async () => {
        const presentation = presentProviderConnectionUsage({
            sources: [keySource], isBillingSlotBound: () => true,
            view: {
                result: DaemonProviderUsageRefreshResponseV1Schema.parse({ status: 'error', error: createProviderErrorV1('provider_secret_missing', {}) }),
                snapshotsBySourceId: {}, stateBySourceId: {},
            },
        });
        const { screen, refresh, onChooseApiKey } = await renderSection(presentation);
        await screen.pressByTestIdAsync('provider-connection-usage:error:action');
        expect(onChooseApiKey).toHaveBeenCalledOnce();
        expect(refresh).not.toHaveBeenCalled();
    });
});

describe('ProviderConnectionUsageSectionView without a machine', () => {
    const asOf = 'provider-connection-usage:as-of';
    const allowance = 'provider-connection-usage:meter:key-allowance';
    const addManagementKey = 'provider-connection-usage:billing-key:managementKey.choose';

    async function renderRefresh(data: Record<string, number | null> | null) {
        const sources = [keySource, creditSource];
        const result = await acquireProviderConnectionUsageV1({
            providerId: OPENROUTER_PROVIDER_CONTRIBUTION.id, identity: {}, sources, now: () => 1_000, staleAfterMs: 60_000,
            async read(source) {
                if (source.id === creditSource.id) return { status: 'not_configured' };
                if (data === null) return { status: 'error', error: createProviderErrorV1('provider_contribution_unavailable', {}) };
                const { meters } = ProviderUsageParseResultV1Schema.parse(parseOpenRouterKeyUsage({ data }));
                return { status: 'observed', subject: 'key', meters };
            },
        });
        expect(result).toMatchObject({ status: 'success', sources: [
            { sourceId: keySource.id, status: data === null ? 'error' : 'ok' },
            { sourceId: creditSource.id, status: 'not_configured' },
        ] });
        return renderSection(presentProviderConnectionUsage({
            sources,
            isBillingSlotBound: () => false,
            view: {
                result,
                snapshotsBySourceId: Object.fromEntries(result.status === 'success'
                    ? result.sources.flatMap(source => source.status === 'ok' ? [[source.sourceId, source.snapshot]] : []) : []),
                stateBySourceId: {},
            },
        }));
    }

    it('shows key spend with an optional Management key for the unread Account balance', async () => {
        const { screen, onChooseBillingKey } = await renderRefresh({ usage: 4, limit: 10, limit_remaining: 7 });
        expect(screen.findByTestId(asOf)).not.toBeNull();
        expect(screen.getTextContent()).toContain(formatUsageCost(4, 'USD'));
        expect(String(screen.findByTestId(allowance)?.props.accessibilityLabel)).toContain(formatUsageCost(7, 'USD'));
        expect(screen.getTextContent()).toContain(t('settingsProvidersCollection.usage.billingKeyMissing'));
        await screen.pressByTestIdAsync(addManagementKey);
        expect(onChooseBillingKey).toHaveBeenCalledWith('managementKey', undefined);
    });

    it('shows the failed key read with Retry and still offers to add a Management key', async () => {
        const { screen, refresh } = await renderRefresh(null);
        expect(screen.findByTestId(asOf)).toBeNull();
        expect(screen.getTextContent()).toContain(t('settingsProvidersCollection.usage.keyFailed'));
        expect(screen.findByTestId(addManagementKey)).not.toBeNull();
        await screen.pressByTestIdAsync(KEY_ACTION);
        expect(refresh).toHaveBeenCalledOnce();
    });

    it('shows spend for an uncapped key without inventing a remaining allowance', async () => {
        const { screen } = await renderRefresh({ usage: 4, limit: null, limit_remaining: null });
        expect(screen.findByTestId(asOf)).not.toBeNull();
        expect(screen.getTextContent()).toContain(formatUsageCost(4, 'USD'));
        expect(String(screen.findByTestId(allowance)?.props.accessibilityLabel)).toContain(t('common.unavailable'));
    });

    it('gives a single reason and no timestamp when an uncapped key has no figures', async () => {
        const { screen } = await renderRefresh({ limit: null, limit_remaining: null });
        expect(screen.findByTestId(asOf)).toBeNull();
        expect(screen.findByTestId('provider-connection-usage:unavailable')).not.toBeNull();
        expect(screen.findByTestId(allowance)).toBeNull();
        expect(screen.findByTestId(addManagementKey)).not.toBeNull();
    });

    async function renderUnchecked(sources: readonly ProviderUsageSourceV1[]) {
        const presentation = presentProviderConnectionUsage({ sources, isBillingSlotBound: () => false, view: null });
        return renderScreen(
            <ItemList>
                <ProviderConnectionUsageSectionView
                    providerName="OpenRouter" presentation={presentation} refreshing={false} failed={false}
                    refresh={null} onOpenApproval={null} isBillingKeySaved={() => false}
                    onChooseBillingKey={vi.fn()} onChooseApiKey={vi.fn()}
                />
            </ItemList>,
        );
    }

    it('leaves the missing machine to the machine section: no section when nothing here can be used', async () => {
        const screen = await renderUnchecked([keySource]);
        expect(screen.findByTestId('provider-connection-usage')).toBeNull();
        expect(screen.findByTestId('provider-connection-usage:not-checked')).toBeNull();
    });

    it('keeps the billing key that needs no machine, without repeating that a machine is missing', async () => {
        const screen = await renderUnchecked([keySource, creditSource]);
        expect(screen.findByTestId('provider-connection-usage:billing-key:managementKey')).not.toBeNull();
        expect(screen.findByTestId('provider-connection-usage:not-checked')).toBeNull();
    });

    it('leaves a stale grant to the switch that repairs it, instead of saying it again here', async () => {
        const presentation = { ...presentProviderConnectionUsage({ sources: [keySource], isBillingSlotBound: () => true, view: null }),
            connectionError: createProviderErrorV1('provider_account_grant_stale', { connectionId: 'pc_a' }) };
        const screen = await renderScreen(
            <ItemList>
                <ProviderConnectionUsageSectionView
                    providerName="OpenRouter" presentation={presentation} refreshing={false} failed={false}
                    refresh={vi.fn()} onOpenApproval={null} isBillingKeySaved={() => true}
                    onChooseBillingKey={vi.fn()} onChooseApiKey={vi.fn()}
                />
            </ItemList>,
        );
        expect(screen.findByTestId('provider-connection-usage:error')).toBeNull();
    });
});
