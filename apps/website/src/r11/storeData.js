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

export const isCommunityStoreItemSlug = (slug) => slug.startsWith(communityPrefix);

function projectCommunitySummary(summary, extra = {}) {
  const { kind, itemId } = summary;
  return {
    ...summary,
    slug: communityStoreItemSlug(itemId),
    sourceId: HAPPIER_COMMUNITY_SOURCE_ID,
    category: summary.category ?? summary.appMetadata?.category ?? 'Community',
    updatedAt: summary.updatedAt === undefined ? undefined : new Date(summary.updatedAt).toISOString().slice(0, 10),
    ref: { type: 'registryItem', kind, sourceId: HAPPIER_COMMUNITY_SOURCE_ID, itemId },
    ...extra,
  };
}

export function createStoreData(fetchFile = fetch, communityCatalogUrl = import.meta.env?.HAPPIER_COMMUNITY_CATALOG_URL) {
  const files = new Map();
  let pendingCommunityCatalog = null;
  // What Happier Community last answered: an outage keeps it and says so.
  let communityItems = [], communityUnavailable = false;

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
        if (!response.ok) throw new Error(`Community catalog ${response.status}`);
        const parsed = parseHappierCatalogV1(await response.json());
        communityItems = parsed.items.map(({ summary }) => projectCommunitySummary(summary));
        communityUnavailable = false;
        return communityItems;
      })
      .catch(() => {
        if (!signal?.aborted) communityUnavailable = true;
        return communityItems;
      });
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
    url.searchParams.set('workflowPreview', '1');
    const response = await fetchFile(url.href, { cache: 'no-cache', credentials: 'omit', signal });
    const body = await response.json();
    if (response.status === 403) return CommunityIndexRestrictedV1Schema.parse(body);
    if (response.status === 404) return CommunityIndexNotFoundV1Schema.parse(body);
    if (!response.ok) throw new Error(`Community listing ${response.status}`);

    const { summary, markdownDescription, creatorProfile, galleryKeys, workflowPreview } = CommunityIndexListingReadV1Schema.parse(body);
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
      ...(workflowPreview ? { workflowPreview } : {}),
    });
  }

  async function readCommunityPayload(slug, version, signal) {
    if (!communityCatalogUrl || !isCommunityStoreItemSlug(slug)) return null;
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
      const [listed, liveItems] = await Promise.all([read('index'), readCommunityCatalog(signal)]);
      const staticIndex = communityUnavailable ? { ...listed, communityUnavailable } : listed;
      if (!liveItems.length) return staticIndex;
      const kinds = { ...staticIndex.kinds };
      const communityKinds = {};
      for (const { kind } of liveItems) {
        communityKinds[kind] ??= { count: 0 };
        communityKinds[kind].count++;
      }
      for (const [kind, { count: liveCount }] of Object.entries(communityKinds)) {
        const current = kinds[kind] ?? { count: 0, sources: [] };
        const count = current.count + liveCount;
        kinds[kind] = {
          ...current,
          count,
          pages: Math.ceil(count / staticIndex.pageSize),
          sources: [...current.sources, { id: HAPPIER_COMMUNITY_SOURCE_ID, start: current.count, count: liveCount }],
        };
      }
      return {
        ...staticIndex,
        total: staticIndex.total + liveItems.length,
        kinds,
        sources: {
          ...staticIndex.sources,
          [HAPPIER_COMMUNITY_SOURCE_ID]: {
            title: 'Happier Community',
            format: 'happier-catalog',
            url: communityCatalogUrl,
            kinds: communityKinds,
          },
        },
        items: [...liveItems, ...staticIndex.items],
      };
    },
    shelf: () => read('shelf'),
    async page(kind, page, index) {
      const file = `pages/${encodeURIComponent(kind)}/${page}`;
      const run = index?.kinds[kind]?.sources?.find(source => source.id === HAPPIER_COMMUNITY_SOURCE_ID);
      if (!run) return read(file);

      const start = (page - 1) * index.pageSize;
      const end = start + index.pageSize;
      const staticItems = start < run.start ? (await read(file)).items : [];
      const liveItems = end > run.start ? index.items.filter(item => item.kind === kind && item.sourceId === run.id) : [];
      return {
        items: [...staticItems, ...liveItems.slice(Math.max(start - run.start, 0), end - run.start)],
        nextPage: page < index.kinds[kind].pages ? page + 1 : null,
      };
    },
    async search(kind, signal, { refreshCommunity = true } = {}) {
      const [staticSearch, liveItems] = await Promise.all([
        read('index')
          .then(index => index.kinds[kind]?.count > 0 ? read(`search/${encodeURIComponent(kind)}`) : { items: [] })
          .catch(() => ({ items: [], staticUnavailable: true })),
        refreshCommunity ? readCommunityCatalog(signal) : communityItems,
      ]);
      const matchingLive = liveItems.filter(item => item.kind === kind);
      const result = communityUnavailable ? { ...staticSearch, communityUnavailable } : staticSearch;
      if (!matchingLive.length) return result;
      return { ...result, items: [...matchingLive, ...result.items] };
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
      if (isCommunityStoreItemSlug(slug)) return communityCatalogUrl ? readCommunityListing(slug, signal) : null;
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
