import { defineDocs } from 'fumadocs-mdx/macro';
import { type InferPageType, loader } from 'fumadocs-core/source';
import { lucideIconsPlugin } from 'fumadocs-core/source/lucide-icons';

const docs = defineDocs({
  dir: 'content/docs',
  docs: {
    async: false,
    postprocess: { includeProcessedMarkdown: true },
  },
});

// See https://fumadocs.dev/docs/headless/source-api for more info
export const source = loader({
  baseUrl: '',
  source: docs.toFumadocsSource(),
  plugins: [lucideIconsPlugin()],
});

export function getPageImage(page: InferPageType<typeof source>) {
  const segments = [...page.slugs, 'image.png'];

  return {
    segments,
    url: `/og/docs/${segments.join('/')}`,
  };
}

const markdownExtension = '.mdx';
const homepageMarkdown = `index${markdownExtension}`;

export function getPageMarkdown(slugs: readonly string[]) {
  // A page and its children need distinct file and directory names in a static export.
  const segments = slugs.length === 0
    ? [homepageMarkdown]
    : [...slugs.slice(0, -1), `${slugs.at(-1)}${markdownExtension}`];

  return { segments, url: `/${segments.join('/')}` };
}

export function getPageFromMarkdown(segments: readonly string[]) {
  if (segments.length === 1 && segments[0] === homepageMarkdown) return source.getPage([]);

  const last = segments.at(-1);
  return source.getPage(last?.endsWith(markdownExtension)
    ? [...segments.slice(0, -1), last.slice(0, -markdownExtension.length)]
    : [...segments]);
}

export async function getLLMText(page: InferPageType<typeof source>) {
  const processed = await page.data.getText('processed');

  return `# ${page.data.title}

${processed}`;
}
