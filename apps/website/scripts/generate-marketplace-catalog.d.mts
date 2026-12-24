/** Writes the published Store catalog from its authored source and returns the written file's path. */
export function generateMarketplaceCatalog(input?: Readonly<{
  publicDir?: string;
  websiteRoot?: string;
  sourceUrl?: string;
}>): Promise<string>;
