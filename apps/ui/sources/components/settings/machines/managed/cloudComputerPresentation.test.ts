import { describe, expect, it } from 'vitest';
import type { CloudComputerOfferV1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';

import { t } from '@/text';
import { describeCloudComputerHours, readCloudComputerAsleepHours } from './cloudComputerPresentation';

const funding = { kind: 'home', size: 'small', teamId: 'acme' } as const;
const direct: CloudComputerOfferV1['sources'][number] = { team: { id: 'acme', name: 'Acme' }, includedMillicredits: 0, availableMillicredits: 0, directTeamProviderSizes: ['small'] };
const facts = (source: CloudComputerOfferV1['sources'][number]) => describeCloudComputerHours(funding, { loading: false, offer: { sizes: ['small'], sources: [source] } }, false);

describe('a cloud computer on a Team’s own provider', () => {
    it('is paid by that provider, with no hours to run out', () => {
        expect(facts(direct)).toEqual([{ id: 'paid-by', label: t('managedMachines.receipt.paidBy'), value: t('cloudComputers.teamProvider', { team: 'Acme' }) }]);
        expect(readCloudComputerAsleepHours(funding, { sizes: ['small'], sources: [direct] })).toBeNull();
    });

    it('names the Team’s hours too where they take over', () => {
        const [payer, left] = facts({ ...direct, includedMillicredits: 30_000, availableMillicredits: 12_000 });
        expect(payer?.value).toBe(t('cloudComputers.teamProviderThenHours', { team: 'Acme' }));
        expect(left?.id).toBe('hours-left');
    });

    it('keeps Start available when the Team still funds this computer through its bound provider', () => {
        const existing = { existingTeamFunding: 'provider' } as const;
        expect(readCloudComputerAsleepHours(funding, { sizes: ['small'], sources: [], ...existing })).toBeNull();
    });

    it.each(['usedUp', 'gone'] as const)('shows existing funding as %s even when there are no new computers', existingTeamFunding => {
        expect(readCloudComputerAsleepHours(funding, { sizes: [], sources: [], existingTeamFunding })).toBe(existingTeamFunding);
    });

    it('shows who paid for an existing Team computer when the Home offers no new computers', () => {
        expect(describeCloudComputerHours(funding, { loading: false, offer: { sizes: [], sources: [] } }, false, true))
            .toEqual([{ id: 'paid-by', label: t('managedMachines.receipt.paidBy'), value: t('cloudComputers.teamPays') }]);
    });

    it('names the Team on a computer that exists, whether or not its provider has a free place today', () => {
        for (const month of [{ includedMillicredits: 30_000, availableMillicredits: 12_000 }, { includedMillicredits: 0, availableMillicredits: 0 }]) {
            const read = (directTeamProviderSizes?: 'small'[]) => describeCloudComputerHours(funding, { loading: false, offer: { sizes: ['small'],
                sources: [{ team: direct.team, ...month, ...(directTeamProviderSizes ? { directTeamProviderSizes } : {}) }] } }, false, true);
            expect(read(['small'])[0]).toEqual({ id: 'paid-by', label: t('managedMachines.receipt.paidBy'), value: 'Acme' });
            expect(read()).toEqual(read(['small']));
        }
    });
});
