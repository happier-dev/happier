import { getLLMText, getPageFromMarkdown, getPageMarkdown, source } from '@/lib/source';
import { notFound } from 'next/navigation';

export const revalidate = false;
/** `output: 'export'` emits this as a file only if it is marked static. */
export const dynamic = 'force-static';

export async function GET(_req: Request, { params }: RouteContext<'/llms.mdx/docs/[...slug]'>) {
  const { slug } = await params;
  const page = getPageFromMarkdown(slug);
  if (!page) notFound();

  return new Response(await getLLMText(page), {
    headers: {
      'Content-Type': 'text/markdown',
    },
  });
}

// Keep the catch-all required so the route never exports the enclosing docs directory as a file.
export function generateStaticParams() {
  return source.generateParams().map(({ slug }) => ({ slug: getPageMarkdown(slug ?? []).segments }));
}
