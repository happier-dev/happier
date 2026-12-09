import type { MachineProvisionerOptionsResultV1 } from '@happier-dev/plugin-sdk/machine-provisioners';
import { HETZNER_NETWORK_LABELS, HETZNER_PRICE_LABELS } from '../ui/translations.js';
import type { createHetznerNativeClient } from './nativeClient.js';
import { HETZNER_PREPARATION_HOME } from './preparation.js';

type HetznerOptions = Awaited<ReturnType<ReturnType<typeof createHetznerNativeClient>['options']>>;
// REST v1 Image.os_flavor (hcloud-python v2.11.0, images/domain.py).
// Unknown/custom images carry no guest-platform claim, regardless of their name.
const LINUX_IMAGE_FLAVORS = new Set(['ubuntu', 'centos', 'debian', 'fedora']);
// General-purpose server systems, in presentation order. Native ids and architectures stay distinct.
const SERVER_IMAGES = ['ubuntu-24.04', 'debian-13', 'ubuntu-22.04'] as const;
function priceLabel(id: keyof typeof HETZNER_PRICE_LABELS.en) {
  return { key: `machineHetzner.prices.${id}`, fallback: HETZNER_PRICE_LABELS.en[id] };
}
/** Native public-networking choices; the id encodes the two flags. */
const PUBLIC_NETWORKING = [
  { ipv4: true, ipv6: false, label: 'ipv4' }, { ipv4: false, ipv6: true, label: 'ipv6' }, { ipv4: true, ipv6: true, label: 'dual' },
] as const;
const NETWORK_OPTION_IDS_BY_IP_TYPE = {
  ipv4: PUBLIC_NETWORKING.filter(network => network.ipv4).map(network => `${Number(network.ipv4)}${Number(network.ipv6)}`),
  ipv6: PUBLIC_NETWORKING.filter(network => network.ipv6).map(network => `${Number(network.ipv4)}${Number(network.ipv6)}`),
} as const;

/** Native dimensions and constraints for reviewing a launch. */
export function projectHetznerOptions(facts: HetznerOptions): MachineProvisionerOptionsResultV1 {
  const imagesByName = new Map<string, typeof facts.images>();
  for (const image of facts.images) {
    if (image.name === null || image.type !== 'system' || image.status !== 'available' || image.deprecated !== null) continue;
    const bucket = imagesByName.get(image.name);
    if (bucket) bucket.push(image);
    else imagesByName.set(image.name, [image]);
  }
  const images = SERVER_IMAGES.flatMap(name => imagesByName.get(name) ?? []);
  const locationIds = new Set(facts.locations.map(location => location.name));
  const pricedArchitectures = new Set<string>();
  const sizeIdsByLocation = new Map<string, string[]>();
  const locationsByArchitecture = new Map<string, Set<string>>();
  const sizeIdsByArchitecture = new Map<string, string[]>();
  const validPricesBySizeId = new Map<string, typeof facts.sizes[number]['prices']>();
  const validLocationsBySizeId = new Map<string, string[]>();
  const sizeHasPrices = new Set<string>();
  for (const size of facts.sizes) {
    const id = String(size.id);
    const archSizes = sizeIdsByArchitecture.get(size.architecture);
    if (archSizes) archSizes.push(id);
    else sizeIdsByArchitecture.set(size.architecture, [id]);
    let archLocations = locationsByArchitecture.get(size.architecture);
    if (!archLocations) {
      archLocations = new Set<string>();
      locationsByArchitecture.set(size.architecture, archLocations);
    }
    const seenForSize = new Set<string>();
    const validPrices: typeof size.prices = [];
    const validLocations: string[] = [];
    let hasAnyPrice = false;
    for (const price of size.prices) {
      hasAnyPrice = true;
      if (!seenForSize.has(price.location)) {
        seenForSize.add(price.location);
        const locSizes = sizeIdsByLocation.get(price.location);
        if (locSizes) locSizes.push(id);
        else sizeIdsByLocation.set(price.location, [id]);
        archLocations.add(price.location);
      }
      if (locationIds.has(price.location)) {
        validPrices.push(price);
        validLocations.push(price.location);
      }
    }
    if (hasAnyPrice) {
      sizeHasPrices.add(id);
      pricedArchitectures.add(size.architecture);
    }
    validPricesBySizeId.set(id, validPrices);
    validLocationsBySizeId.set(id, validLocations);
  }
  const imageIdsByArchitecture = new Map<string, string[]>();
  for (const image of images) {
    const ids = imageIdsByArchitecture.get(image.architecture);
    if (ids) ids.push(String(image.id));
    else imageIdsByArchitecture.set(image.architecture, [String(image.id)]);
  }
  const primaryIpPricesByLocation = new Map<string, Array<{
    ipType: 'ipv4' | 'ipv6';
    price: NonNullable<HetznerOptions['primaryIpPrices']>[number]['prices'][number];
  }>>();
  for (const ip of facts.primaryIpPrices ?? []) {
    for (const price of ip.prices) {
      const bucket = primaryIpPricesByLocation.get(price.location);
      const entry = { ipType: ip.type, price };
      if (bucket) bucket.push(entry);
      else primaryIpPricesByLocation.set(price.location, [entry]);
    }
  }
  const defaultImage = images.find(image => image.name === SERVER_IMAGES[0] && pricedArchitectures.has(image.architecture));
  // Prices are location-specific. Start with a visible place that currently offers the default system's architecture.
  const defaultLocation = defaultImage
    ? facts.locations.find(location => locationsByArchitecture.get(defaultImage.architecture)?.has(location.name))
    : facts.locations.find(location => (sizeIdsByLocation.get(location.name)?.length ?? 0) > 0);
  return { base: { launch: { ...(defaultImage ? { imageId: String(defaultImage.id) } : {}),
    ...(defaultLocation ? { locationId: defaultLocation.name } : {}) } }, dimensions: {
    size: facts.sizes.map(size => {
      const id = String(size.id);
      return {
        id, title: size.name, assignments: [{ path: 'serverTypeId', value: id }],
        available: sizeHasPrices.has(id),
        prices: (validPricesBySizeId.get(id) ?? []).flatMap(price => [price.hourly, price.monthly].map(nativePrice => ({
          ...nativePrice, label: priceLabel('compute'), when: [{ dimension: 'location' as const, optionIds: [price.location] }],
        }))),
        nativeFacts: { size: { id, title: size.name, cpuCores: size.cores,
          memoryBytes: size.memory * 1024 ** 3, diskBytes: size.disk * 1000 ** 3 } },
      };
    }),
    image: images.map(image => {
      const title = `${image.name ?? String(image.id)} (${image.architecture === 'arm' ? 'ARM64' : 'x86-64'})`;
      return {
        id: String(image.id), title, assignments: [{ path: 'imageId', value: String(image.id) }],
        ...(image.os_flavor && LINUX_IMAGE_FLAVORS.has(image.os_flavor) ? { guestPlatform: 'linux' as const } : {}),
        nativeFacts: { ...(image.os_flavor && LINUX_IMAGE_FLAVORS.has(image.os_flavor) ? {
          preparationGuest: { target: { os: 'linux' as const, arch: image.architecture === 'arm' ? 'arm64' as const : 'x64' as const }, remoteHomeDir: HETZNER_PREPARATION_HOME },
        } : {}), image: { id: String(image.id), title,
          ...(image.description ? { description: image.description } : {}) } },
      };
    }),
    location: facts.locations.map(location => {
      const locationSizeIds = sizeIdsByLocation.get(location.name) ?? [];
      return {
        id: location.name, title: location.description ?? location.name, assignments: [{ path: 'locationId', value: location.name }],
        prices: (primaryIpPricesByLocation.get(location.name) ?? []).flatMap(({ ipType, price }) =>
          [price.hourly, price.monthly].map(nativePrice => ({
            ...nativePrice, label: priceLabel(ipType === 'ipv4' ? 'primaryIpv4' : 'primaryIpv6'),
            // An IP add-on is never a stand-in for an unavailable compute rate.
            when: [{ dimension: 'size' as const, optionIds: [...locationSizeIds] },
              { dimension: 'network' as const, optionIds: [...NETWORK_OPTION_IDS_BY_IP_TYPE[ipType]] }],
          }))),
        nativeFacts: { location: { id: location.name, title: location.description ?? location.name,
          ...(location.country ? { countryCode: location.country } : {}) } },
      };
    }),
    network: PUBLIC_NETWORKING.map(({ label, ...publicNetworking }) => ({
      id: `${Number(publicNetworking.ipv4)}${Number(publicNetworking.ipv6)}`,
      title: { key: `machineHetzner.network.${label}`, fallback: HETZNER_NETWORK_LABELS.en[label] },
      assignments: [{ path: 'publicNetworking', value: publicNetworking }], nativeFacts: {
        network: { id: `${Number(publicNetworking.ipv4)}${Number(publicNetworking.ipv6)}`,
          title: { key: `machineHetzner.network.${label}`, fallback: HETZNER_NETWORK_LABELS.en[label] } },
      },
    })), duration: [],
  }, constraints: [
    ...facts.sizes.map(size => {
      const id = String(size.id);
      return { when: { dimension: 'size' as const, optionIds: [id] },
        requires: { dimension: 'location' as const, optionIds: validLocationsBySizeId.get(id) ?? [] } };
    }),
    ...[...sizeIdsByArchitecture.entries()].map(([architecture, sizeIds]) => ({
      when: { dimension: 'size' as const, optionIds: sizeIds },
      requires: { dimension: 'image' as const, optionIds: imageIdsByArchitecture.get(architecture) ?? [] },
    })),
  ] };
}
