import { describe, expect, it } from 'vitest';

import { summarizeSentryEvidenceDisclosure } from '../composer/candidate.js';
import { SentryReadEventResultV1Schema } from '../detail/detailContracts.js';
import {
  SENTRY_EVENT_BOUNDS_V1,
  SENTRY_MAX_FRAME_CONTEXT_LINES,
  projectSentryEventForDisplay,
} from './sentryEventProjection.js';

function frame(overrides: Readonly<Record<string, unknown>> = {}) {
  return {
    filename: 'app/checkout.ts',
    function: 'submitOrder',
    lineNo: 42,
    colNo: 7,
    inApp: true,
    context: [[41, 'const total = cart.total;'], [42, 'await charge(card, total);']],
    vars: { card: '4111111111111111', total: 9_900 },
    ...overrides,
  };
}

function exceptionEvent(overrides: Readonly<Record<string, unknown>> = {}) {
  return {
    eventID: 'a'.repeat(32),
    dateCreated: '2026-02-03T04:05:06.000Z',
    title: 'ChargeDeclined: card was declined',
    message: 'card was declined',
    location: 'app/checkout.ts',
    culprit: 'submitOrder(app/checkout)',
    platform: 'javascript',
    entries: [{
      type: 'exception',
      data: {
        values: [{
          type: 'ChargeDeclined',
          value: 'card was declined',
          stacktrace: { frames: [frame()] },
        }],
      },
    }],
    ...overrides,
  };
}

describe('Sentry event projection — what may leave this source', () => {
  it('copies the named identity fields and nothing the body also carried', () => {
    const projected = projectSentryEventForDisplay(exceptionEvent({
      // Neither is named by the projection type, so neither may appear in it.
      contexts: { device: { name: 'Ada’s laptop' } },
      userReport: { email: 'ada@example.com', comments: 'it broke' },
    }));

    expect(projected.eventId).toBe('a'.repeat(32));
    expect(projected.dateCreatedMs).toBe(Date.parse('2026-02-03T04:05:06.000Z'));
    expect(projected.title).toBe('ChargeDeclined: card was declined');
    expect(projected.culprit).toBe('submitOrder(app/checkout)');
    expect(JSON.stringify(projected)).not.toContain('Ada’s laptop');
    expect(JSON.stringify(projected)).not.toContain('ada@example.com');
    expect(projected.redactions).toContainEqual({ path: 'contexts', reason: 'pluginWithheld' });
    expect(projected.redactions).toContainEqual({ path: 'userReport', reason: 'pluginWithheld' });
  });

  it('drops a top-level `formatted` rendering rather than letting it reach a renderer', () => {
    // §8.5: `llmFormat` is never sent, but an intermediary or a provider default
    // could still attach a prose rendering of the very values §8.3 withholds.
    const projected = projectSentryEventForDisplay(exceptionEvent({
      formatted: '# Event\nvars: card=4111111111111111',
    }));

    expect(JSON.stringify(projected)).not.toContain('4111111111111111');
    expect(projected.redactions).toContainEqual({ path: 'formatted', reason: 'pluginWithheld' });
  });

  it('renders the exception chain in provider order with its frames', () => {
    const projected = projectSentryEventForDisplay(exceptionEvent());

    expect(projected.sections).toEqual([{
      kind: 'exception',
      type: 'ChargeDeclined',
      value: 'card was declined',
      frames: [{
        filename: 'app/checkout.ts',
        function: 'submitOrder',
        lineNo: 42,
        colNo: 7,
        inApp: true,
        contextLine: 'await charge(card, total);',
        context: [
          { lineNo: 41, line: 'const total = cart.total;' },
          { lineNo: 42, line: 'await charge(card, total);' },
        ],
        vars: {},
      }],
    }]);
  });

  it('withholds every frame local and says so per frame', () => {
    const projected = projectSentryEventForDisplay(exceptionEvent());

    const [section] = projected.sections;
    expect(section?.kind).toBe('exception');
    if (section?.kind !== 'exception') return;
    expect(section.frames[0]?.vars).toEqual({});
    expect(JSON.stringify(projected)).not.toContain('4111111111111111');
    expect(projected.redactions).toContainEqual({
      path: 'entries[0].data.frames[0].vars',
      reason: 'pluginWithheld',
    });
  });

  it('honours a `_meta` annotation on an allow-listed path and never renders the raw value', () => {
    const projected = projectSentryEventForDisplay({
      ...exceptionEvent(),
      user: { id: '7', email: 'ada@example.com' },
      _meta: {
        user: { email: { '': { rem: [['@email', 's', 0, 12]] } } },
      },
    });

    expect(projected.user).toEqual({
      id: '7',
      email: null,
      username: null,
      ipAddress: null,
      name: null,
    });
    expect(JSON.stringify(projected)).not.toContain('ada@example.com');
    expect(projected.redactions).toContainEqual({
      path: 'user.email',
      reason: 'providerScrubbed',
    });
  });

  it('treats an unreadable `_meta` node as a scrub rather than as proof the value is clean', () => {
    const projected = projectSentryEventForDisplay({
      ...exceptionEvent(),
      user: { email: 'ada@example.com' },
      // A shape this bounded parser does not recognize. Interpreting it as "no
      // annotation" would render a value the customer's own rules may have
      // scrubbed.
      _meta: { user: { email: { '': { chunks: 'not-an-array' } } } },
    });

    expect(projected.user?.email).toBeNull();
    expect(projected.redactions).toContainEqual({
      path: 'user.email',
      reason: 'providerScrubbed',
    });
  });

  it('withholds a value whose annotation uses a key this build does not recognize', () => {
    const projected = projectSentryEventForDisplay({
      ...exceptionEvent(),
      user: { name: 'Ada Lovelace' },
      // A leaf carrying none of `rem`, `err` or `chunks`. Sentry may add another
      // annotation vocabulary, and "this build does not know what that means" is
      // not the same fact as "this value was never annotated".
      _meta: { user: { name: { '': { scrubbed_by: '@name' } } } },
    });

    expect(projected.user?.name).toBeNull();
    expect(JSON.stringify(projected)).not.toContain('Ada Lovelace');
    expect(projected.redactions).toContainEqual({
      path: 'user.name',
      reason: 'providerScrubbed',
    });
  });

  it('reads a chunked redaction annotation as a scrub', () => {
    const projected = projectSentryEventForDisplay({
      ...exceptionEvent(),
      user: { username: 'ada' },
      _meta: {
        user: { username: { '': { chunks: [{ type: 'redaction', rule_id: '@password' }] } } },
      },
    });

    expect(projected.user?.username).toBeNull();
    // The provider's rule id is never republished, only the fact of the scrub.
    expect(JSON.stringify(projected)).not.toContain('@password');
    expect(projected.redactions).toContainEqual({
      path: 'user.username',
      reason: 'providerScrubbed',
    });
  });

  /**
   * An empty `rem` is the absence of one kind of evidence, never a statement about the
   * `err` or the redaction chunks recorded beside it. Answering on the first recognized
   * key that merely *exists* let a positively annotated value render in full — which is
   * why current upstream's own `AnnotatedTextValue` reads the redaction chunks
   * independently of `rem` rather than after it.
   */
  it.each([
    ['an empty `rem` beside a non-empty `err`', { rem: [], err: ['scrubbed'] }],
    [
      'an empty `rem` beside a redaction chunk',
      { rem: [], chunks: [{ type: 'redaction', text: '[Filtered]' }] },
    ],
  ])('withholds a value annotated with %s', (_label, leaf) => {
    const projected = projectSentryEventForDisplay({
      ...exceptionEvent(),
      user: { email: 'ada@example.com' },
      _meta: { user: { email: { '': leaf } } },
    });

    expect(projected.user?.email).toBeNull();
    expect(JSON.stringify(projected)).not.toContain('ada@example.com');
    expect(projected.redactions).toContainEqual({
      path: 'user.email',
      reason: 'providerScrubbed',
    });
  });

  it.each([
    ['only an empty `rem`', { rem: [] }],
    ['only empty `rem` and `err` arrays', { rem: [], err: [] }],
    ['chunks that record no redaction', { rem: [], chunks: [{ type: 'text' }] }],
  ])('renders a value whose leaf carries %s', (_label, leaf) => {
    const projected = projectSentryEventForDisplay({
      ...exceptionEvent(),
      user: { email: 'ada@example.com' },
      _meta: { user: { email: { '': leaf } } },
    });

    expect(projected.user?.email).toBe('ada@example.com');
    expect(projected.redactions).not.toContainEqual({
      path: 'user.email',
      reason: 'providerScrubbed',
    });
  });

  it('honours a `_meta` annotation on an exception value and on a stack frame', () => {
    // The provider's own scrubbing rules reach far past tags and user: the
    // exception message and the frame that carries the reader's file paths are
    // where `@creditcard` and `@userpath` actually fire.
    const projected = projectSentryEventForDisplay({
      ...exceptionEvent({
        entries: [{
          type: 'exception',
          data: {
            values: [{
              type: 'ChargeDeclined',
              value: 'card 4111111111111111 was declined',
              stacktrace: {
                frames: [frame({
                  filename: '/Users/ada/secret-project/checkout.ts',
                  vars: undefined,
                })],
              },
            }],
          },
        }],
      }),
      _meta: {
        entries: {
          '0': {
            data: {
              values: {
                '0': {
                  value: { '': { rem: [['@creditcard', 's', 5, 25]] } },
                  stacktrace: {
                    frames: {
                      '0': {
                        filename: {
                          '': { chunks: [{ type: 'redaction', rule_id: '@userpath' }] },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });

    const serialized = JSON.stringify(projected);
    expect(serialized).not.toContain('4111111111111111');
    expect(serialized).not.toContain('secret-project');
    // The provider's rule ids are never republished, only the fact of the scrub.
    expect(serialized).not.toContain('@creditcard');
    expect(serialized).not.toContain('@userpath');

    const [section] = projected.sections;
    expect(section?.kind).toBe('exception');
    if (section?.kind !== 'exception') return;
    expect(section.value).toBe('');
    expect(section.frames[0]?.filename).toBeNull();
    // The structure around the two scrubbed values still renders.
    expect(section.type).toBe('ChargeDeclined');
    expect(section.frames[0]?.function).toBe('submitOrder');
    expect(section.frames[0]?.lineNo).toBe(42);

    expect(projected.redactions).toContainEqual({
      path: 'entries[0].data.values[0].value',
      reason: 'providerScrubbed',
    });
    expect(projected.redactions).toContainEqual({
      path: 'entries[0].data.frames[0].filename',
      reason: 'providerScrubbed',
    });
  });

  it('honours a `_meta` annotation on a breadcrumb, a message section and a top-level field', () => {
    const projected = projectSentryEventForDisplay({
      ...exceptionEvent({
        location: '/Users/ada/secret-project/checkout.ts',
        entries: [
          {
            type: 'breadcrumbs',
            data: {
              values: [{
                timestamp: '2026-02-03T04:05:00.000Z',
                category: 'fetch',
                level: 'info',
                message: 'POST /charge pan=4111111111111111',
              }],
            },
          },
          { type: 'message', data: { formatted: 'declined for ada@example.com' } },
        ],
      }),
      _meta: {
        location: { '': { rem: [['@userpath', 's', 0, 10]] } },
        entries: {
          '0': {
            data: {
              values: { '0': { message: { '': { rem: [['@creditcard', 's', 0, 10]] } } } },
            },
          },
          '1': { data: { formatted: { '': { rem: [['@email', 's', 0, 10]] } } } },
        },
      },
    });

    const serialized = JSON.stringify(projected);
    expect(serialized).not.toContain('4111111111111111');
    expect(serialized).not.toContain('ada@example.com');
    expect(serialized).not.toContain('secret-project');

    expect(projected.location).toBeNull();
    const [breadcrumbs] = projected.sections;
    expect(breadcrumbs?.kind).toBe('breadcrumbs');
    if (breadcrumbs?.kind !== 'breadcrumbs') return;
    expect(breadcrumbs.entries[0]?.message).toBeNull();
    // The surrounding breadcrumb is still shown.
    expect(breadcrumbs.entries[0]?.category).toBe('fetch');
    // A message section whose only text was scrubbed carries no section at all.
    expect(projected.sections).toHaveLength(1);

    expect(projected.redactions).toContainEqual({
      path: 'location',
      reason: 'providerScrubbed',
    });
    expect(projected.redactions).toContainEqual({
      path: 'entries[0].data.values[0].message',
      reason: 'providerScrubbed',
    });
    expect(projected.redactions).toContainEqual({
      path: 'entries[1].data.formatted',
      reason: 'providerScrubbed',
    });
  });

  it('names the retained event body content it still carries in `sensitivePaths`', () => {
    // §8.4 builds its disclosure from this array. A projection carrying a whole
    // stack trace, its source context lines and an exception message must not
    // report the same empty set as one carrying nothing.
    const projected = projectSentryEventForDisplay(exceptionEvent({
      entries: [
        {
          type: 'exception',
          data: {
            values: [{
              type: 'ChargeDeclined',
              value: 'card was declined',
              stacktrace: { frames: [frame({ vars: undefined })] },
            }],
          },
        },
        {
          type: 'breadcrumbs',
          data: { values: [{ category: 'fetch', level: 'info', message: 'POST /charge' }] },
        },
      ],
    }));

    expect(projected.sensitivePaths).toContain('entries[0].data.values[0].value');
    expect(projected.sensitivePaths).toContain('entries[0].data.frames[].filename');
    expect(projected.sensitivePaths).toContain('entries[0].data.frames[].contextLine');
    expect(projected.sensitivePaths).toContain('entries[1].data.values[].message');
    // A repeated field is named once, not once per element: the ceiling exists to
    // carry every kind of retained content, not forty copies of one kind.
    expect(projected.sensitivePaths.filter((path) => path.includes('[]'))
      .every((path) => !/\[\d+\]\.(filename|contextLine|message)$/u.test(path))).toBe(true);
    // Tier-A row facts are not sensitive-path material; they are already the list row.
    expect(projected.sensitivePaths).not.toContain('title');
    expect(projected.sensitivePaths).not.toContain('culprit');
  });

  it('publishes customer-defined tag fields and honours provider scrubbing without a key allow-list', () => {
    const projected = projectSentryEventForDisplay({
      ...exceptionEvent(),
      tags: [
        { key: 'release', value: '1.4.2' },
        { key: 'url', value: 'https://shop.example.com/checkout?token=secret' },
        { key: 'checkout.plan', value: 'enterprise' },
        { key: 'custom.scrubbed', value: 'must-not-survive' },
      ],
      _meta: { tags: { '3': { value: { '': { rem: [['@password', 's']] } } } } },
    });

    expect(projected.tags).toEqual([
      { key: 'release', value: '1.4.2' },
      { key: 'url', value: 'https://shop.example.com/checkout?token=secret' },
      { key: 'checkout.plan', value: 'enterprise' },
    ]);
    expect(JSON.stringify(projected)).not.toContain('must-not-survive');
    expect(projected.redactions).toContainEqual({
      path: 'tags[3].value',
      reason: 'providerScrubbed',
    });
    expect(projected.redactions).not.toContainEqual({ path: 'tags[2]', reason: 'pluginWithheld' });
    // All customer-defined values are disclosed rather than classified by key.
    expect(projected.sensitivePaths).toContain('tags');
  });

  it('keeps custom tag keys within the existing Action contract and honours scrubbed keys', () => {
    const projected = projectSentryEventForDisplay(exceptionEvent({
      tags: [
        { key: `custom\n${'x'.repeat(SENTRY_EVENT_BOUNDS_V1.textUtf8Bytes)}`, value: 'kept' },
        { key: 'scrubbed-key-must-not-survive', value: 'also-withheld' },
        { key: null, value: 'malformed' },
      ],
      _meta: { tags: { '1': { key: { '': { chunks: [{ type: 'redaction' }] } } } } },
    }));

    expect(projected?.tags).toHaveLength(1);
    expect(projected?.tags[0]?.value).toBe('kept');
    expect(JSON.stringify(projected)).not.toContain('must-not-survive');
    expect(projected?.redactions).toContainEqual({ path: 'tags[1].key', reason: 'providerScrubbed' });
    expect(SentryReadEventResultV1Schema.safeParse({ kind: 'event', projection: projected }).success).toBe(true);
  });

  it('maps only the five allow-listed user fields and withholds the rest', () => {
    const projected = projectSentryEventForDisplay({
      ...exceptionEvent(),
      user: {
        id: '7',
        email: 'ada@example.com',
        username: 'ada',
        ip_address: '203.0.113.9',
        name: 'Ada Lovelace',
        geo: { city: 'London', region: 'GB' },
        data: { plan: 'enterprise', internalNote: 'VIP' },
      },
    });

    expect(projected.user).toEqual({
      id: '7',
      email: 'ada@example.com',
      username: 'ada',
      ipAddress: '203.0.113.9',
      name: 'Ada Lovelace',
    });
    expect(JSON.stringify(projected)).not.toContain('London');
    expect(JSON.stringify(projected)).not.toContain('enterprise');
    expect(projected.redactions).toContainEqual({ path: 'user.geo', reason: 'pluginWithheld' });
    expect(projected.redactions).toContainEqual({ path: 'user.data', reason: 'pluginWithheld' });
    expect(projected.sensitivePaths).toContain('user.email');
    expect(projected.sensitivePaths).toContain('user.ipAddress');
  });

  it('keeps a breadcrumb’s four stated fields and withholds its payload bag', () => {
    const projected = projectSentryEventForDisplay(exceptionEvent({
      entries: [{
        type: 'breadcrumbs',
        data: {
          values: [{
            timestamp: '2026-02-03T04:05:00.000Z',
            category: 'fetch',
            level: 'info',
            message: 'POST /charge',
            data: { authorization: 'Bearer notatoken', body: '{"pan":"4111111111111111"}' },
          }],
        },
      }],
    }));

    expect(projected.sections).toEqual([{
      kind: 'breadcrumbs',
      entries: [{
        timestampMs: Date.parse('2026-02-03T04:05:00.000Z'),
        category: 'fetch',
        level: 'info',
        message: 'POST /charge',
      }],
    }]);
    expect(JSON.stringify(projected)).not.toContain('Bearer notatoken');
    expect(projected.redactions).toContainEqual({
      path: 'entries[0].data.values[0].data',
      reason: 'pluginWithheld',
    });
  });

  it('names an entry type it does not understand instead of dropping or rendering it', () => {
    const projected = projectSentryEventForDisplay(exceptionEvent({
      entries: [
        { type: 'request', data: { headers: [['cookie', 'session=notatoken']] } },
        { type: 'message', data: { formatted: 'card was declined' } },
      ],
    }));

    expect(projected.sections).toEqual([
      { kind: 'unsupported', entryType: 'request' },
      { kind: 'message', formatted: 'card was declined' },
    ]);
    expect(JSON.stringify(projected)).not.toContain('session=notatoken');
  });

  it('falls back to a message interface’s own `message` when its `formatted` is blank', () => {
    const projected = projectSentryEventForDisplay(exceptionEvent({
      entries: [{ type: 'message', data: { formatted: '', message: 'card was declined' } }],
    }));

    expect(projected.sections).toEqual([{ kind: 'message', formatted: 'card was declined' }]);
    expect(projected.sensitivePaths).toContain('entries[0].data.message');
  });

  it('skips a malformed sibling and keeps every valid one', () => {
    const projected = projectSentryEventForDisplay(exceptionEvent({
      entries: [
        'not an entry',
        { type: 'stacktrace', data: { frames: [frame({ vars: undefined })] } },
      ],
    }));

    expect(projected.sections).toHaveLength(1);
    expect(projected.sections[0]?.kind).toBe('stacktrace');
  });

  it('does not impose the retired 40-frame product cap on a readable stack', () => {
    const total = 43;
    const frames = Array.from({ length: total }, (_, index) => frame({
      function: `frame${String(index)}`,
      vars: undefined,
    }));
    const projected = projectSentryEventForDisplay(exceptionEvent({
      entries: [{ type: 'stacktrace', data: { frames } }],
    }));

    const [section] = projected.sections;
    expect(section?.kind).toBe('stacktrace');
    if (section?.kind !== 'stacktrace') return;
    expect(section.frames).toHaveLength(total);
    expect(section.frames.at(-1)?.function).toBe(`frame${String(total - 1)}`);
    expect(section.frames[0]?.function).toBe('frame0');
    expect(projected.omitted.frames).toBe(0);
    expect(projected.projectionTruncated).toBe(false);
  });

  it('does not silently cap redaction evidence at the retired source-local count', () => {
    const frames = Array.from({ length: 385 }, (_unused, index) => frame({
      function: `frame${String(index)}`,
      vars: { secret: String(index) },
    }));
    const projected = projectSentryEventForDisplay(exceptionEvent({
      entries: [{ type: 'stacktrace', data: { frames } }],
    }));

    expect(projected.redactions).toHaveLength(385);
    expect(projected.omitted.redactions).toBe(0);
  });

  it('shortens an oversized value rather than rejecting the whole event', () => {
    const projected = projectSentryEventForDisplay(exceptionEvent({
      entries: [{
        type: 'exception',
        data: {
          values: [{
            type: 'ChargeDeclined',
            // A provider-valid message far past the display bound, carrying a
            // newline the strict single-line contract would otherwise reject.
            value: `first line\n${'x'.repeat(SENTRY_EVENT_BOUNDS_V1.textUtf8Bytes + 1)}`,
            stacktrace: { frames: [] },
          }],
        },
      }],
    }));

    const [section] = projected.sections;
    expect(section?.kind).toBe('exception');
    if (section?.kind !== 'exception') return;
    expect(section.value).not.toContain('\n');
    expect(new TextEncoder().encode(section.value).length)
      .toBeLessThanOrEqual(SENTRY_EVENT_BOUNDS_V1.textUtf8Bytes);
    expect(projected.projectionTruncated).toBe(true);
  });

  /**
   * `null` is the projector saying *this is not an event*, and it is the only place
   * that decision is made. It replaces the empty projection this function used to
   * return: an empty projection is indistinguishable from an event Sentry genuinely
   * recorded as empty, and its caller published it as a settled read.
   *
   * A body carrying no event id is in the same class rather than a separate rule. The
   * events LIST already omits a row without one, and §8.4a's exact-dispatch reread
   * addresses by that id, so a projection whose id is `''` cannot be reread.
   */
  it.each([
    ['a string', 'not an event'],
    ['an array', [{ eventID: 'a'.repeat(32) }]],
    ['null', null],
    ['an object carrying no event id', { title: 'ChargeDeclined' }],
    ['an object whose event id is empty', { eventID: '   ', title: 'ChargeDeclined' }],
  ])('refuses %s as unreadable rather than projecting an empty event', (_label, body) => {
    expect(projectSentryEventForDisplay(body)).toBeNull();
  });

  it('admits an unbounded structural result schema for runtime envelope fitting', () => {
    expect(() => SentryReadEventResultV1Schema.parse({
      kind: 'event',
      projection: projectSentryEventForDisplay(exceptionEvent({
        entries: Array.from({ length: 7 }, (_, index) => ({
          type: 'message',
          data: { formatted: `message ${String(index)}` },
        })),
      })),
    })).not.toThrow();
  });

  it('projects bounded code-context lines for in-app frames from context pairs and pre/context/post fields', () => {
    const contextPairs = Array.from({ length: 20 }, (_, index) => [
      30 + index,
      `const step${String(index)} = ${String(index)};`,
    ]);
    const fromPairs = projectSentryEventForDisplay(exceptionEvent({
      entries: [{
        type: 'exception',
        data: {
          values: [{
            type: 'ChargeDeclined',
            value: 'card was declined',
            stacktrace: {
              frames: [
                frame({ lineNo: 42, inApp: true, context: contextPairs }),
                frame({ lineNo: 10, inApp: false, context: [[9, 'sysA();'], [10, 'sysB();']] }),
              ],
            },
          }],
        },
      }],
    }));
    expect(fromPairs).not.toBeNull();
    const pairsSection = fromPairs?.sections[0];
    expect(pairsSection?.kind).toBe('exception');
    if (pairsSection?.kind !== 'exception') return;
    expect(pairsSection.frames[0]?.context).toBeDefined();
    expect(pairsSection.frames[0]?.context?.length).toBeLessThanOrEqual(SENTRY_MAX_FRAME_CONTEXT_LINES);
    expect(pairsSection.frames[0]?.context?.some((entry) => entry.lineNo === 42)).toBe(true);
    // System frames omit surrounding snippet lines to keep trace projections focused on in-app code.
    expect(pairsSection.frames[1]?.context).toBeUndefined();
    expect(() => SentryReadEventResultV1Schema.parse({ kind: 'event', projection: fromPairs })).not.toThrow();

    const fromSdkShape = projectSentryEventForDisplay(exceptionEvent({
      entries: [{
        type: 'exception',
        data: {
          values: [{
            type: 'ChargeDeclined',
            value: 'card was declined',
            stacktrace: {
              frames: [frame({
                context: undefined,
                lineNo: 42,
                pre_context: ['const card = input.card;', 'const total = cart.total;'],
                context_line: 'await charge(card, total);',
                post_context: ['return receipt;'],
              })],
            },
          }],
        },
      }],
    }));
    const sdkSection = fromSdkShape?.sections[0];
    expect(sdkSection?.kind).toBe('exception');
    if (sdkSection?.kind !== 'exception') return;
    expect(sdkSection.frames[0]?.contextLine).toBe('await charge(card, total);');
    expect(sdkSection.frames[0]?.context).toEqual([
      { lineNo: 40, line: 'const card = input.card;' },
      { lineNo: 41, line: 'const total = cart.total;' },
      { lineNo: 42, line: 'await charge(card, total);' },
      { lineNo: 43, line: 'return receipt;' },
    ]);
  });

  it.each([[true], [false], [true, false]])(
    'reports each provider-scrubbed SDK source line once for frames %j',
    (...inApp) => {
      const projected = projectSentryEventForDisplay(exceptionEvent({
        entries: [{
          type: 'exception',
          data: { values: [{ stacktrace: { frames: inApp.map(value => ({
            inApp: value, lineNo: 42, context_line: '[Filtered]', pre_context: [''],
          })) } }] },
        }],
        _meta: { entries: { 0: { data: { frames: Object.fromEntries(inApp.map((_value, index) => [
          index, { context_line: { '': { rem: [['@secret', 's']] } } },
        ])) } } } },
      }));
      expect(summarizeSentryEvidenceDisclosure(projected).providerScrubbed).toBe(inApp.length);
      expect(projected.sections).toMatchObject([{
        kind: 'exception',
        frames: inApp.map(value => ({
          contextLine: null,
          ...(value ? { context: [{ lineNo: 41, line: '' }] } : {}),
        })),
      }]);
    },
  );

  it('keeps the SDK fallback snippet, including a blank line, when REST context was scrubbed', () => {
    const projected = projectSentryEventForDisplay(exceptionEvent({
      entries: [{
        type: 'exception',
        data: { values: [{ stacktrace: { frames: [{
          inApp: true, lineNo: 42, context: [[42, '[Filtered]']], context_line: '',
          post_context: ['return receipt;'],
        }] } }] },
      }],
      _meta: { entries: { 0: { data: { frames: { 0: { context: { '': { rem: [['@secret', 's']] } } } } } } } },
    }));
    expect(summarizeSentryEvidenceDisclosure(projected).providerScrubbed).toBe(1);
    expect(projected.sections).toMatchObject([{
      kind: 'exception',
      frames: [{ contextLine: null, context: [
        { lineNo: 42, line: '' },
        { lineNo: 43, line: 'return receipt;' },
      ] }],
    }]);
  });

  it('withholds frame code-context lines when _meta marks them scrubbed and bounds oversized lines', () => {
    const scrubbed = projectSentryEventForDisplay({
      ...exceptionEvent({
        entries: [{
          type: 'exception',
          data: {
            values: [{
              type: 'ChargeDeclined',
              value: 'card was declined',
              stacktrace: {
                frames: [frame({
                  context: undefined,
                  lineNo: 42,
                  pre_context: ['const secret = "CANARY_SECRET_PRE";'],
                  context_line: 'charge("CANARY_SECRET_LINE");',
                  post_context: ['log("CANARY_SECRET_POST");'],
                })],
              },
            }],
          },
        }],
      }),
      _meta: {
        entries: {
          '0': {
            data: {
              frames: {
                '0': {
                  pre_context: { '': { rem: [['@secret', 's']] } },
                  context_line: { '': { rem: [['@secret', 's']] } },
                  post_context: { '': { rem: [['@secret', 's']] } },
                },
              },
            },
          },
        },
      },
    });
    expect(scrubbed).not.toBeNull();
    const serialized = JSON.stringify(scrubbed);
    expect(serialized).not.toContain('CANARY_SECRET_PRE');
    expect(serialized).not.toContain('CANARY_SECRET_LINE');
    expect(serialized).not.toContain('CANARY_SECRET_POST');

    const oversized = projectSentryEventForDisplay(exceptionEvent({
      entries: [{
        type: 'exception',
        data: {
          values: [{
            type: 'ChargeDeclined',
            value: 'card was declined',
            stacktrace: {
              frames: [frame({
                context: [[42, `const x = "${'a'.repeat(SENTRY_EVENT_BOUNDS_V1.textUtf8Bytes + 50)}";`]],
              })],
            },
          }],
        },
      }],
    }));
    const oversizedSection = oversized?.sections[0];
    expect(oversizedSection?.kind).toBe('exception');
    if (oversizedSection?.kind !== 'exception') return;
    const projectedLine = oversizedSection.frames[0]?.context?.[0]?.line ?? '';
    expect(new TextEncoder().encode(projectedLine).length).toBeLessThanOrEqual(SENTRY_EVENT_BOUNDS_V1.textUtf8Bytes);
    expect(oversized?.projectionTruncated).toBe(true);
  });
});
