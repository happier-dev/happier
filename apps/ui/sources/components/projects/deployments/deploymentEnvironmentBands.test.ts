import { describe, expect, it } from 'vitest';

const { deploymentEnvironmentBands } =
  await import('./DeploymentEnvironmentRows');

type BandRow = Parameters<typeof deploymentEnvironmentBands>[0][number];

const row = (
  projectSourceId: string,
  projectName: string | null,
  title: string,
  tone?: 'danger' | 'warning' | null,
): BandRow & { id: string } => ({
  id: `${projectSourceId}:${title}`,
  projectSourceId,
  projectName,
  title,
  state: tone === undefined ? null : { tone, text: 'state' },
});

describe('deploymentEnvironmentBands (Services → Apps, lab envList)', () => {
  it('bands every Project by name once the list holds more than one, and keeps unnamed last (R2-D9)', () => {
    const rows = [
      row('source-shop', 'storefront', 'Staging', 'danger'),
      row('source-gone', null, 'Demo'),
      row('source-maria', 'maria-db', 'maria-db'),
      row('source-shop', 'storefront', 'Production'),
    ];
    const bands = deploymentEnvironmentBands(rows);
    // One band rule for Apps, Databases and Domains (UI refinements 2026-11-18): a one-Environment Project is a band too.
    // Projects stand in name order, the stable order of the shared Project groups (338c87a9668), not first-seen order.
    expect(bands.axis.map((band) => [band.key, band.title])).toEqual([
      ['source-maria', 'maria-db'],
      ['source-shop', 'storefront'],
      ['other', expect.any(String)],
    ]);
    expect(rows.map((candidate) => bands.groupOf(candidate))).toEqual(['source-shop', 'other', 'source-maria', 'source-shop']);
    // Every band stands on the one sheet.
    expect(new Set(bands.axis.map((band) => band.section.key)).size).toBe(1);
  });

  it('keeps a one-Environment band quiet: its row already says the state', () => {
    const bands = deploymentEnvironmentBands([
      row('source-shop', 'storefront', 'Staging', 'danger'),
      row('source-api', 'payments-api', 'Production'),
    ]);
    expect(bands.axis.find((band) => band.key === 'source-shop')).not.toHaveProperty('description');
  });

  it('leaves a list of one Project unbanded, with nothing said on the one group', () => {
    const bands = deploymentEnvironmentBands([
      row('source-shop', 'storefront', 'Staging', 'danger'),
      row('source-shop', 'storefront', 'Production'),
    ]);
    expect(bands.axis).toEqual([expect.objectContaining({ title: '' })]);
    expect(bands.axis[0]).not.toHaveProperty('description');
  });

  it('says how many Environments need the person on their band, counting failed and unconfirmed deploys, never ones at work', () => {
    const bands = deploymentEnvironmentBands([
      row('source-shop', 'storefront', 'Staging', 'danger'),
      row('source-shop', 'storefront', 'Production', 'warning'),
      row('source-shop', 'storefront', 'Preview', null),
      row('source-api', 'payments-api', 'Production', null),
      row('source-api', 'payments-api', 'Staging', null),
    ]);
    const shop = bands.axis.find((band) => band.key === 'source-shop')!;
    const api = bands.axis.find((band) => band.key === 'source-api')!;
    expect(shop).toMatchObject({ tone: 'danger' });
    expect(shop).toHaveProperty('description');
    expect(api).not.toHaveProperty('description');
    expect(api).not.toHaveProperty('tone');
  });
});

describe('deploymentEnvironmentRowLine (Services → Apps line 2, lab envRow)', () => {
  it('says what was deployed and who asked, never how it runs, where columns stand beside it', async () => {
    const { deploymentEnvironmentRowLine } = await import('./DeploymentEnvironmentRows');
    const row = { deploymentTitle: 'fix(invoices): round VAT per line', runtimeKind: 'Compose', runsOn: 'hetzner-fsn1',
      lastDeploy: '2h', steps: null, stepCaption: null, liveAddress: null };
    expect(deploymentEnvironmentRowLine(row, 'Ana', { cause: true, runsOn: false, lastDeploy: false })).toBe('fix(invoices): round VAT per line · Ana');
    expect(deploymentEnvironmentRowLine({ ...row, deploymentTitle: null }, null, { cause: true, runsOn: false, lastDeploy: false })).toBeNull();
  });

  it('folds the columns into a phone line, most important first: the step at work, what was deployed, who, where, when', async () => {
    const { deploymentEnvironmentRowLine } = await import('./DeploymentEnvironmentRows');
    const row = { deploymentTitle: 'docs: faster search', runtimeKind: 'Compose', runsOn: 'vps-ams', lastDeploy: '5h',
      steps: null, stepCaption: null, liveAddress: null };
    expect(deploymentEnvironmentRowLine(row, 'Jon', { cause: true, runsOn: true, lastDeploy: true })).toBe('docs: faster search · Jon · vps-ams · 5h');
    expect(deploymentEnvironmentRowLine({ ...row, steps: [] as never, stepCaption: 'Build · 31s' }, null,
      { cause: true, runsOn: false, lastDeploy: true })).toBe('Build · 31s · docs: faster search');
  });
});

describe('deploymentEnvironmentRowLeadState (DESIGN "Phones recompose")', () => {
  it('leads a phone row\'s line 2 with the state that speaks; columns keep it in State; healthy says nothing', async () => {
    const { deploymentEnvironmentRowLeadState } = await import('./DeploymentEnvironmentRows');
    const failing = { state: { tone: 'warning' as const, text: 'Running, not verified' } };
    expect(deploymentEnvironmentRowLeadState(failing, { columns: false })).toEqual(failing.state);
    expect(deploymentEnvironmentRowLeadState(failing, { columns: true })).toBeNull();
    expect(deploymentEnvironmentRowLeadState({ state: null }, { columns: false })).toBeNull();
  });
});

describe('deploymentEnvironmentBands sentences (lab band lines)', () => {
  it('leaves one Environment that needs the person to its own row; several read as a count (R16-D10)', async () => {
    const { deploymentEnvironmentBands } = await import('./DeploymentEnvironmentRows');
    const other = { projectSourceId: 'docs', projectName: 'docs', title: 'Production', state: null };
    const one = deploymentEnvironmentBands([
      { projectSourceId: 'shop', projectName: 'billing-api', title: 'Production', state: null },
      { projectSourceId: 'shop', projectName: 'billing-api', title: 'Staging', state: { tone: 'danger' as const, text: 'Failed' } },
      other,
    ]);
    // The Failed row right beneath already says "Staging · Failed": the band repeating it says it twice.
    expect(one.axis.find((group) => group.key === 'shop')).not.toHaveProperty('description');
    const several = deploymentEnvironmentBands([
      { projectSourceId: 'shop', projectName: 'billing-api', title: 'Production', state: { tone: 'warning' as const, text: 'Running, not verified' } },
      { projectSourceId: 'shop', projectName: 'billing-api', title: 'Staging', state: { tone: 'danger' as const, text: 'Failed' } },
      other,
    ]);
    const severalBand = several.axis.find((group) => group.key === 'shop') as { description?: string };
    expect(severalBand.description).toBeDefined();
    expect(severalBand.description).not.toContain('Staging');
  });
});

describe('deploymentEnvironmentRowLine folds the address (UI refinements 11-16)', () => {
  it('leads line 2 with where it answers', async () => {
    const { deploymentEnvironmentRowLine } = await import('./DeploymentEnvironmentRows');
    const row = { deploymentTitle: 'fix: cart', runsOn: 'vps-ams', lastDeploy: '2h', steps: null, stepCaption: null,
      liveAddress: 'https://shop.example.com' };
    expect(deploymentEnvironmentRowLine(row, 'Ana', { cause: true, runsOn: false, lastDeploy: false }))
      .toBe('shop.example.com · fix: cart · Ana');
    expect(deploymentEnvironmentRowLine({ ...row, liveAddress: null }, null, { cause: true, runsOn: false, lastDeploy: false }))
      .toBe('fix: cart');
  });
});
