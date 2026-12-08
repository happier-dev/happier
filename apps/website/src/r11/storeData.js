const base = '/r11/data/store';
const canonicalSlug = /^item-([a-zA-Z0-9-]+)-[a-f0-9]{20}$/;

export function createStoreData(fetchFile = fetch) {
  const files = new Map();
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

  return {
    index: () => read('index'),
    shelf: () => read('shelf'),
    page: (kind, page) => read(`pages/${encodeURIComponent(kind)}/${page}`),
    search: kind => read(`search/${encodeURIComponent(kind)}`),
    async detail(slug) {
      if (!/^item-[a-zA-Z0-9-]+$/.test(slug)) return null;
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
