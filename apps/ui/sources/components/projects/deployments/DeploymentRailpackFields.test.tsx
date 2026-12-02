import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } =
    await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});

afterEach(() => {
  standardCleanup();
});

const { DeploymentRailpackFields, EMPTY_RAILPACK_FIELDS } =
  await import('./DeploymentRailpackFields');
const { t } = await import('@/text');

function Fields(
  props: Readonly<{
    recognized: React.ComponentProps<
      typeof DeploymentRailpackFields
    >['recognized'];
  }>,
) {
  const [value, setValue] = React.useState(EMPTY_RAILPACK_FIELDS);
  return (
    <DeploymentRailpackFields
      value={value}
      onChange={setValue}
      testID="railpack"
      repository="acme/invoices"
      recognized={props.recognized}
    />
  );
}

// DESIGN-ACCEPT-OWNED-1202 §2 Q8: the review says what the repository's own files show and asks only for what the
// person wants to change; it never stands four empty fields captioned "Unknown".
describe('Railpack build settings in a draft (lab siaR3 q8)', () => {
  it('leads with what was found, shows each found value, and opens a field only when the person changes it', async () => {
    const screen = await renderScreen(
      <Fields
        recognized={{
          status: 'ready',
          facts: {
            partial: false,
            applications: [
              {
                file: 'apps/web/package.json',
                framework: 'next',
                runtime: { name: 'node', version: '22' },
                port: 3000,
                build: null,
                start: null,
              },
            ],
          },
        }}
      />,
    );
    try {
      const text = screen.getTextContent();
      expect(text).toContain(
        t('projects.deployments.preparation.railpack.whatWeFound', {
          repo: 'acme/invoices',
        }),
      );
      expect(text).toContain('apps/web/package.json');
      expect(text).toContain('3000');
      // The start command was not found: Railpack decides it, said once, with no empty field waiting.
      expect(text).toContain(
        t('projects.deployments.preparation.railpack.decidesAtBuild'),
      );
      expect(text).not.toContain(t('common.unknown'));
      expect(screen.findByTestId('railpack.start')).toBeNull();
      expect(screen.findByTestId('railpack.port')).toBeNull();

      await act(async () =>
        screen.findByTestId('railpack.start.change')!.props.onPress(),
      );
      expect(screen.findByTestId('railpack.start')).not.toBeNull();
      await act(async () =>
        screen.changeTextByTestId('railpack.start', 'npm run serve'),
      );
      expect(screen.findByTestId('railpack.start')!.props.value).toBe(
        'npm run serve',
      );
    } finally {
      await screen.unmount();
    }
  });

  it('names the Dockerfile and Compose file a repository already has when no app is recognized', async () => {
    const screen = await renderScreen(
      <Fields
        recognized={{
          status: 'ready',
          facts: {
            partial: false,
            applications: [],
            rootFiles: { dockerfile: 'present', compose: 'present' },
          },
        }}
      />,
    );
    try {
      const text = screen.getTextContent();
      expect(text).toContain('Dockerfile');
      expect(text).toContain(t('projects.deployments.compose'));
      expect(text).not.toContain(t('common.unknown'));
      for (const key of ['root', 'framework', 'start', 'port'])
        expect(screen.findByTestId(`railpack.${key}`)).toBeNull();
    } finally {
      await screen.unmount();
    }
  });
});
