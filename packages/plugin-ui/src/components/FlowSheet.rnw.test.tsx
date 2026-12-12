import { describe, expect, it } from 'vitest';
import { View } from 'react-native';
import { mountThroughReactNativeWeb } from '../rnwMount.testSupport.js';
import { FlowSheet } from './FlowSheet.js';
import { Select, TextField } from './Form.js';
import { PluginUiProvider } from './PluginUiProvider.js';
import { createHostApiStub, createSurfaceContext } from '../surfaceFixture.testSupport.js';

describe('FlowSheet without a presentation host', () => {
  it('keeps the open body and footer in place and hides them while closed', async () => {
    const context = createSurfaceContext();
    const hostApi = createHostApiStub(context);
    const render = (open: boolean) => <PluginUiProvider context={context} hostApi={hostApi}>
      <FlowSheet open={open} onOpenChange={() => {}} title="Connect?"
        footer={<View testID="footer" />}><View testID="body" /></FlowSheet>
    </PluginUiProvider>;
    const mount = mountThroughReactNativeWeb(render(true));
    try {
      expect(mount.container.textContent).toContain('Connect?');
      expect(mount.container.querySelector('[data-testid="body"]')).not.toBeNull();
      expect(mount.container.querySelector('[data-testid="footer"]')).not.toBeNull();
      await mount.render(render(false));
      expect(mount.container.querySelector('[data-testid="body"]')).toBeNull();
    } finally { mount.unmount(); }
  });

  it('stacks its fields as one column, so a select spans the sheet like the text fields beside it', () => {
    const context = createSurfaceContext();
    const select = (testID: string) => <Select label="History Machine" presentation="field" value="a"
      options={[{ value: 'a', label: 'Studio Mac' }]} onChange={() => undefined} testID={testID} />;
    const mount = mountThroughReactNativeWeb(<PluginUiProvider context={context} hostApi={createHostApiStub(context)}>
      {select('loose')}
      <FlowSheet open onOpenChange={() => {}} title="Add a site">
        <TextField label="Site URL" value="" onChange={() => undefined} />
        {select('sheet')}
      </FlowSheet>
    </PluginUiProvider>);
    const boxMaxWidths = (testID: string) => [...mount.container.querySelectorAll<HTMLElement>(`[data-testid^="${testID}"], [data-testid^="${testID}"] *`)]
      .map((node) => getComputedStyle(node).maxWidth);
    try {
      // Control: outside a sheet the same select holds to the beside-the-label field width.
      expect(boxMaxWidths('loose')).toContain('280px');
      expect(boxMaxWidths('sheet').length).toBeGreaterThan(0);
      expect(boxMaxWidths('sheet')).not.toContain('280px');
      // The column places the fields without naming them: each still draws its own label.
      const labels = [...mount.container.querySelectorAll('*')].filter((node) => node.children.length === 0).map((node) => node.textContent);
      expect(labels.filter((label) => label === 'History Machine')).toHaveLength(2);
      expect(labels.filter((label) => label === 'Site URL')).toHaveLength(1);
    } finally { mount.unmount(); }
  });
});
