import { describe, expect, it, vi } from 'vitest';
import { HomeAdministrationEventV1Schema } from '@happier-dev/protocol/home/governance';

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string, params?: Record<string, unknown>) => params && 'area' in params ? `${key}(area=${params.area})` : params && 'setting' in params ? `${key}(setting=${params.setting})` : key });
});

import { isHomeBillingEvent, presentHomeAuditEvent, presentHomeBillingLedgerEvent } from './homeAuditPresentation';

const profile = { name: 'Alex', firstName: null, lastName: null, username: 'alex', avatarUrl: null };
const base = {
    id: 'event-1', at: 1,
    actor: { kind: 'account', accountId: 'operator', profile },
    target: { kind: 'account', id: 'subject', profile },
};

describe('fixed cost activity', () => {
    it.each([
        ['set', 'fixedCostSaved'],
        ['remove', 'fixedCostRemoved'],
    ] as const)('says that a fixed cost was %s, so the Activity page can draw the row', (operation, verb) => {
        const event = HomeAdministrationEventV1Schema.parse({ ...base, target: null, action: 'economics.fixedCosts.apply', summary: { id: 'cost-1', operation } });
        expect(presentHomeAuditEvent(event)).toMatchObject({
            verb: `homeGovernance.economics.${verb}`, area: 'homeGovernance.economics.title', changes: [],
        });
    });
});

describe('compute setting activity', () => {
    it.each([['HAPPIER_COMPUTE_DAILY_SPEND_USD', 'dailySpendLimit'], ['HAPPIER_COMPUTE_MONTHLY_SPEND_USD', 'monthlySpendLimit']] as const)('names %s as the page does', (key, label) => {
        const event = HomeAdministrationEventV1Schema.parse({ ...base, target: null, action: 'home.settings.set', summary: { secret: false, key, from: null, to: 20 } });
        expect(presentHomeAuditEvent(event).verb).toContain(`homeGovernance.compute.${label}`);
    });
});

describe('public-profile administration activity', () => {
    it.each([
        ['public_profile.restricted', 'profileRestricted'],
        ['public_profile.restored', 'profileRestored'],
    ] as const)('keeps %s distinct and presents its recorded reason', (action, verb) => {
        const event = HomeAdministrationEventV1Schema.parse({ ...base, action, summary: { reason: 'Reviewed impersonation report' } });
        expect(presentHomeAuditEvent(event)).toMatchObject({
            actorAccount: { id: 'operator', avatarUrl: null },
            verb: `homeGovernance.activity.${verb}`,
            area: 'homeGovernance.activity.areaPublicProfiles',
            changes: [{ label: 'homeGovernance.activity.fieldReason', from: 'homeGovernance.activity.valueEmpty', to: 'Reviewed impersonation report' }],
        });
    });

    it('presents the exact reclaimed handle, operator reason and owner notice from the committed event', () => {
        const event = HomeAdministrationEventV1Schema.parse({
            ...base, action: 'public_profile.handle_reclaimed',
            summary: { username: 'Reviewed.Handle', reason: 'Impersonation', notice: 'Choose a different username.' },
        });
        expect(presentHomeAuditEvent(event)).toMatchObject({
            verb: 'homeGovernance.activity.handleReclaimed',
            area: 'homeGovernance.activity.areaPublicProfiles',
            changes: [
                { label: 'homeGovernance.activity.fieldUsername', from: 'Reviewed.Handle', to: 'homeGovernance.activity.valueEmpty' },
                { label: 'homeGovernance.activity.fieldReason', from: 'homeGovernance.activity.valueEmpty', to: 'Impersonation' },
                { label: 'homeGovernance.activity.fieldNotice', from: 'homeGovernance.activity.valueEmpty', to: 'Choose a different username.' },
            ],
        });
    });
});

describe('hosted worker secret activity', () => {
    it.each([
        ['cloud_machine_wake', 'homeGovernance.activity.hostedSecretUsed(area=homeFeatures.machines.title)'],
        ['growth_x_publish', 'homeGovernance.activity.hostedSecretUsed(area=homeGovernance.economics.costGrowth)'],
        ['a_later_purpose', 'homeGovernance.activity.hostedSecretUsed(area=)'],
    ])('names the area that used the secret for %s, never the raw purpose, service or credential', (purpose, verb) => {
        const event = HomeAdministrationEventV1Schema.parse({ ...base, action: 'hosted_worker.secret_used',
            summary: { resourceId: 'secret-1', service: 'always_on', purpose, jobId: 'job-1' } });
        expect(presentHomeAuditEvent(event)).toMatchObject({
            verb,
            area: 'homeGovernance.activity.areaSecrets',
            subject: 'secret-1',
            changes: [],
        });
    });
});

it('shows a confirmed Machine action as controller activity', () => {
    const event = HomeAdministrationEventV1Schema.parse({ ...base,
        actor: { kind: 'managed_controller', accountId: null, profile: null },
        target: { kind: 'machine', id: 'managed-1', profile: null },
        action: 'machine.infrastructure_action', summary: { operation: 'stop' },
    });
    expect(presentHomeAuditEvent(event)).toMatchObject({
        actor: 'homeGovernance.activity.machineController',
        verb: 'homeGovernance.activity.infrastructureAction',
        area: 'homeGovernance.person.machines',
        subject: 'managed-1',
    });
});

describe('billing administration activity', () => {
    const billing = (action: string, summary: Record<string, unknown>) =>
        HomeAdministrationEventV1Schema.parse({ ...base, action, summary });

    it('reads a plan change on Activity and in the Billing timeline from the one presenter', () => {
        const event = billing('billing.plan.set', { planId: 'plus', reason: 'Asked by email', subscriptionId: 'sub-1', effectiveAt: 'renewal' });
        expect(presentHomeAuditEvent(event)).toMatchObject({
            verb: 'homeGovernance.billing.timeline.planSetActivity',
            area: 'homeGovernance.billing.timeline.area',
            changes: [{ label: 'homeGovernance.billing.timeline.fieldNote', to: 'Asked by email' }],
        });
        expect(isHomeBillingEvent(event)).toBe(true);
        if (!isHomeBillingEvent(event)) return;
        expect(presentHomeBillingLedgerEvent(event)).toMatchObject({
            id: 'event-1',
            glyph: 'arrows-down-up',
            title: 'homeGovernance.billing.timeline.planSet',
            detail: [
                'homeGovernance.billing.timeline.polarAtRenewal',
                'homeGovernance.billing.timeline.by',
                'homeGovernance.billing.timeline.quoted',
            ].join(' · '),
            amount: null,
        });
    });

    it('tells a grant ended from a subscription cancelled, with the refund as Polar answered', () => {
        const cancelled = billing('billing.plan.cancel', { revoked: 0, subscriptionId: 'sub-1', timing: 'now', refundStatus: 'refused' });
        const ended = billing('billing.plan.cancel', { revoked: 1 });
        if (!isHomeBillingEvent(cancelled) || !isHomeBillingEvent(ended)) throw new Error('billing events');
        expect(presentHomeBillingLedgerEvent(cancelled)).toMatchObject({
            title: 'homeGovernance.billing.timeline.planCancelled',
            detail: expect.stringContaining('homeGovernance.billing.timeline.refundRefused'),
        });
        expect(presentHomeBillingLedgerEvent(ended).title).toBe('homeGovernance.billing.timeline.grantEnded');
    });

    it('shows an unconfirmed subscription cancellation without presenting it as ended', () => {
        const event = billing('billing.plan.cancel', {
            revoked: 0, subscriptionId: 'sub-1', timing: 'now', refundStatus: 'refused', refundReason: 'provider_unavailable',
        });
        expect(presentHomeAuditEvent(event)).toMatchObject({
            verb: '· homeGovernance.errorOutcomeUnknownTitle',
            subject: expect.stringContaining('homeGovernance.billing.sheets.cancelTitle'),
        });
        if (!isHomeBillingEvent(event)) throw new Error('billing event');
        const entry = presentHomeBillingLedgerEvent(event);
        expect(entry.title).toBe('homeGovernance.errorOutcomeUnknownTitle');
        expect(entry.detail).not.toContain('homeGovernance.billing.timeline.now');
        expect(entry.detail).not.toContain('homeGovernance.billing.timeline.refundRefused');
    });

    it('shows a refund refused after normal expiry in Activity and billing history', () => {
        const event = billing('billing.plan.cancel', {
            revoked: 0, subscriptionId: 'sub-1', timing: 'now', refundStatus: 'refused', refundReason: 'ended_normally',
        });
        expect(presentHomeAuditEvent(event)).toMatchObject({
            subject: expect.stringContaining('homeGovernance.billing.sheets.refund'),
            verb: '· homeGovernance.billing.sheets.refundRefused',
        });
        if (!isHomeBillingEvent(event)) throw new Error('billing event');
        const entry = presentHomeBillingLedgerEvent(event);
        expect(entry.title).toBe('homeGovernance.billing.sheets.refund');
        expect(entry.detail).toContain('homeGovernance.billing.sheets.refundRefused');
        expect(entry.detail).not.toContain('homeGovernance.billing.timeline.now');
    });

    it('signs a credit correction and keeps other events out of the billing timeline', () => {
        const removed = billing('billing.credits.adjust', { meter: 'sandbox_credits', amount: -2000, key: 'k-1' });
        if (!isHomeBillingEvent(removed)) throw new Error('billing event');
        expect(presentHomeBillingLedgerEvent(removed)).toMatchObject({
            title: 'homeGovernance.billing.timeline.creditsRemoved',
            amount: '−cloudComputers.hours',
        });
        const role = HomeAdministrationEventV1Schema.parse({ ...base, action: 'account.role.set', summary: { from: 'member', to: 'admin' } });
        expect(isHomeBillingEvent(role)).toBe(false);
    });
});

describe('compute settings activity', () => {
    it('names the Cloud computers page and never prints a list as a value', () => {
        const event = HomeAdministrationEventV1Schema.parse({ ...base, action: 'home.settings.set', target: null,
            summary: { key: 'HAPPIER_COMPUTE_PROVIDERS', secret: false, from: [], to: [{ id: 'entry' }] } });
        expect(presentHomeAuditEvent(event)).toMatchObject({ area: 'homeGovernance.compute.title', changes: [] });
    });
});

describe('Community listing activity', () => {
    it.each([
        ['community_index.listing.verification.granted', 'communityListingVerified'],
        ['community_index.listing.verification.revoked', 'communityListingVerificationRevoked'],
    ] as const)('says what %s did and why', (action, verb) => {
        const event = HomeAdministrationEventV1Schema.parse({ ...base, action, summary: { slug: 'icons', reason: 'Reviewed source' } });
        expect(presentHomeAuditEvent(event)).toMatchObject({
            verb: `homeGovernance.activity.${verb}`,
            area: 'homeGovernance.activity.areaCommunityIndex',
            changes: [{ label: 'homeGovernance.activity.fieldReason', to: 'Reviewed source' }],
        });
    });
});
