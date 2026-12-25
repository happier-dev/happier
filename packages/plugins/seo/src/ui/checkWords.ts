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

/** Lighthouse's audits that carry a time saving, by id; an audit it renamed keeps its words. */
const SPEED_FIXES: Readonly<Record<string, readonly [key: string, title: string]>> = {
  'render-blocking-resources': ['blocking', 'Stop styles and scripts from holding up the page'],
  'render-blocking-insight': ['blocking', 'Stop styles and scripts from holding up the page'],
  'unused-javascript': ['unusedJavascript', 'Remove unused JavaScript'],
  'unused-css-rules': ['unusedCss', 'Remove unused CSS'],
  'unminified-javascript': ['minifyJavascript', 'Minify JavaScript'],
  'unminified-css': ['minifyCss', 'Minify CSS'],
  'modern-image-formats': ['imageFormats', 'Use newer image formats'],
  'uses-optimized-images': ['compressImages', 'Compress images'],
  'uses-responsive-images': ['imageSizes', 'Size images to fit the screen'],
  'image-delivery-insight': ['imageDelivery', 'Make images smaller'],
  'offscreen-images': ['offscreenImages', 'Load images below the screen later'],
  'prioritize-lcp-image': ['largestImage', 'Load the largest image first'],
  'efficient-animated-content': ['animatedImages', 'Use video instead of animated images'],
  'uses-text-compression': ['compressText', 'Compress text files'],
  'server-response-time': ['serverResponse', 'Make the server answer faster'],
  'document-latency-insight': ['serverResponse', 'Make the server answer faster'],
  'redirects': ['redirects', 'Avoid redirects'],
  'duplicated-javascript': ['duplicateJavascript', 'Remove duplicate JavaScript'],
  'duplicated-javascript-insight': ['duplicateJavascript', 'Remove duplicate JavaScript'],
  'legacy-javascript': ['legacyJavascript', 'Remove JavaScript only old browsers need'],
  'legacy-javascript-insight': ['legacyJavascript', 'Remove JavaScript only old browsers need'],
  'font-display': ['fonts', 'Show text while fonts load'],
  'font-display-insight': ['fonts', 'Show text while fonts load'],
};

/** What to do about a lab run's finding. One added to Lighthouse later shows its id as plain words. */
export function seoSpeedFixWords(id: string, text: PluginTranslate): string {
  const fix = SPEED_FIXES[id];
  if (fix) return text(`plugins.seo.speedFix.${fix[0]}`, fix[1]);
  const words = id.replace(/-insight$/u, '').replaceAll('-', ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}
