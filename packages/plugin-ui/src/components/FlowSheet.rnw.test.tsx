import { describe, expect, it } from 'vitest';
import { View } from 'react-native';
import { mountThroughReactNativeWeb } from '../rnwMount.testSupport.js';
import { FlowSheet } from './FlowSheet.js';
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
});
