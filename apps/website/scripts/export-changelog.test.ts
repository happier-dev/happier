import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';

const release = (tag_name, day, body, extra) => ({
  tag_name, published_at: `2026-12-${day}T08:00:00Z`, body, draft: false, prerelease: false, ...extra,
});
const notes = 'Agents resume after a pause.\n\n### Sessions\n\n- **Resume:** Continue the same session.';
const alpha = { prerelease: true, target_commitish: 'a'.repeat(40) };

test('exports GitHub product notes across pages and keeps the home chip on a published public channel', async () => {
  const output = await mkdtemp(join(tmpdir(), 'website-changelog-'));
  const api = 'https://api.github.com/repos/happier-dev/happier/releases';
  const fetch = vi.fn(async (url, options) => {
    expect(options.method).toBe('GET');
    if (url === `${api}?per_page=100`) {
      return Response.json([
        release('ui-desktop-v0.2.27-preview.1', '08', notes, { prerelease: true }),
        release('ui-desktop-v0.3.0-alpha.2', '07', 'Next Alpha.', { ...alpha, draft: true }),
        release('ui-desktop-v0.3.0-alpha.1', '06', '### Alpha\n\n- Try the new app.', alpha),
        release('cli-v0.3.0-alpha.3', '05', 'CLI alpha build v0.3.0-alpha.3.', alpha),
        release('ui-desktop-stable', '04', notes),
        release('ui-desktop-v0.2.26', '03', notes),
      ], { headers: { link: `<${api}?page=2>; rel="next"` } });
    }
    expect(url).toBe(`${api}?page=2`);
    return Response.json([
      release('cli-v0.2.25', '02', notes),
      release('server-v0.2.25', '01', 'A different update.'),
    ]);
  });
  vi.stubGlobal('fetch', fetch);
  try {
    const { exportChangelog } = await import('./export-changelog.mjs');
    const { selectPromotedRelease } = await import('../src/r11/releasePromotion.mjs');
    await exportChangelog({ output });
    const data = JSON.parse(await readFile(join(output, 'changelog.json'), 'utf8'));
    const latest = JSON.parse(await readFile(join(output, 'changelog-latest.json'), 'utf8'));
    expect(data.releases.filter(r => r.kind !== 'upcoming').map(r => r.version))
      .toEqual(['0.3.0-alpha.1', '0.2.26', '0.2.25', '1']);
    expect(data.releases[0].components.map(c => c.tag)).toEqual(['ui-desktop-v0.3.0-alpha.1', 'cli-v0.3.0-alpha.3']);
    const stable = data.releases.find(r => r.version === '0.2.26');
    expect(stable).toMatchObject({
      date: '2026-12-03', summary: 'Agents resume after a pause.',
      sections: [{ title: 'Sessions', items: [{ md: '**Resume:** Continue the same session.' }] }],
      components: [{ tag: 'ui-desktop-v0.2.26' }, { tag: 'cli-v0.2.25' }],
    });
    expect(data.builds).toContainEqual({ c: 'ui-desktop', v: '0.2.27-preview.1', ch: 'preview', at: '2026-12-08T08:00:00Z' });
    expect(data.releases.some(r => r.kind === 'upcoming')).toBe(false);
    expect(selectPromotedRelease(latest, false)).toMatchObject({ version: '0.2.26', date: '2026-12-03' });
    expect(selectPromotedRelease(latest, true)).toMatchObject({ version: '0.3.0-alpha.1', date: '2026-12-06' });
    expect(selectPromotedRelease({ stable: latest.stable }, true)).toEqual(latest.stable);
  } finally {
    vi.unstubAllGlobals();
    await rm(output, { recursive: true, force: true });
  }
});
