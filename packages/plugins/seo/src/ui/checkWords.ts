import type { PluginTranslate } from '@happier-dev/plugin-ui';
import { seoCheck, seoPageChangeTitle } from '../checkRegistry.js';

/** A check’s title and reason as the reader sees them; the registry’s English, with its repair, goes to the Agent. */
export function seoCheckWords(code: string, text: PluginTranslate): Readonly<{ title: string; why: string }> | undefined {
  const check = seoCheck(code);
  return check && {
    title: text(`plugins.seo.check.${code}.title`, check.title),
    why: text(`plugins.seo.check.${code}.why`, check.why),
  };
}

export function seoPageChangeWords(code: string, text: PluginTranslate): string | undefined {
  const title = seoPageChangeTitle(code);
  return title === undefined ? undefined : text(`plugins.seo.pageChange.${code}`, title);
}
