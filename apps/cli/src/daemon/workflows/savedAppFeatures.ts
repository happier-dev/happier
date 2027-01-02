import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

import { APP_FEATURE_PAGE_FOLDER, readAppFeaturePagesV1, type AppFeaturePageV1 } from '@happier-dev/protocol/qa/appFeaturePageV1';

/** One saved feature as a tester needs it. A page that can't be read still names its feature. */
export type SavedAppFeature = Pick<AppFeaturePageV1, 'name'> & Partial<Pick<AppFeaturePageV1, 'title' | 'way' | 'worksWhen'>>;

/** The saved map of the app in a project on this computer. Null when it can't be read here. */
export async function readSavedAppFeatures(directory: string, signal?: AbortSignal): Promise<readonly SavedAppFeature[] | null> {
  const result = await readAppFeaturePagesV1<Readonly<{ name: string; kind: string }>, never>({
    signal,
    list: async () => {
      try {
        const entries = await readdir(join(directory, APP_FEATURE_PAGE_FOLDER), { withFileTypes: true });
        return { success: true, entries: entries.map(entry => ({ name: entry.name, kind: entry.isFile() ? 'file' : 'other' })) };
      } catch (error) {
        const missing = (error as NodeJS.ErrnoException).code === 'ENOENT'
          && await stat(directory).then(found => found.isDirectory(), () => false);
        return missing ? { success: true, entries: [] } : { success: false };
      }
    },
    read: async path => await readFile(join(directory, path)).then(bytes => ({ bytes }), () => ({})),
  });
  if (!result.success) return null;
  return [
    ...result.pages.map(({ page }) => ({ name: page.name, title: page.title, way: page.way,
      ...(page.worksWhen ? { worksWhen: page.worksWhen } : {}) })),
    ...result.unreadableFiles.map(file => ({ name: file.slice(0, -'.md'.length) })),
  ];
}
