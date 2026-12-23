import {
  CommunityIndexGalleryKeyV1Schema,
  CommunityIndexListingReadV1Schema,
  CommunityIndexReportReceiptV1Schema,
  communityIndexPublicReportRequestV1,
  CommunityIndexNotFoundV1Schema,
  CommunityIndexRestrictedV1Schema,
  HAPPIER_COMMUNITY_SOURCE_ID,
  RegistryItemV1Schema,
  communityIndexListingMediaHttpPathV1,
  communityIndexListingUrlV1,
  communityIndexVersionUrlV1,
  parseHappierCatalogV1,
} from '@happier-dev/protocol/registries';

const base = '/r11/data/store';
const canonicalSlug = /^item-([a-zA-Z0-9-]+)-[a-f0-9]{20}$/;
const communityPrefix = 'item-community-';

export function communityStoreItemSlug(itemId) {
  return `${communityPrefix}${itemId}`;
}

function projectCommunitySummary(summary, extra = {}) {
  const { kind, itemId } = summary;
  return {
    ...summary,
    slug: communityStoreItemSlug(itemId),
    sourceId: HAPPIER_COMMUNITY_SOURCE_ID,
    category: summary.appMetadata?.category ?? 'Community',
    updatedAt: summary.updatedAt === undefined ? undefined : new Date(summary.updatedAt).toISOString().slice(0, 10),
    ref: { type: 'registryItem', kind, sourceId: HAPPIER_COMMUNITY_SOURCE_ID, itemId },
    ...extra,
  };
}

export function createStoreData(fetchFile = fetch, communityCatalogUrl = import.meta.env?.HAPPIER_COMMUNITY_CATALOG_URL) {
  const files = new Map();
  let pendingCommunityCatalog = null;

  function read(path) {
    if (!files.has(path)) {
      files.set(path, fetchFile(`${base}/${path}.json`).then(response => {
        if (!response.ok) throw new Error(`Store data ${response.status}`);
        return response.json();
      }).catch(error => {
        files.delete(path);
        throw error;
      }));
    }
    return files.get(path);
  }

  function fetchCommunityCatalog(signal) {
    if (!communityCatalogUrl) return Promise.resolve([]);
    return Promise.resolve()
      .then(() => fetchFile(communityCatalogUrl, { cache: 'no-cache', credentials: 'omit', signal }))
      .then(async response => {
        if (!response.ok) return [];
        const parsed = parseHappierCatalogV1(await response.json());
        return parsed.items.map(({ summary }) => projectCommunitySummary(summary));
      })
      .catch(() => []);
  }

  function readCommunityCatalog(signal) {
    if (signal) return fetchCommunityCatalog(signal);
    if (!pendingCommunityCatalog) {
      const pending = fetchCommunityCatalog();
      pendingCommunityCatalog = pending;
      void pending.finally(() => {
        if (pendingCommunityCatalog === pending) pendingCommunityCatalog = null;
      });
    }
    return pendingCommunityCatalog;
  }

  async function readCommunityListing(slug, signal) {
    const itemId = slug.slice(communityPrefix.length);
    const url = new URL(communityIndexListingUrlV1(communityCatalogUrl, itemId));
    url.searchParams.set('creatorProfile', '1');
    const response = await fetchFile(url.href, { cache: 'no-cache', credentials: 'omit', signal });
    const body = await response.json();
    if (response.status === 403) return CommunityIndexRestrictedV1Schema.parse(body);
    if (response.status === 404) return CommunityIndexNotFoundV1Schema.parse(body);
    if (!response.ok) throw new Error(`Community listing ${response.status}`);

    const { summary, markdownDescription, creatorProfile, galleryKeys } = CommunityIndexListingReadV1Schema.parse(body);
    if (summary.sourceId !== HAPPIER_COMMUNITY_SOURCE_ID || summary.itemId !== itemId) {
      throw new Error('Community listing identity does not match the request');
    }
    const galleryImageUrls = galleryKeys.filter(key => CommunityIndexGalleryKeyV1Schema.safeParse(key).success)
      .map(key => new URL(communityIndexListingMediaHttpPathV1(itemId, key), url).href);
    return projectCommunitySummary(summary, {
      about: markdownDescription,
      reportItemId: itemId,
      ...(galleryImageUrls.length ? { galleryImageUrls } : {}),
      ...(creatorProfile ? { creatorProfile } : {}),
    });
  }

  async function readCommunityPayload(slug, version, signal) {
    if (!communityCatalogUrl || !slug.startsWith(communityPrefix)) return null;
    const itemId = slug.slice(communityPrefix.length);
    const url = communityIndexVersionUrlV1(communityCatalogUrl, itemId, version);
    const response = await fetchFile(url, { cache: 'no-cache', credentials: 'omit', signal });
    const body = await response.json();
    if (response.status === 403) return CommunityIndexRestrictedV1Schema.parse(body);
    if (response.status === 404) return CommunityIndexNotFoundV1Schema.parse(body);
    if (!response.ok) throw new Error(`Community version ${response.status}`);
    return RegistryItemV1Schema.parse(body);
  }

  return {
    async index(signal) {
      const [staticIndex, liveItems] = await Promise.all([read('index'), readCommunityCatalog(signal)]);
      if (!liveItems.length) return staticIndex;
      const existingItems = Array.isArray(staticIndex.items) ? staticIndex.items : [];
      const existingSlugs = new Set(existingItems.map(item => item.slug));
      const added = liveItems.filter(item => !existingSlugs.has(item.slug));
      if (!added.length) return staticIndex;

      const kinds = { ...(staticIndex.kinds || {}) };
      const communityKinds = {};
      for (const item of added) {
        const current = kinds[item.kind] || { count: 0, pages: 0, sources: [] };
        kinds[item.kind] = { ...current, count: (current.count ?? 0) + 1 };
        communityKinds[item.kind] = { count: (communityKinds[item.kind]?.count ?? 0) + 1 };
      }
      const sources = { ...(staticIndex.sources || {}) };
      if (!sources[HAPPIER_COMMUNITY_SOURCE_ID]) {
        sources[HAPPIER_COMMUNITY_SOURCE_ID] = {
          id: HAPPIER_COMMUNITY_SOURCE_ID,
          title: 'Happier Community',
          format: 'happier-catalog',
          url: communityCatalogUrl,
          kinds: communityKinds,
        };
      }
      return {
        ...staticIndex,
        total: (staticIndex.total ?? existingItems.length) + added.length,
        kinds,
        sources,
        items: [...added, ...existingItems],
      };
    },
    shelf: () => read('shelf'),
    page: (kind, page) => read(`pages/${encodeURIComponent(kind)}/${page}`),
    async search(kind, signal) {
      const [staticSearch, liveItems] = await Promise.all([
        read(`search/${encodeURIComponent(kind)}`).catch(() => ({ items: [] })),
        readCommunityCatalog(signal),
      ]);
      const matchingLive = liveItems.filter(item => item.kind === kind);
      if (!matchingLive.length) return staticSearch;
      const staticItems = Array.isArray(staticSearch.items) ? staticSearch.items : [];
      const seen = new Set(staticItems.map(item => item.slug));
      const added = matchingLive.filter(item => !seen.has(item.slug));
      return { ...staticSearch, items: [...added, ...staticItems] };
    },
    payload: (slug, version, signal) => readCommunityPayload(slug, version, signal),
    async report(itemId, input) {
      const report = communityIndexPublicReportRequestV1(communityCatalogUrl, itemId, input);
      const response = await fetchFile(report.url, {
        method: 'POST', credentials: 'omit', headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify(report.body),
      });
      const body = await response.json();
      if (!response.ok) return { ok: false, status: response.status, cause: body };
      return { ok: true, receipt: CommunityIndexReportReceiptV1Schema.parse(body) };
    },
    async detail(slug, signal) {
      if (!/^item-[a-zA-Z0-9-]+$/.test(slug)) return null;
      if (slug.startsWith(communityPrefix)) return communityCatalogUrl ? readCommunityListing(slug, signal) : null;
      let kind = canonicalSlug.exec(slug)?.[1];
      if (!kind) {
        slug = (await read('legacy'))[slug];
        if (!slug) return null;
        kind = canonicalSlug.exec(slug)?.[1];
      }
      if (!kind || !Object.hasOwn((await read('index')).kinds, kind)) return null;
      const page = (await read(`locations/${kind}`))[slug];
      if (!page) return null;
      const { items } = await read(`details/${kind}/${page}`);
      return items[slug] ?? null;
    },
  };
}
