import { describe, expect, it } from 'vitest';
import { HAPPIER_PICKS_SOURCE_ID } from '@happier-dev/protocol/registries';
import { appListingByline, appListingCatalogFacts, appListingHeadlineFacts, appListingImage, appListingProse, curatedListingSentence } from './storeAppListingFacts';

const catalog = { title: 'Dokploy templates', url: 'https://templates.dokploy.com/meta.json' };

describe('appListingCatalogFacts', () => {
  it.each(['860e786', 'sha256:659211bcb2a6fc35a35da769d185715b96e6be03ba37dce2ddf703a20640f14d'])(
    'never shows a catalog pin as the App version (%s)', (version) => {
      expect(appListingCatalogFacts({ version, catalog })).toMatchObject({ version: null });
    });

  it('keeps a real version', () => {
    expect(appListingCatalogFacts({ version: '2.0.2', catalog }).version).toBe('2.0.2');
  });

  it('uses the App data version when the registry pin is a catalog content version', () => {
    expect(appListingCatalogFacts({ version: '0.0.0', appVersion: '17', catalog }).version).toBe('17');
  });

  it('keeps a real registry release when App data carries an auxiliary version', () => {
    expect(appListingCatalogFacts({ version: '2.0.2', appVersion: '17', catalog }).version).toBe('2.0.2');
  });

  it('names the catalog instead of linking its index as if it were the App', () => {
    expect(appListingCatalogFacts({ repository: catalog.url, catalog })).toMatchObject({ repository: null, sourceTitle: 'Dokploy templates' });
  });

  it('keeps the App repository when it is its own', () => {
    expect(appListingCatalogFacts({ repository: 'https://github.com/louislam/uptime-kuma', catalog }))
      .toMatchObject({ repository: 'https://github.com/louislam/uptime-kuma', sourceTitle: 'Dokploy templates' });
  });

  it('keeps a short summary as the purpose and moves a long one into the body, where it reads in full', () => {
    expect(appListingProse({ summary: 'Watch your sites.', about: 'The long story.' })).toEqual({ purpose: 'Watch your sites.', about: 'The long story.' });
    const long = 'Uptime Kuma is an open-source monitoring tool that tracks the uptime of your websites and services. Self-host it on your own server.';
    expect(appListingProse({ summary: long, about: null })).toEqual({ purpose: null, about: long });
    expect(appListingProse({ summary: long, about: long })).toEqual({ purpose: null, about: long });
  });

  it('leads with the curated sentence the row shows and keeps the upstream prose, whole, for the body', () => {
    const upstream = 'Uptime Kuma is a monitoring tool for tracking the status and performance of your applications in real-time.';
    expect(appListingProse({ curated: 'Watch the availability of your sites and services.', summary: upstream, about: null }))
      .toEqual({ purpose: 'Watch the availability of your sites and services.', about: upstream });
    expect(appListingProse({ curated: 'Watch your sites.', summary: 'Watch your sites.', about: null }))
      .toEqual({ purpose: 'Watch your sites.', about: null });
  });
});

describe('curatedListingSentence', () => {
  const pages = [{ sourceId: 'picks', discovery: { items: [
    { reference: { type: 'registryItem', kind: 'app', sourceId: 'templates', itemId: 'uptime-kuma' }, title: 'Uptime Kuma',
      description: ' Watch the availability of your sites and services. ' },
    { reference: { type: 'registryItem', kind: 'app', sourceId: 'templates', itemId: 'ntfy' }, title: 'ntfy' },
  ] } }] as never;

  it('reads the curated words for this exact item', () => {
    expect(curatedListingSentence(pages, { kind: 'app', sourceId: 'templates', itemId: 'uptime-kuma' }))
      .toBe('Watch the availability of your sites and services.');
  });

  it('says nothing for an item the curation does not describe', () => {
    expect(curatedListingSentence(pages, { kind: 'app', sourceId: 'templates', itemId: 'ntfy' })).toBeNull();
    expect(curatedListingSentence(pages, { kind: 'app', sourceId: 'other', itemId: 'uptime-kuma' })).toBeNull();
  });
});

describe('appListingByline', () => {
  const pages = (sourceId: string) => [{ sourceId, discovery: { items: [
    { reference: { type: 'registryItem', kind: 'app', sourceId: 'templates', itemId: 'uptime-kuma' }, title: 'Uptime Kuma' },
  ] } }] as never;
  const summary = { kind: 'app', sourceId: 'templates', itemId: 'uptime-kuma' } as const;

  it('says who makes the App, that Happier picked it, and its version', () => {
    expect(appListingByline({ summary, curation: pages(HAPPIER_PICKS_SOURCE_ID), repository: null,
      // The catalog files its own repository there and the App's project as the website.
      website: 'https://github.com/louislam/uptime-kuma?tab=readme-ov-file',
      sourceTitle: 'Service templates', version: 'Image tag 2' }))
      .toEqual({ maker: 'louislam', pickedByHappier: true, sourceTitle: null, version: 'Image tag 2' });
  });

  it('names the catalog instead where Happier did not pick it, and the catalog’s own publisher before the repository’s account', () => {
    expect(appListingByline({ summary: { ...summary, publisher: { name: 'Louis Lam' } }, curation: pages('someone-elses-catalog'),
      repository: 'https://github.com/louislam/uptime-kuma', sourceTitle: 'Service templates', version: null }))
      .toEqual({ maker: 'Louis Lam', pickedByHappier: false, sourceTitle: 'Service templates', version: null });
  });

  it('names no maker it cannot read', () => {
    expect(appListingByline({ summary, curation: [], repository: 'https://git.example.test/a/b', website: 'https://uptime.example.test', sourceTitle: null, version: null }).maker).toBeNull();
    expect(appListingByline({ summary, curation: [], repository: null, sourceTitle: null, version: null }).maker).toBeNull();
  });
});

describe('appListingImage', () => {
  const compose = (image: string) => ({ document: `services:\n  kuma:\n    image: ${image}\n`, profiles: [], services: ['kuma'] }) as never;

  it('names the image the primary service runs and whether it follows a tag', () => {
    expect(appListingImage(compose('louislam/uptime-kuma:2'))).toEqual({ reference: 'louislam/uptime-kuma:2', tag: '2', pinned: false });
  });

  it('reads an image pinned to a digest as pinned', () => {
    expect(appListingImage(compose('louislam/uptime-kuma@sha256:0123456789abcdef'))).toMatchObject({ pinned: true, tag: null });
  });

  it('says nothing when the image is chosen at deploy time', () => {
    expect(appListingImage(compose('${KUMA_IMAGE}'))).toBeNull();
  });
});

describe('appListingHeadlineFacts', () => {
  it('keeps the strip to facts no row below repeats: Runs, Needs, Licence', () => {
    expect(appListingHeadlineFacts({ services: 1, memoryBytes: 512 * 1024 * 1024, license: 'MIT' }).map(fact => fact.key))
      .toEqual(['runs', 'needs', 'licence']);
    expect(appListingHeadlineFacts({ services: 1, memoryBytes: null, license: null }).map(fact => fact.key)).toEqual(['runs']);
  });
});
