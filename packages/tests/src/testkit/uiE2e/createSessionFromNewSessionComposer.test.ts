import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@playwright/test', () => ({
  expect: (locator: { count: () => Promise<number>; isEnabled?: () => Promise<boolean> }) => ({
    async toBeEnabled() {
      if (locator.isEnabled && !await locator.isEnabled()) throw new Error('expected enabled locator');
    },
    async toHaveCount(expectedCount: number) {
      const actualCount = await locator.count();
      if (actualCount !== expectedCount) {
        throw new Error(`expected locator count ${expectedCount}, received ${actualCount}`);
      }
    },
  }),
}));

import {
  createSessionFromNewSessionComposer,
  openNewSessionMachineSelection,
  openNewSessionPathSelection,
  reloadCreatedSessionFromNewSessionComposer,
} from './createSessionFromNewSessionComposer';

type CountableLocator = Readonly<{
  count: () => Promise<number>;
  click: () => Promise<void>;
}>;

function createCountableLocator(params: Readonly<{
  counts?: number[];
}>): CountableLocator & { clickSpy: ReturnType<typeof vi.fn> } {
  const counts = [...(params.counts ?? [1])];
  const clickSpy = vi.fn(async () => {});
  return {
    count: async () => {
      const next = counts.length > 0 ? counts.shift() : counts.at(-1) ?? 0;
      return next ?? 0;
    },
    click: clickSpy,
    clickSpy,
  };
}

const dockedOpenSelector = '[data-testid="new-session-docked-open"]:visible';

// Model the visible composer element (textarea or contenteditable editor) at the
// browser boundary while retaining each fixture's existing visibility and fill behavior.
function withVisibleComposerBoundary(page: {
  getByTestId: (testId: string) => unknown;
  locator: (selector: string) => unknown;
}, openStartedSession?: { count: () => Promise<number>; first: () => { click: () => Promise<void> } }) {
  return {
    ...page,
    locator: (selector: string) => selector === '[data-testid="new-session-composer-input"]:visible'
      ? { first: () => page.getByTestId('new-session-composer-input') }
      : selector === dockedOpenSelector ? openStartedSession ?? { count: async () => 0 } : page.locator(selector),
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('openNewSessionMachineSelection', () => {
  it('prefers the in-place machine popover and avoids route fallback when the options appear quickly', async () => {
    let nowMs = 0;
    const machineChip = createCountableLocator({});
    const machineOptions = createCountableLocator({ counts: [0, 0, 1] });
    const gotoSpy = vi.fn(async () => {
      throw new Error('unexpected navigation');
    });
    const waitForTimeoutSpy = vi.fn(async (delayMs: number) => {
      nowMs += delayMs;
    });
    const page = {
      getByTestId: vi.fn((testId: string) => {
        if (testId === 'agent-input-machine-chip') return machineChip;
        throw new Error(`unexpected test id: ${testId}`);
      }),
      locator: vi.fn((selector: string) => {
        if (selector === '[data-testid^="new-session-machine:"]') {
          return { first: () => machineOptions };
        }
        throw new Error(`unexpected selector: ${selector}`);
      }),
      goto: gotoSpy,
      waitForTimeout: waitForTimeoutSpy,
    };

    vi.spyOn(Date, 'now').mockImplementation(() => nowMs);

    await openNewSessionMachineSelection({
      page: withVisibleComposerBoundary(page) as never,
      uiBaseUrl: 'http://127.0.0.1:3000',
      popoverWaitMs: 1_000,
      routeFallbackWaitMs: 1_000,
    });

    expect(machineChip.clickSpy).toHaveBeenCalledTimes(1);
    expect(gotoSpy).toHaveBeenCalledTimes(0);
    expect(machineOptions.clickSpy).toHaveBeenCalledTimes(0);
    expect(waitForTimeoutSpy).toHaveBeenCalledWith(250);
  });

  it('uses the route fallback when the machine chip is not actionable even if the composer is visible', async () => {
    let nowMs = 0;
    let currentUrl = 'http://127.0.0.1:3000/new';
    const machineChip = {
      count: async (): Promise<number> => 1,
      click: vi.fn(async () => {
        throw new Error('covered by modal transition');
      }),
    };
    const composerInput = createCountableLocator({ counts: [1] });
    const machineOptions = createCountableLocator({ counts: [1] });
    const gotoSpy = vi.fn(async (url: string) => {
      currentUrl = url;
    });
    const waitForTimeoutSpy = vi.fn(async (delayMs: number) => {
      nowMs += delayMs;
    });
    const page = {
      getByTestId: vi.fn((testId: string) => {
        if (testId === 'agent-input-machine-chip') return machineChip;
        if (testId === 'new-session-composer-input') return composerInput;
        throw new Error(`unexpected test id: ${testId}`);
      }),
      locator: vi.fn((selector: string) => {
        if (
          selector === '[data-testid^="new-session-machine:"], [data-testid^="new-session-machine-option:"]'
          || selector === '[data-testid^="new-session-machine:"]'
        ) {
          return { first: () => machineOptions };
        }
        throw new Error(`unexpected selector: ${selector}`);
      }),
      goto: gotoSpy,
      waitForTimeout: waitForTimeoutSpy,
      url: vi.fn(() => currentUrl),
    };

    vi.spyOn(Date, 'now').mockImplementation(() => nowMs);

    await expect(openNewSessionMachineSelection({
      page: withVisibleComposerBoundary(page) as never,
      uiBaseUrl: 'http://127.0.0.1:3000',
      popoverWaitMs: 1_000,
      routeFallbackWaitMs: 1_000,
    })).resolves.toBe('picker_open');

    expect(machineChip.click).toHaveBeenCalledTimes(1);
    expect(gotoSpy).toHaveBeenCalledWith(
      'http://127.0.0.1:3000/new/pick/machine',
      expect.objectContaining({ waitUntil: 'domcontentloaded' }),
    );
    expect(composerInput.clickSpy).toHaveBeenCalledTimes(0);
  });
  it('preserves automation authoring intent through the route picker fallback', async () => {
    let currentUrl = 'http://127.0.0.1:3000/new?automation=1&happier_hmr=0';
    const machineChip = {
      count: async (): Promise<number> => 1,
      click: vi.fn(async () => { throw new Error('not actionable'); }),
    };
    const machineOptions = createCountableLocator({ counts: [1] });
    const gotoSpy = vi.fn(async (url: string) => { currentUrl = url; });
    const page = {
      getByTestId: vi.fn(() => machineChip),
      locator: vi.fn(() => ({ first: () => machineOptions })),
      goto: gotoSpy,
      waitForTimeout: vi.fn(async () => {}),
      url: vi.fn(() => currentUrl),
    };

    await expect(openNewSessionMachineSelection({
      page: withVisibleComposerBoundary(page) as never,
      uiBaseUrl: 'http://127.0.0.1:3000',
      popoverWaitMs: 1,
      routeFallbackWaitMs: 1_000,
    })).resolves.toBe('picker_open');

    expect(new URL(gotoSpy.mock.calls[0]![0]).searchParams.get('automation')).toBe('1');
  });

});

describe('openNewSessionPathSelection', () => {
  it('prefers the in-place path popover and avoids route fallback when the input appears quickly', async () => {
    let nowMs = 0;
    const pathChip = createCountableLocator({});
    const pathInput = createCountableLocator({ counts: [0, 1] });
    const gotoSpy = vi.fn(async () => {
      throw new Error('unexpected navigation');
    });
    const waitForTimeoutSpy = vi.fn(async (delayMs: number) => {
      nowMs += delayMs;
    });
    const page = {
      getByTestId: vi.fn((testId: string) => {
        if (testId === 'agent-input-path-chip') return pathChip;
        if (testId === 'path-selector-input') return pathInput;
        throw new Error(`unexpected test id: ${testId}`);
      }),
      locator: vi.fn((selector: string) => {
        if (selector === '[data-testid="path-selection-list:header:input"]') return pathInput;
        throw new Error(`unexpected locator lookup: ${selector}`);
      }),
      goto: gotoSpy,
      waitForTimeout: waitForTimeoutSpy,
    };

    vi.spyOn(Date, 'now').mockImplementation(() => nowMs);

    await openNewSessionPathSelection({
      page: withVisibleComposerBoundary(page) as never,
      uiBaseUrl: 'http://127.0.0.1:3000',
      popoverWaitMs: 1_000,
      routeFallbackWaitMs: 1_000,
    });

    expect(pathChip.clickSpy).toHaveBeenCalledTimes(1);
    expect(gotoSpy).toHaveBeenCalledTimes(0);
    expect(pathInput.clickSpy).toHaveBeenCalledTimes(0);
    expect(waitForTimeoutSpy).toHaveBeenCalledWith(250);
  });
});

describe('createSessionFromNewSessionComposer', () => {
  it('preserves the scoped session href and opts into first-turn readiness before an exact-href reload', async () => {
    let nowMs = 0;
    let currentUrl = 'http://127.0.0.1:3000/new';
    let machineChipVisible = false;
    let sessionComposerVisible = false;
    let committedPromptVisible = false;
    let reloadedCreatedSession = false;

    const machineChipClickSpy = vi.fn(async () => {});
    const sendClickSpy = vi.fn(async () => {
      currentUrl = 'http://127.0.0.1:3000/session/session-456?serverId=server-a';
      sessionComposerVisible = true;
    });
    const inputFillSpy = vi.fn(async () => {});

    const page = {
      getByTestId: vi.fn((testId: string) => {
        if (testId === 'new-session-composer-input') {
          return {
            count: async (): Promise<number> => (sessionComposerVisible ? 1 : 0),
            fill: inputFillSpy,
          };
        }
        if (testId === 'session-composer-input') {
          return {
            count: async (): Promise<number> => (sessionComposerVisible ? 1 : 0),
          };
        }
        if (testId === 'transcript-chat-list') {
          return {
            count: async (): Promise<number> => (reloadedCreatedSession ? 1 : 0),
          };
        }
        if (testId === 'agent-input-machine-chip') {
          return {
            count: async (): Promise<number> => (machineChipVisible ? 1 : 0),
            click: machineChipClickSpy,
            textContent: async () => (machineChipVisible ? 'leeroy-mbp' : ''),
          };
        }
        if (testId === 'new-session-composer-send') {
          return {
            count: async (): Promise<number> => (sessionComposerVisible ? 1 : 0),
            click: sendClickSpy,
          };
        }
        if (testId === 'new-session-machine:machine-1') {
          return {
            count: async (): Promise<number> => 0,
            click: vi.fn(async () => {}),
          };
        }
        if (testId === 'new-session-machine-option:machine-1') {
          return {
            count: async (): Promise<number> => 0,
            click: vi.fn(async () => {}),
          };
        }
        throw new Error(`unexpected test id: ${testId}`);
      }),
      locator: vi.fn((selector: string) => {
        if (selector === '[data-testid^="new-session-machine:"]') {
          return {
            first: () => ({
              count: async (): Promise<number> => 0,
            }),
          };
        }
        if (selector === 'textarea[data-testid="session-composer-input"]:visible') {
          return {
            count: async (): Promise<number> => (sessionComposerVisible ? 1 : 0),
          };
        }
        if (selector === '[data-testid^="transcript-message-"]:not([data-testid*=":"])') {
          return {
            filter: () => ({
              count: async (): Promise<number> => (committedPromptVisible ? 1 : 0),
            }),
          };
        }
        throw new Error(`unexpected selector: ${selector}`);
      }),
      goto: vi.fn(async (url: string) => {
        currentUrl = url;
        if (url.endsWith('/new/pick/machine')) {
          machineChipVisible = true;
          sessionComposerVisible = true;
          currentUrl = 'http://127.0.0.1:3000/new';
        }
        if (url.includes('/session/session-456')) {
          reloadedCreatedSession = true;
        }
      }),
      waitForTimeout: vi.fn(async (delayMs: number) => {
        nowMs += delayMs;
        if (sessionComposerVisible) committedPromptVisible = true;
      }),
      waitForURL: vi.fn(async (matcher: (url: URL) => boolean) => {
        const url = new URL(currentUrl);
        if (!matcher(url)) {
          throw new Error(`url predicate did not match: ${currentUrl}`);
        }
      }),
      url: vi.fn(() => currentUrl),
    };

    vi.spyOn(Date, 'now').mockImplementation(() => nowMs);

    const createdSession = await createSessionFromNewSessionComposer({
      page: withVisibleComposerBoundary(page) as never,
      uiBaseUrl: 'http://127.0.0.1:3000',
      machineId: 'machine-1',
      prompt: 'hello after guidance',
      readiness: 'first-turn-reload-safe',
    });

    expect(createdSession).toEqual({
      sessionId: 'session-456',
      sessionHref: 'http://127.0.0.1:3000/session/session-456?serverId=server-a',
    });
    expect(committedPromptVisible).toBe(true);

    await reloadCreatedSessionFromNewSessionComposer({
      page: withVisibleComposerBoundary(page) as never,
      session: createdSession,
    });

    expect(machineChipClickSpy).not.toHaveBeenCalled();
    expect(sendClickSpy).toHaveBeenCalledTimes(1);
    expect(inputFillSpy).toHaveBeenCalledWith('hello after guidance');
    expect(page.goto).toHaveBeenLastCalledWith(
      'http://127.0.0.1:3000/session/session-456?serverId=server-a',
      expect.objectContaining({ waitUntil: 'domcontentloaded' }),
    );
  });

  it('selects the requested Agent before Send and returns route-ready when the fallback picker auto-selects the machine', async () => {
    let nowMs = 0;
    let currentUrl = 'http://127.0.0.1:3000/new';
    let machineChipText = 'Select machine';
    let sessionComposerVisible = false;
    let selectedAgent = 'Codex';

    const machineChipClickSpy = vi.fn(async () => {});
    const sendClickSpy = vi.fn(async () => {
      expect(selectedAgent).toBe('Claude');
      currentUrl = 'http://127.0.0.1:3000/session/session-123';
      sessionComposerVisible = true;
    });
    const inputFillSpy = vi.fn(async () => {});
    const inputPressSpy = vi.fn(async () => {});

    const agentLocator = (testId: string) => {
      const locator: {
        count: () => Promise<number>;
        textContent: () => Promise<string>;
        isEnabled: () => Promise<boolean>;
        click: () => Promise<void>;
        first: () => unknown;
      } = {
        count: async () => testId === 'agent-input-agent-chip' || testId === 'dropdown-option-claude' ? 1 : 0,
        textContent: async () => selectedAgent,
        isEnabled: async () => true,
        click: async () => { if (testId === 'dropdown-option-claude') selectedAgent = 'Claude'; },
        first: () => locator,
      };
      return locator;
    };

    const page = {
      getByTestId: vi.fn((testId: string) => {
        if (['agent-input-agent-chip', 'new-session-agent-dropdown-trigger', 'agent-input-chip-picker.apply', 'agent-input-chip-picker.close'].includes(testId)) {
          return agentLocator(testId);
        }
        if (testId === 'new-session-composer-input') {
          return {
            count: async (): Promise<number> => 1,
            fill: inputFillSpy,
            press: inputPressSpy,
          };
        }
        if (testId === 'session-composer-input') {
          return {
            count: async (): Promise<number> => (sessionComposerVisible ? 1 : 0),
          };
        }
        if (testId === 'agent-input-machine-chip') {
          return {
            count: async (): Promise<number> => 1,
            click: machineChipClickSpy,
            textContent: async () => machineChipText,
          };
        }
        if (testId === 'new-session-composer-send') {
          return {
            count: async (): Promise<number> => 1,
            click: sendClickSpy,
          };
        }
        if (testId === 'new-session-machine:machine-1') {
          return {
            count: async (): Promise<number> => 0,
            click: vi.fn(async () => {}),
          };
        }
        if (testId === 'new-session-machine-option:machine-1') {
          return {
            count: async (): Promise<number> => 0,
            click: vi.fn(async () => {}),
          };
        }
        throw new Error(`unexpected test id: ${testId}`);
      }),
      locator: vi.fn((selector: string) => {
        if (selector === '[role="dialog"][data-state="open"]') return { last: () => ({ getByTestId: () => agentLocator('absent') }) };
        if (selector === '[data-testid="dropdown-option-claude"]:visible') return agentLocator('dropdown-option-claude');
        if (selector === '[data-testid^="new-session-machine:"]') {
          return {
            first: () => ({
              count: async (): Promise<number> => 0,
            }),
          };
        }
        if (selector === 'textarea[data-testid="session-composer-input"]:visible') {
          return {
            count: async (): Promise<number> => (sessionComposerVisible ? 1 : 0),
          };
        }
        throw new Error(`unexpected selector: ${selector}`);
      }),
      goto: vi.fn(async (url: string) => {
        currentUrl = url;
        if (url.endsWith('/new/pick/machine')) {
          machineChipText = 'leeroy-mbp';
          currentUrl = 'http://127.0.0.1:3000/new';
        }
      }),
      waitForTimeout: vi.fn(async (delayMs: number) => {
        nowMs += delayMs;
      }),
      waitForURL: vi.fn(async (matcher: (url: URL) => boolean) => {
        const url = new URL(currentUrl);
        if (!matcher(url)) {
          throw new Error(`url predicate did not match: ${currentUrl}`);
        }
      }),
      url: vi.fn(() => currentUrl),
    };

    vi.spyOn(Date, 'now').mockImplementation(() => nowMs);

    await expect(createSessionFromNewSessionComposer({
      page: withVisibleComposerBoundary(page) as never,
      uiBaseUrl: 'http://127.0.0.1:3000',
      machineId: 'machine-1',
      prompt: 'hello world',
      agentId: 'claude',
    })).resolves.toEqual({
      sessionId: 'session-123',
      sessionHref: 'http://127.0.0.1:3000/session/session-123',
    });

    expect(machineChipClickSpy).toHaveBeenCalledTimes(1);
    expect(sendClickSpy).toHaveBeenCalledTimes(1);
    expect(inputFillSpy).toHaveBeenCalledWith('hello world');
    expect(inputPressSpy).not.toHaveBeenCalled();
  });

  it.each(['/new', '/'])('sends from the mounted composer at %s after choosing a Machine with duplicate rows and reaches the started Session', async (composerPath) => {
    let nowMs = 0;
    let currentUrl = 'http://127.0.0.1:3000/new';
    let sessionComposerVisible = false;

    const machineChipClickSpy = vi.fn(async () => {});
    const exactMachineClickSpy = vi.fn(async () => {
      currentUrl = `http://127.0.0.1:3000${composerPath}`;
    });
    const enterSession = async () => {
      currentUrl = 'http://127.0.0.1:3000/session/session-456';
      sessionComposerVisible = true;
    };
    // The composer docked on Home stays there after Send; its Open leads to the Session.
    let started = false;
    const sendClickSpy = vi.fn(composerPath === '/' ? async () => { started = true; } : enterSession);
    const openStartedSession = {
      count: async (): Promise<number> => (started ? 1 : 0),
      first: () => ({ click: enterSession }),
    };
    const inputFillSpy = vi.fn(async () => {});

    const exactMachineLocator = {
      count: async (): Promise<number> => 2,
      click: vi.fn(async () => {
        throw new Error('strict mode violation');
      }),
      first: () => ({
        click: exactMachineClickSpy,
      }),
    };

    const page = {
      getByTestId: vi.fn((testId: string) => {
        if (testId === 'new-session-composer-input') {
          return {
            count: async (): Promise<number> => 1,
            fill: inputFillSpy,
          };
        }
        if (testId === 'session-composer-input') {
          return {
            count: async (): Promise<number> => (sessionComposerVisible ? 1 : 0),
          };
        }
        if (testId === 'agent-input-machine-chip') {
          return {
            count: async (): Promise<number> => 1,
            click: machineChipClickSpy,
          };
        }
        if (testId === 'new-session-composer-send') {
          return {
            count: async (): Promise<number> => 1,
            click: sendClickSpy,
          };
        }
        if (testId === 'new-session-machine:machine-dup') {
          return exactMachineLocator;
        }
        throw new Error(`unexpected test id: ${testId}`);
      }),
      locator: vi.fn((selector: string) => {
        if (selector === '[data-testid^="new-session-machine:"]') {
          return {
            first: () => ({
              count: async (): Promise<number> => 1,
            }),
          };
        }
        if (selector === 'textarea[data-testid="session-composer-input"]:visible') {
          return {
            count: async (): Promise<number> => (sessionComposerVisible ? 1 : 0),
          };
        }
        throw new Error(`unexpected selector: ${selector}`);
      }),
      goto: vi.fn(async (url: string) => {
        currentUrl = url;
      }),
      waitForTimeout: vi.fn(async (delayMs: number) => {
        nowMs += delayMs;
      }),
      waitForURL: vi.fn(async (matcher: (url: URL) => boolean) => {
        const url = new URL(currentUrl);
        if (!matcher(url)) {
          throw new Error(`url predicate did not match: ${currentUrl}`);
        }
      }),
      url: vi.fn(() => currentUrl),
    };

    vi.spyOn(Date, 'now').mockImplementation(() => nowMs);

    await expect(createSessionFromNewSessionComposer({
      page: withVisibleComposerBoundary(page, openStartedSession) as never,
      uiBaseUrl: 'http://127.0.0.1:3000',
      machineId: 'machine-dup',
      prompt: 'duplicate machine prompt',
    })).resolves.toEqual({
      sessionId: 'session-456',
      sessionHref: 'http://127.0.0.1:3000/session/session-456',
    });

    expect(exactMachineClickSpy).toHaveBeenCalledTimes(1);
    expect(inputFillSpy).toHaveBeenCalledWith('duplicate machine prompt');
  });

  it('waits for machine selection row to become actionable instead of failing on a temporarily disabled row', async () => {
    let nowMs = 0;
    let currentUrl = 'http://127.0.0.1:3000/new';
    let sessionComposerVisible = false;
    let machineClickable = false;

    const machineChipClickSpy = vi.fn(async () => {});
    const machineClickSpy = vi.fn(async () => {
      if (!machineClickable) {
        throw new Error('element is not enabled');
      }
      machineClickable = true;
    });
    const sendClickSpy = vi.fn(async () => {
      currentUrl = 'http://127.0.0.1:3000/session/session-789';
      sessionComposerVisible = true;
    });
    const inputFillSpy = vi.fn(async () => {});

    const page = {
      getByTestId: vi.fn((testId: string) => {
        if (testId === 'new-session-composer-input') {
          return {
            count: async (): Promise<number> => 1,
            fill: inputFillSpy,
          };
        }
        if (testId === 'session-composer-input') {
          return {
            count: async (): Promise<number> => (sessionComposerVisible ? 1 : 0),
          };
        }
        if (testId === 'agent-input-machine-chip') {
          return {
            count: async (): Promise<number> => 1,
            click: machineChipClickSpy,
          };
        }
        if (testId === 'new-session-composer-send') {
          return {
            count: async (): Promise<number> => 1,
            click: sendClickSpy,
          };
        }
        if (testId === 'new-session-machine:machine-delayed-enabled') {
          return {
            count: async (): Promise<number> => 1,
            click: machineClickSpy,
          };
        }
        throw new Error(`unexpected test id: ${testId}`);
      }),
      locator: vi.fn((selector: string) => {
        if (selector === '[data-testid^="new-session-machine:"]') {
          return {
            first: () => ({
              count: async (): Promise<number> => 1,
            }),
          };
        }
        if (selector === 'textarea[data-testid="session-composer-input"]:visible') {
          return {
            count: async (): Promise<number> => (sessionComposerVisible ? 1 : 0),
          };
        }
        throw new Error(`unexpected selector: ${selector}`);
      }),
      goto: vi.fn(async (url: string) => {
        currentUrl = url;
      }),
      waitForTimeout: vi.fn(async (delayMs: number) => {
        nowMs += delayMs;
        if (nowMs >= 500) {
          machineClickable = true;
        }
      }),
      waitForURL: vi.fn(async (matcher: (url: URL) => boolean) => {
        const url = new URL(currentUrl);
        if (!matcher(url)) {
          throw new Error(`url predicate did not match: ${currentUrl}`);
        }
      }),
      url: vi.fn(() => currentUrl),
    };

    vi.spyOn(Date, 'now').mockImplementation(() => nowMs);

    await expect(createSessionFromNewSessionComposer({
      page: withVisibleComposerBoundary(page) as never,
      uiBaseUrl: 'http://127.0.0.1:3000',
      machineId: 'machine-delayed-enabled',
      prompt: 'wait for enabled machine',
    })).resolves.toEqual({
      sessionId: 'session-789',
      sessionHref: 'http://127.0.0.1:3000/session/session-789',
    });

    expect(machineClickSpy).toHaveBeenCalledTimes(5);
    expect(sendClickSpy).toHaveBeenCalledTimes(1);
    expect(inputFillSpy).toHaveBeenCalledWith('wait for enabled machine');
  });

  it('accepts session composer readiness when session-composer-input exists without a textarea wrapper', async () => {
    let nowMs = 0;
    let currentUrl = 'http://127.0.0.1:3000/new';
    let sessionComposerVisible = false;

    const machineChipClickSpy = vi.fn(async () => {});
    const machineClickSpy = vi.fn(async () => {});
    const sendClickSpy = vi.fn(async () => {
      currentUrl = 'http://127.0.0.1:3000/session/session-901';
      sessionComposerVisible = true;
    });
    const inputFillSpy = vi.fn(async () => {});

    const page = {
      getByTestId: vi.fn((testId: string) => {
        if (testId === 'new-session-composer-input') {
          return {
            count: async (): Promise<number> => 1,
            fill: inputFillSpy,
          };
        }
        if (testId === 'session-composer-input') {
          return {
            count: async (): Promise<number> => (sessionComposerVisible ? 1 : 0),
            click: vi.fn(async () => {}),
          };
        }
        if (testId === 'agent-input-machine-chip') {
          return {
            count: async (): Promise<number> => 1,
            click: machineChipClickSpy,
          };
        }
        if (testId === 'new-session-composer-send') {
          return {
            count: async (): Promise<number> => 1,
            click: sendClickSpy,
          };
        }
        if (testId === 'new-session-machine:machine-session-input-only') {
          return {
            count: async (): Promise<number> => 1,
            click: machineClickSpy,
          };
        }
        throw new Error(`unexpected test id: ${testId}`);
      }),
      locator: vi.fn((selector: string) => {
        if (selector === '[data-testid^="new-session-machine:"]') {
          return {
            first: () => ({
              count: async (): Promise<number> => 1,
            }),
          };
        }
        if (selector === 'textarea[data-testid="session-composer-input"]:visible') {
          return {
            count: async (): Promise<number> => 0,
          };
        }
        throw new Error(`unexpected selector: ${selector}`);
      }),
      goto: vi.fn(async (url: string) => {
        currentUrl = url;
      }),
      waitForTimeout: vi.fn(async (delayMs: number) => {
        nowMs += delayMs;
      }),
      waitForURL: vi.fn(async (matcher: (url: URL) => boolean) => {
        const url = new URL(currentUrl);
        if (!matcher(url)) {
          throw new Error(`url predicate did not match: ${currentUrl}`);
        }
      }),
      url: vi.fn(() => currentUrl),
    };

    vi.spyOn(Date, 'now').mockImplementation(() => nowMs);

    await expect(createSessionFromNewSessionComposer({
      page: withVisibleComposerBoundary(page) as never,
      uiBaseUrl: 'http://127.0.0.1:3000',
      machineId: 'machine-session-input-only',
      prompt: 'session input only prompt',
    })).resolves.toEqual({
      sessionId: 'session-901',
      sessionHref: 'http://127.0.0.1:3000/session/session-901',
    });

    expect(machineClickSpy).toHaveBeenCalledTimes(1);
    expect(sendClickSpy).toHaveBeenCalledTimes(1);
    expect(inputFillSpy).toHaveBeenCalledWith('session input only prompt');
  });

  it('does not swallow unrelated locator errors while waiting for session composer readiness', async () => {
    let nowMs = 0;
    let currentUrl = 'http://127.0.0.1:3000/new';

    const page = {
      getByTestId: vi.fn((testId: string) => {
        if (testId === 'new-session-composer-input') {
          return {
            count: async (): Promise<number> => 1,
            fill: vi.fn(async () => {}),
          };
        }
        if (testId === 'session-composer-input') {
          return {
            count: async (): Promise<number> => 0,
          };
        }
        if (testId === 'agent-input-machine-chip') {
          return {
            count: async (): Promise<number> => 1,
            click: vi.fn(async () => {}),
          };
        }
        if (testId === 'new-session-composer-send') {
          return {
            count: async (): Promise<number> => 1,
            click: vi.fn(async () => {
              currentUrl = 'http://127.0.0.1:3000/session/session-xyz';
            }),
          };
        }
        if (testId === 'new-session-machine:machine-error') {
          return {
            count: async (): Promise<number> => 1,
            click: vi.fn(async () => {}),
          };
        }
        throw new Error(`unexpected test id: ${testId}`);
      }),
      locator: vi.fn((selector: string) => {
        if (selector === '[data-testid^="new-session-machine:"]') {
          return {
            first: () => ({
              count: async (): Promise<number> => 1,
            }),
          };
        }
        if (selector === 'textarea[data-testid="session-composer-input"]:visible') {
          return {
            count: async (): Promise<number> => {
              throw new Error('Target page, context or browser has been closed');
            },
          };
        }
        throw new Error(`unexpected selector: ${selector}`);
      }),
      goto: vi.fn(async (url: string) => {
        currentUrl = url;
      }),
      waitForTimeout: vi.fn(async (delayMs: number) => {
        nowMs += delayMs;
      }),
      waitForURL: vi.fn(async (matcher: (url: URL) => boolean) => {
        const url = new URL(currentUrl);
        if (!matcher(url)) throw new Error(`url predicate did not match: ${currentUrl}`);
      }),
      url: vi.fn(() => currentUrl),
    };

    vi.spyOn(Date, 'now').mockImplementation(() => nowMs);

    await expect(createSessionFromNewSessionComposer({
      page: withVisibleComposerBoundary(page) as never,
      uiBaseUrl: 'http://127.0.0.1:3000',
      machineId: 'machine-error',
      prompt: 'propagate playwright error',
    })).rejects.toThrow('Target page, context or browser has been closed');
  });
});
