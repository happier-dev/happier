import { projectMachineProvisionerOptionsFailure, readMachineProvisionerCredentialRefusal,
  type MachineProvisionerOptionsResultV1 } from '@happier-dev/plugin-sdk/machine-provisioners';
import { DIGITALOCEAN_NETWORK_LABELS } from '../ui/translations.js';
import type { createDigitalOceanNativeClient } from './nativeClient.js';
import type { NativeImage } from './schemas.js';
import { DIGITALOCEAN_PREPARATION_HOME } from './preparation.js';

type NativeOptions = Awaited<ReturnType<ReturnType<typeof createDigitalOceanNativeClient>['options']>>;

function supportsBootstrap(image: NativeImage): boolean {
  // DigitalOcean's provide-user-data documentation (verified 2026-10-08)
  // documents root cloud-init on these base images. Architecture is detected
  // by the host installer; an image name is not architecture evidence.
  return image.type === 'base' && (image.distribution === 'Ubuntu' || image.distribution === 'CentOS');
}

/** Native dimensions and constraints for reviewing a launch. */
export function projectDigitalOceanOptions(facts: NativeOptions): MachineProvisionerOptionsResultV1 {
  if (facts.kind !== 'available') return projectMachineProvisionerOptionsFailure(
    readMachineProvisionerCredentialRefusal(facts.status), facts.nativeCause);
  const images = facts.images.filter(supportsBootstrap);
  const regionIds = new Set(facts.regions.map(region => region.slug));
  const regionSizeSets = new Map(facts.regions.map(region => [region.slug, new Set(region.sizes)]));
  // DigitalOcean identifies Droplets as amd64 hosts in its native platform contract:
  // https://docs.digitalocean.com/products/container-registry/how-to/pull-mirror-images/
  return { base: { launch: {}, guestPlatform: 'linux', nativeFacts: { preparationGuest: {
    target: { os: 'linux', arch: 'x64' }, remoteHomeDir: DIGITALOCEAN_PREPARATION_HOME,
  } } }, dimensions: {
    size: facts.sizes.map(size => ({
      id: size.slug, title: size.slug,
      assignments: [{ path: 'sizeSlug', value: size.slug }], available: size.available, prices: size.prices,
      nativeFacts: { size: { id: size.slug, title: size.slug,
        cpuCores: size.vcpus, memoryBytes: size.memory * 1024 ** 2, diskBytes: size.disk * 1000 ** 3 },
        monthlyCapStatus: size.monthlyCapStatus },
    })),
    image: images.map(image => {
      // DigitalOcean names its own images by version alone ("24.04 (LTS) x64").
      const title = !image.distribution || image.name.startsWith(image.distribution) ? image.name : `${image.distribution} ${image.name}`;
      return {
        guestPlatform: 'linux', id: String(image.id), title, assignments: [{ path: 'imageId', value: image.id }],
        available: image.status === 'available', nativeFacts: { image: { id: String(image.id), title,
          ...(image.description ? { description: image.description } : {}) } },
      };
    }),
    location: facts.regions.map(region => ({
      id: region.slug, title: region.name, assignments: [{ path: 'regionSlug', value: region.slug }], available: region.available,
      nativeFacts: { location: { id: region.slug, title: region.name } },
    })),
    network: [false, true].map(ipv6 => ({
      id: String(Number(ipv6)), title: { key: `machineDigitalOcean.network.${ipv6 ? 'dual' : 'ipv4'}`,
        fallback: DIGITALOCEAN_NETWORK_LABELS.en[ipv6 ? 'dual' : 'ipv4'] },
      assignments: [{ path: 'publicNetworking', value: { ipv6 } }], nativeFacts: {
        network: { id: String(Number(ipv6)), title: { key: `machineDigitalOcean.network.${ipv6 ? 'dual' : 'ipv4'}`,
          fallback: DIGITALOCEAN_NETWORK_LABELS.en[ipv6 ? 'dual' : 'ipv4'] } },
      },
    })), duration: [],
  }, constraints: [
    ...facts.sizes.map(size => {
      const sizeRegions = new Set(size.regions);
      const optionIds: string[] = [];
      for (const region of facts.regions) {
        if (sizeRegions.has(region.slug) && regionSizeSets.get(region.slug)?.has(size.slug)) {
          optionIds.push(region.slug);
        }
      }
      return { when: { dimension: 'size' as const, optionIds: [size.slug] },
        requires: { dimension: 'location' as const, optionIds } };
    }),
    ...images.map(image => ({ when: { dimension: 'image' as const, optionIds: [String(image.id)] },
      requires: { dimension: 'location' as const, optionIds: image.regions.filter(region => regionIds.has(region)) } })),
  ] };
}

