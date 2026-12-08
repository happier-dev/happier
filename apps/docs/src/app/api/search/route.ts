import { createDocsSearch } from '@/lib/search';
import { source } from '@/lib/source';

// RootProvider fetches this file once and searches the index in the browser.
export const { staticGET: GET } = createDocsSearch(source);
export const dynamic = 'force-static';
