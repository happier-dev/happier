import { describe, expect, it } from 'vitest';
import { projectHetznerOptions } from './options.js';

function countArrayElementReads<T>(items: T[], onRead: () => void): T[] {
  return new Proxy(items, {
    get(target, prop, receiver) {
      if (typeof prop === 'string' && /^\d+$/.test(prop)) onRead();
      return Reflect.get(target, prop, receiver);
    },
  });
}

describe('machine-hetzner options projection cost contract (W31-I)', () => {
  it('pre-indexes location sizes and architectures in O(S*P) instead of O(L*I*P*S*P) nested scans', () => {
    const locations = Array.from({ length: 12 }, (_, i) => ({
      name: `loc-${String(i).padStart(2, '0')}`,
      description: `Location ${i}`,
      country: 'DE',
    }));

    let priceElementReads = 0;
    const count = () => { priceElementReads += 1; };

    const sizes = Array.from({ length: 80 }, (_, sIdx) => ({
      id: 100 + sIdx,
      name: `cx-${sIdx}`,
      architecture: sIdx % 2 === 0 ? 'x86' : 'arm',
      cores: 4,
      memory: 8,
      disk: 80,
      prices: countArrayElementReads(
        locations
          .filter((_, lIdx) => (sIdx + lIdx) % 11 !== 0)
          .map(loc => ({
            location: loc.name,
            hourly: { amount: '0.01', currency: 'EUR', unit: 'hour' as const },
            monthly: { amount: '5.00', currency: 'EUR', unit: 'month' as const },
          })),
        count,
      ),
    }));

    const images = [
      { id: 1, name: 'ubuntu-24.04', type: 'system', status: 'available', deprecated: null, architecture: 'x86', os_flavor: 'ubuntu', description: 'Ubuntu x86' },
      { id: 2, name: 'ubuntu-24.04', type: 'system', status: 'available', deprecated: null, architecture: 'arm', os_flavor: 'ubuntu', description: 'Ubuntu arm' },
      { id: 3, name: 'debian-13', type: 'system', status: 'available', deprecated: null, architecture: 'x86', os_flavor: 'debian', description: 'Debian x86' },
    ];

    const primaryIpPrices = (['ipv4', 'ipv6'] as const).map(type => ({
      type,
      prices: locations.map(loc => ({
        location: loc.name,
        hourly: { amount: type === 'ipv4' ? '0.001' : '0.000', currency: 'EUR', unit: 'hour' as const },
        monthly: { amount: type === 'ipv4' ? '0.60' : '0.00', currency: 'EUR', unit: 'month' as const },
      })),
    }));

    const result = projectHetznerOptions({
      locations,
      sizes,
      images,
      primaryIpPrices,
    } as any);

    // 80 sizes * ~11 prices = ~880 price entries. Single-pass indexing reads <= 2,000 entries
    // instead of ~40,000+ reads from nested location x ipType x cadence x sizes x prices scans.
    expect(priceElementReads).toBeLessThanOrEqual(2_500);

    // Exact semantic verification: default launch, location IP pricing constraints, architecture constraints.
    expect((result as any).base.launch).toEqual({ imageId: '1', locationId: 'loc-00' });
    const loc0 = (result as any).dimensions.location.find((l: any) => l.id === 'loc-00');
    expect(loc0.prices).toHaveLength(4);
    const expectedLoc0SizeIds = sizes
      .filter((_, sIdx) => sIdx % 11 !== 0)
      .map(s => String(s.id));
    expect(loc0.prices[0].when).toEqual([
      { dimension: 'size', optionIds: expectedLoc0SizeIds },
      { dimension: 'network', optionIds: ['10', '11'] },
    ]);
    expect(loc0.prices[2].when).toEqual([
      { dimension: 'size', optionIds: expectedLoc0SizeIds },
      { dimension: 'network', optionIds: ['01', '11'] },
    ]);
  });
});
