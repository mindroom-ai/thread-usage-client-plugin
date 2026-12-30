import {
  createClient,
  Direction,
  EventType,
  MatrixEvent,
  RelationType,
  Room,
  Thread,
} from 'matrix-js-sdk';
import { DecryptionError } from 'matrix-js-sdk/lib/common-crypto/CryptoBackend';
import { DecryptionFailureCode } from 'matrix-js-sdk/lib/crypto-api';
import { FeatureSupport } from 'matrix-js-sdk/lib/models/thread';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as matrixSdk from '@mindroom/client-sdk/matrix';
import {
  clampContextPercentage,
  contextSeverity,
  formatCompactTokens,
  formatCostUsd,
  formatExactTokens,
  formatModelLabel,
} from './format';
import { summarizeThreadUsage, threadHasUsage } from './threadUsage';

const ROOM_ID = '!dev:example.org';
const VIEWER = '@alice:example.org';
const AGENT = '@mindroom_dev:example.org';
const FOREIGN_AGENT = '@mindroom_dev:other.example';
const CUSTOM_AGENT = '@release_helper:example.org';
const ROUTER = '@mindroom_router:example.org';

const makeEvent = (
  id: string,
  sender: string,
  content: Record<string, unknown>,
  ts = 1_700_000_000_000,
  type: string = EventType.RoomMessage
) =>
  new MatrixEvent({
    type,
    event_id: id,
    room_id: ROOM_ID,
    sender,
    origin_server_ts: ts,
    content: { msgtype: 'm.text', body: id, ...content },
  });

const inThread = (event: MatrixEvent, rootId = '$root') =>
  new MatrixEvent({
    ...event.event,
    content: {
      ...event.getContent(),
      'm.relates_to': { rel_type: RelationType.Thread, event_id: rootId },
    },
  });

const makeEdit = (
  id: string,
  targetId: string,
  sender: string,
  newContent: Record<string, unknown>,
  ts: number,
  topExtra: Record<string, unknown> = {}
) =>
  makeEvent(
    id,
    sender,
    {
      body: `* ${id}`,
      'm.new_content': { msgtype: 'm.text', body: id, ...newContent },
      'm.relates_to': { rel_type: RelationType.Replace, event_id: targetId },
      ...topExtra,
    },
    ts
  );

const silentAudit = (id: string, sender: string, aiRun: object, ts?: number, target = '$root') =>
  makeEvent(
    id,
    sender,
    {
      'm.relates_to': { rel_type: RelationType.Reference, event_id: target },
      'io.mindroom.silent_scheduled': true,
      'io.mindroom.scheduled_run': {
        version: 1,
        task_id: 'audit',
        agent_name: 'dev',
        outcome: 'no_report',
        thread_id: target,
        trigger_event_id: '$trigger',
        started_at_ms: 1000,
        ended_at_ms: 2000,
      },
      'io.mindroom.ai_run': aiRun,
    },
    ts,
    'io.mindroom.scheduled.run'
  );

describe('format helpers', () => {
  it('formats USD costs matching MindRoom display rules and floors lower bounds', () => {
    expect(formatCostUsd(0, 'en')).toBe('$0.00');
    expect(formatCostUsd(-1, 'en')).toBe('$0.00');
    expect(formatCostUsd(0.0035, 'en')).toBe('$0.0035');
    expect(formatCostUsd(0.042, 'en')).toBe('$0.042');
    expect(formatCostUsd(0.0429, 'en')).toBe('$0.043');
    expect(formatCostUsd(0.08, 'en')).toBe('$0.08');
    expect(formatCostUsd(0.0999, 'en')).toBe('$0.10');
    expect(formatCostUsd(1.236, 'en')).toBe('$1.24');
    expect(formatCostUsd(1.42, 'en')).toBe('$1.42');

    // Lower bounds floor downward at displayed precision so counted spend is never overstated.
    expect(formatCostUsd(1.236, 'en', { lowerBound: true })).toBe('$1.23');
    expect(formatCostUsd(0.0429, 'en', { lowerBound: true })).toBe('$0.042');
    expect(formatCostUsd(0.0999, 'en', { lowerBound: true })).toBe('$0.099');
    expect(formatCostUsd(0.109, 'en', { lowerBound: true })).toBe('$0.10');
    expect(formatCostUsd(0.29, 'en', { lowerBound: true })).toBe('$0.29');
    expect(formatCostUsd(1.15, 'en', { lowerBound: true })).toBe('$1.15');
  });

  it('formats compact model labels matching getAiRunCompactModelLabel fallback order', () => {
    expect(
      formatModelLabel({
        display_name: ' my Friendly Model ',
        config: 'opus',
        id: 'gpt-5.4',
        provider: 'openai',
      })
    ).toBe('my Friendly Model');
    expect(formatModelLabel({ config: 'bedtime_fable', id: 'claude-opus-4-6' })).toBe(
      'Bedtime Fable'
    );
    expect(formatModelLabel({ config: 'default', id: 'anthropic/claude-sonnet-4-6' })).toBe(
      'Sonnet 4.6'
    );
    expect(formatModelLabel({ config: 'auto', id: 'claude-opus-4-latest' })).toBe('Opus 4');
    expect(formatModelLabel({ id: 'claude-sonnet-latest' })).toBe('Sonnet');
    expect(formatModelLabel({ provider: 'openai', id: 'gpt-5.4' })).toBe('GPT-5.4');
    expect(formatModelLabel({ provider: 'anthropic' })).toBe('Anthropic');
    expect(formatModelLabel({})).toBeUndefined();
  });

  it('formats compact tokens and floors lower bounds at displayed precision', () => {
    expect(formatCompactTokens(850, 'en')).toBe('850');
    expect(formatCompactTokens(1_250, 'en')).toBe('1.3k');
    expect(formatCompactTokens(48_000, 'en')).toBe('48k');
    expect(formatCompactTokens(420_000, 'en')).toBe('420k');
    expect(formatCompactTokens(999_999, 'en')).toBe('1M');
    expect(formatCompactTokens(1_200_000, 'en')).toBe('1.2M');
    expect(formatCompactTokens(1_299_999, 'en')).toBe('1.3M');

    // Lower bounds must never round up past what was actually counted.
    expect(formatCompactTokens(999.9, 'en', { lowerBound: true })).toBe('999');
    expect(formatCompactTokens(1_299, 'en', { lowerBound: true })).toBe('1.2k');
    expect(formatCompactTokens(9_990, 'en', { lowerBound: true })).toBe('9.9k');
    expect(formatCompactTokens(48_999, 'en', { lowerBound: true })).toBe('48k');
    expect(formatCompactTokens(999_999, 'en', { lowerBound: true })).toBe('999k');
    expect(formatCompactTokens(1_299_999, 'en', { lowerBound: true })).toBe('1.2M');
    expect(formatExactTokens(420_512, 'en')).toBe('420,512');
  });

  it('clamps context percentage and maps severity bands', () => {
    expect(clampContextPercentage(-5)).toBe(0);
    expect(clampContextPercentage(64)).toBe(64);
    expect(clampContextPercentage(125)).toBe(100);
    expect(contextSeverity(0)).toBe('normal');
    expect(contextSeverity(74.4)).toBe('normal');
    expect(contextSeverity(74.5)).toBe('warning');
    expect(contextSeverity(74.6)).toBe('warning');
    expect(contextSeverity(75)).toBe('warning');
    expect(contextSeverity(89.4)).toBe('warning');
    expect(contextSeverity(89.5)).toBe('critical');
    expect(contextSeverity(89.6)).toBe('critical');
    expect(contextSeverity(90)).toBe('critical');
    expect(contextSeverity(100)).toBe('critical');
  });
});

describe('summarizeThreadUsage', () => {
  let prevSupport: FeatureSupport;

  beforeEach(() => {
    prevSupport = Thread.hasServerSideSupport;
    Thread.hasServerSideSupport = FeatureSupport.Stable;
  });

  afterEach(() => {
    Thread.hasServerSideSupport = prevSupport;
    vi.restoreAllMocks();
  });

  const completeReferences = (events: readonly MatrixEvent[] = []) => {
    vi.spyOn(matrixSdk, 'getLoadedThreadSilentRuns').mockReturnValue({ events, complete: true });
  };

  const createFixture = async (
    replies: MatrixEvent[],
    { fetched = true, rootSender = VIEWER, rootExtra = {} } = {}
  ) => {
    const client = createClient({ baseUrl: 'https://example.org', userId: VIEWER });
    vi.spyOn(client, 'supportsThreads').mockReturnValue(true);
    const root = makeEvent('$root', rootSender, rootExtra, 1_700_000_000_000);
    vi.spyOn(client.http, 'authedRequest').mockImplementation(async (_method, path) =>
      path.includes('/event/') ? root.event : { chunk: [] }
    );
    const room = new Room(ROOM_ID, client, VIEWER);
    client.store.storeRoom(room);
    room.getUnfilteredTimelineSet().addLiveEvent(root, { addToState: false });
    const thread = room.createThread('$root', root, [], false);
    if (fetched) await thread.initialize();
    thread.addEvents(
      replies.map((ev) => inThread(ev)),
      false
    );
    if (replies.length > 0) {
      await vi.waitFor(() => expect(thread.events.length).toBeGreaterThanOrEqual(replies.length));
    }
    return { client, room, thread, root };
  };

  it('returns undefined for missing, human-only, spoofed, ignored, or redacted threads', async () => {
    const redacted = makeEvent('$redacted', AGENT, {
      'io.mindroom.ai_run': { version: 1, status: 'completed', cost: { usd: '0.50' } },
    });
    const { room, thread } = await createFixture([
      makeEvent('$human', VIEWER, {
        'io.mindroom.ai_run': { version: 1, status: 'completed', cost: { usd: '9.99' } },
      }),
      makeEvent('$spoof', FOREIGN_AGENT, {
        'io.mindroom.ai_run': { version: 1, status: 'completed', cost: { usd: '9.99' } },
      }),
      redacted,
      new MatrixEvent({
        type: EventType.Reaction,
        event_id: '$rx',
        room_id: ROOM_ID,
        sender: AGENT,
        content: {
          'm.relates_to': { rel_type: RelationType.Annotation, event_id: '$root', key: '👍' },
          'io.mindroom.ai_run': { version: 1, status: 'completed', cost: { usd: '1.00' } },
        },
      }),
    ]);

    thread.findEventById('$redacted')?.makeRedacted(
      new MatrixEvent({
        type: EventType.RoomRedaction,
        event_id: '$red',
        sender: VIEWER,
        content: {},
      }),
      room
    );
    expect(summarizeThreadUsage(room, '$missing')).toBeUndefined();
    expect(summarizeThreadUsage(room, '$root')).toBeUndefined();
    expect(threadHasUsage(room, '$root')).toBe(false);

    const { room: ignoredRoom, thread: usageThread } = await createFixture([
      makeEvent('$r1', AGENT, {
        'io.mindroom.ai_run': { version: 1, status: 'completed', cost: { usd: '0.10' } },
      }),
    ]);
    expect(summarizeThreadUsage(ignoredRoom, '$root', (id) => id === AGENT)).toBeUndefined();

    // Signed-out client (getUserId() === null, getSafeUserId() throws) returns false cleanly.
    const signedOutClient = createClient({ baseUrl: 'https://example.org' });
    const signedOutRoom = new Room(ROOM_ID, signedOutClient, '');
    expect(() => signedOutClient.getSafeUserId()).toThrow();
    const getSafeUserId = vi.spyOn(signedOutClient, 'getSafeUserId');
    vi.spyOn(signedOutRoom, 'getThread').mockReturnValue(usageThread);
    expect(threadHasUsage(signedOutRoom, '$root')).toBe(false);
    expect(getSafeUserId).not.toHaveBeenCalled();
  });

  it('shows trusted room-live audit-only usage without creating a native thread or making requests', () => {
    const client = createClient({ baseUrl: 'https://example.org', userId: VIEWER });
    const room = new Room(ROOM_ID, client, VIEWER);
    client.store.storeRoom(room);
    const requests = vi.spyOn(client.http, 'authedRequest');
    const decrypt = vi.spyOn(client, 'decryptEventIfNeeded');
    const aiRun = {
      version: 1,
      cost: { usd: '0.73' },
      usage: { input_tokens: 54_000, output_tokens: 6_000 },
    };
    const audit = silentAudit('$audit', AGENT, aiRun);
    const addLive = (ev: MatrixEvent) =>
      room.getUnfilteredTimelineSet().addLiveEvent(ev, { addToState: false });
    addLive(makeEvent('$root', VIEWER, {}));
    addLive(silentAudit('$foreign', FOREIGN_AGENT, aiRun));
    addLive(audit);
    expect(threadHasUsage(room, '$root')).toBe(true);
    expect(room.getThread('$root')).toBeNull();
    expect(summarizeThreadUsage(room, '$root')).toMatchObject({
      totalCostUsd: 0.73,
      totalTokens: 60_000,
      costComplete: false,
      tokensComplete: false,
    });
    expect(summarizeThreadUsage(room, '$root', (id) => id === AGENT)).toBeUndefined();
    audit.makeRedacted(new MatrixEvent({ type: EventType.RoomRedaction, sender: VIEWER }), room);
    expect(threadHasUsage(room, '$root')).toBe(false);
    expect(requests).not.toHaveBeenCalled();
    expect(decrypt).not.toHaveBeenCalled();
  });

  it('counts an overlapping audit once, excludes unprojected audits, and uses chronological recency', async () => {
    const run = {
      version: 1,
      model: { display_name: 'Audit model' },
      context: { input_tokens: 40, window_tokens: 100 },
      cost: { usd: '0.73' },
      usage: { input_tokens: 54_000, output_tokens: 6_000 },
    };
    const audit = silentAudit('$overlap', AGENT, run, 1_700_000_001_000);
    const { room } = await createFixture([
      makeEvent(
        '$reply',
        AGENT,
        {
          'io.mindroom.ai_run': {
            ...run,
            model: { display_name: 'Reply model' },
            context: { input_tokens: 64, window_tokens: 100 },
            cost: { usd: '1.42' },
            usage: { input_tokens: 400_000, output_tokens: 20_000 },
          },
        },
        1_700_000_002_000
      ),
      audit,
      silentAudit('$wrong_target', AGENT, run, 1_700_000_003_000, '$other'),
      makeEvent(
        '$malformed',
        AGENT,
        { 'io.mindroom.ai_run': run },
        1_700_000_004_000,
        'io.mindroom.scheduled.run'
      ),
    ]);
    room.getUnfilteredTimelineSet().addLiveEvent(audit, { addToState: false });
    expect(summarizeThreadUsage(room, '$root')).toMatchObject({
      totalCostUsd: 2.15,
      totalTokens: 480_000,
      models: ['Reply model', 'Audit model'],
      context: { percentage: 64 },
      costComplete: false,
      tokensComplete: false,
    });
  });

  it('keeps audit totals partial until a loaded encrypted reply is readable', async () => {
    const { room, thread } = await createFixture([
      makeEvent(
        '$encrypted',
        AGENT,
        { algorithm: 'm.megolm.v1.aes-sha2', ciphertext: 'cipher' },
        1_700_000_002_000,
        EventType.RoomMessageEncrypted
      ),
    ]);
    completeReferences([
      silentAudit('$audit', AGENT, {
        version: 1,
        cost: { usd: '0.73' },
        usage: { input_tokens: 54_000, output_tokens: 6_000 },
      }),
    ]);
    const reply = thread.findEventById('$encrypted')!;
    const summary = () => summarizeThreadUsage(room, '$root');
    const partial = {
      totalCostUsd: 0.73,
      totalTokens: 60_000,
      costComplete: false,
      tokensComplete: false,
    };
    expect(summary()).toMatchObject(partial);

    await reply.attemptDecryption({
      decryptEvent: async () => {
        throw new DecryptionError(
          DecryptionFailureCode.MEGOLM_UNKNOWN_INBOUND_SESSION_ID,
          'No key'
        );
      },
    } as never);
    expect(reply.isDecryptionFailure()).toBe(true);
    expect(summary()).toMatchObject(partial);

    await reply.attemptDecryption({
      decryptEvent: async () => ({
        clearEvent: {
          type: EventType.RoomMessage,
          content: {
            msgtype: 'm.text',
            body: 'Reply',
            'io.mindroom.ai_run': {
              version: 1,
              cost: { usd: '1.42' },
              usage: { input_tokens: 420_000 },
            },
          },
        },
      }),
    } as never);
    expect(summary()).toMatchObject({
      totalCostUsd: 2.15,
      totalTokens: 480_000,
      costComplete: true,
      tokensComplete: true,
    });
  });

  it.each([false, true])(
    'counts workflow spend separately and honors the reply cost_unknown flag (%s)',
    async (costUnknown) => {
      const { room } = await createFixture([
        makeEvent('$reply', AGENT, {
          'io.mindroom.ai_run': {
            version: 1,
            status: 'completed',
            cost: { workflows_usd: '0.10' },
            usage: { input_tokens: 0, uncached_input_tokens: 0, duration: 7 },
            cost_unknown: costUnknown,
          },
        }),
      ]);
      completeReferences([
        silentAudit('$audit', AGENT, {
          version: 1,
          cost: { usd: '0.73', subagents_usd: '0.02', workflows_usd: '0.15' },
        }),
      ]);
      expect(summarizeThreadUsage(room, '$root')).toMatchObject({
        totalCostUsd: 1,
        subagentsCostUsd: 0.02,
        pricedReplyCount: 2,
        costComplete: !costUnknown,
      });
    }
  );

  it.each([
    {
      name: 'nonbillable-only report',
      usage: {
        reasoning_tokens: 120,
        total_tokens: 120,
        audio_input_tokens: 4,
        audio_output_tokens: 3,
        audio_total_tokens: 7,
        uncached_input_tokens: 0,
      },
      costComplete: true,
    },
    { name: 'cache-write report', usage: { cache_write_tokens: 3 }, costComplete: false },
    {
      name: 'legacy approval continuation',
      usage: { input_tokens: 25, output_tokens: 3 },
      costComplete: false,
    },
  ])(
    'infers own pricing from a $name independently of a child receipt',
    async ({ usage, costComplete }) => {
      completeReferences();
      const { room } = await createFixture([
        makeEvent('$priced', AGENT, {
          'io.mindroom.ai_run': { version: 1, cost: { usd: '0.25' } },
        }),
        makeEvent('$reply', AGENT, {
          'io.mindroom.ai_run': {
            version: 1,
            status: 'completed',
            model: { id: 'synthetic' },
            cost: { subagents_usd: '1' },
            usage,
          },
        }),
      ]);
      expect(summarizeThreadUsage(room, '$root')).toMatchObject({
        totalCostUsd: 1.25,
        subagentsCostUsd: 1,
        costComplete,
        tokensComplete: true,
      });
    }
  );

  it.each([
    { flag: false, cost: { subagents_usd: '0.25' }, costComplete: true },
    { flag: true, cost: { usd: '0', subagents_usd: '0.25' }, costComplete: false },
  ])(
    'gives explicit cost_unknown=$flag precedence over fallback and own price',
    async ({ flag, cost, costComplete }) => {
      completeReferences();
      const { room } = await createFixture([
        makeEvent('$reply', AGENT, {
          'io.mindroom.ai_run': { version: 1, status: 'error', cost_unknown: flag, cost },
          'io.mindroom.stream_status': 'interrupted',
        }),
      ]);
      expect(summarizeThreadUsage(room, '$root')).toMatchObject({
        totalCostUsd: 0.25,
        costComplete,
        tokensComplete: true,
      });
    }
  );

  it('preserves native model and context order in the presence of an ignored silent run', async () => {
    const reply = (name: string, ts: number, input: number) =>
      makeEvent(
        `$${name}`,
        AGENT,
        {
          'io.mindroom.ai_run': {
            version: 1,
            model: { display_name: name },
            context: { input_tokens: input, window_tokens: 100 },
          },
        },
        ts
      );
    const { room, thread } = await createFixture([
      reply('First', 1_700_000_002_000, 40),
      reply('Last', 1_700_000_003_000, 60),
    ]);
    // Skew the timestamps without changing the native timeline order.
    vi.spyOn(thread.findEventById('$Last')!, 'getTs').mockReturnValue(1_700_000_001_000);
    const ignored = '@mindroom_audit:example.org';
    const isIgnored = (id: string) => id === ignored;
    completeReferences();
    const before = summarizeThreadUsage(room, '$root', isIgnored);
    expect(before).toMatchObject({ models: ['Last', 'First'], context: { percentage: 60 } });
    completeReferences([silentAudit('$ignored', ignored, { version: 1 })]);
    expect(summarizeThreadUsage(room, '$root', isIgnored)).toEqual(before);
  });

  it.each([
    ['zero counters', '0', { uncached_input_tokens: 0 }, 15, true],
    ['omitted zero output', '0', { uncached_input_tokens: 20 }, 35, true],
    [
      'aggregate input with cache reads',
      '0',
      { input_tokens: 20, cache_read_tokens: 15 },
      35,
      true,
    ],
    ['cache reads without a split', '0', { cache_read_tokens: 20, output_tokens: 5 }, 40, false],
    ['missing usage', '0', undefined, 15, false],
    ['timings only', '0', { duration: '1.5' }, 15, false],
    ['malformed output', '0', { input_tokens: 20, output_tokens: '5' }, 35, false],
    [
      'malformed cache reads',
      '0',
      { uncached_input_tokens: 20, output_tokens: 5, cache_read_tokens: '8' },
      40,
      false,
    ],
    ['missing primary cost', undefined, { uncached_input_tokens: 0, output_tokens: 5 }, 20, true],
  ])(
    'handles silent check usage with %s',
    async (_name, usd, usage, totalTokens, tokensComplete) => {
      const { room } = await createFixture([
        makeEvent('$reply', AGENT, {
          'io.mindroom.ai_run': {
            version: 1,
            cost: { usd: '0.1' },
            usage: { input_tokens: 10, output_tokens: 5 },
          },
        }),
      ]);
      completeReferences([
        silentAudit('$audit', AGENT, { version: 1, cost: { usd, subagents_usd: '0.02' }, usage }),
      ]);
      expect(summarizeThreadUsage(room, '$root')).toMatchObject({
        totalTokens,
        costComplete: usd !== undefined,
        tokensComplete,
      });
    }
  );

  const setCustomAgentRoster = (
    room: Room,
    {
      sender = CUSTOM_AGENT,
      router = ROUTER,
      routerLevel = 50,
      listed = true,
      membership,
    }: {
      sender?: string;
      router?: string;
      routerLevel?: number;
      listed?: boolean;
      membership?: string;
    } = {}
  ) => {
    const state = (
      type: string,
      sender: string,
      content: Record<string, unknown>,
      state_key = ''
    ) => new MatrixEvent({ type, sender, content, state_key, room_id: room.roomId });
    room.currentState.setStateEvents([
      state(EventType.RoomCreate, VIEWER, { creator: VIEWER, room_version: '11' }),
      state(EventType.RoomPowerLevels, VIEWER, {
        users: { [router]: routerLevel },
        state_default: 50,
      }),
      state('io.mindroom.router', router, { user_id: router }),
      state(
        'io.mindroom.accounts',
        router,
        { accounts: listed ? [router, sender] : [router] },
        router
      ),
      ...(membership ? [state(EventType.RoomMember, sender, { membership }, sender)] : []),
    ]);
  };

  it.each([
    { name: 'joined agent on the anchored roster', membership: 'join', trusted: true },
    { name: 'agent on the anchored roster with membership unloaded', trusted: true },
    { name: 'router without a recognized identity', router: '@router:example.org' },
    { name: 'router without the power to bind itself', routerLevel: 0 },
    { name: 'agent missing from the roster', listed: false },
    { name: 'listed agent on a foreign homeserver', sender: '@release_helper:other.example' },
    { name: 'listed agent who left the room', membership: 'leave' },
  ])('checks custom agent trust: $name', async (roster) => {
    const { sender = CUSTOM_AGENT, trusted = false } = roster;
    const { room } = await createFixture([
      makeEvent('$custom', sender, {
        'io.mindroom.ai_run': { version: 1, cost: { usd: '0.27' } },
      }),
    ]);
    setCustomAgentRoster(room, roster);

    expect(threadHasUsage(room, '$root')).toBe(trusted);
    const summary = summarizeThreadUsage(room, '$root');
    if (trusted) expect(summary?.totalCostUsd).toBe(0.27);
    else expect(summary).toBeUndefined();
  });

  it('keeps roster-trusted usage from a roomless bundled edit', async () => {
    const { room, thread } = await createFixture([makeEvent('$custom', CUSTOM_AGENT, {})]);
    setCustomAgentRoster(room, { membership: 'join' });
    const edit = makeEdit(
      '$final',
      '$custom',
      CUSTOM_AGENT,
      { 'io.mindroom.ai_run': { version: 1, cost: { usd: '0.27' } } },
      1_700_000_001_000
    ).event;
    delete edit.room_id;
    // Only unsigned contains the final metadata; the SDK has not applied the edit.
    const reply = thread.findEventById('$custom')!;
    reply.setUnsigned({ 'm.relations': { 'm.replace': edit } });
    expect(reply.replacingEvent()).toBeNull();

    const getContent = MatrixEvent.prototype.getContent;
    // The host guard isn't exported by the SDK. Model its stripping of metadata when the
    // bundle has no room context, while keeping its edited text and relation readable.
    vi.spyOn(MatrixEvent.prototype, 'getContent').mockImplementation(function (this: MatrixEvent) {
      const content = getContent.call(this);
      return this.getId() === '$final' && this.getRoomId() !== room.roomId
        ? { ...content, 'm.new_content': { msgtype: 'm.text', body: '$final' } }
        : content;
    });

    expect(summarizeThreadUsage(room, '$root')?.totalCostUsd).toBe(0.27);
    expect(threadHasUsage(room, '$root')).toBe(true);
  });

  it('sums micro-dollars + subagents, token breakdown, model recency, and latest clamped context', async () => {
    completeReferences();
    const { room } = await createFixture([
      makeEvent('$r1', AGENT, {
        'io.mindroom.ai_run': {
          version: 1,
          status: 'completed',
          model: { id: 'anthropic/claude-sonnet-5.5', display_name: ' Sonnet 5.5 ' },
          cost: { usd: '0.1', subagents_usd: '0.25' },
          usage: {
            cache_read_tokens: 100_000,
            uncached_input_tokens: 30_000,
            cache_write_tokens: 20_000,
            output_tokens: 10_000,
          },
          context: { input_tokens: 80_000, window_tokens: 200_000 },
        },
      }),
      makeEvent('$r2', AGENT, {
        'io.mindroom.ai_run': {
          version: 1,
          status: 'completed',
          model: { config: 'default', provider: 'openai', id: 'gpt-6.2-astra' },
          cost: { usd: 0.2, subagents_usd: '0.09' },
          usage: {
            cache_read_tokens: 50_000,
            uncached_input_tokens: 15_000,
            output_tokens: 5_000,
          },
          context: {
            input_tokens: 220_000,
            window_tokens: 200_000,
            cache_read_input_tokens: 250_000,
          },
        },
      }),
      makeEvent('$r3', AGENT, {
        'io.mindroom.ai_run': {
          version: 1,
          status: 'completed',
          model: { config: 'fast_local' },
          usage: { input_tokens: 4_000, output_tokens: 1_000 },
        },
      }),
      makeEvent('$r4', AGENT, {
        'io.mindroom.ai_run': {
          version: 1,
          status: 'completed',
          model: { display_name: 'Sonnet 5.5' },
        },
      }),
    ]);

    const summary = summarizeThreadUsage(room, '$root');
    expect(summary).toBeDefined();
    expect(summary?.totalCostUsd).toBe(0.64);
    expect(summary?.subagentsCostUsd).toBe(0.34);
    expect(summary?.pricedReplyCount).toBe(2);
    expect(summary?.tokenCounts).toEqual({
      cacheRead: 150_000,
      cacheWrite: 20_000,
      notCached: 10_000,
      newInput: 15_000,
      input: 4_000,
      output: 16_000,
    });
    expect(summary?.totalTokens).toBe(215_000);
    expect(summary?.tokenReplyCount).toBe(3);
    // Most recently used first, deduplicated: Sonnet 5.5 was reused in $r4.
    expect(summary?.models).toEqual(['Sonnet 5.5', 'Fast Local', 'GPT-6.2-astra']);
    // Context from latest reply that carried valid context ($r2), clamped cleanly.
    expect(summary?.context).toEqual({
      inputTokens: 220_000,
      windowTokens: 200_000,
      percentage: 100,
      cacheReadTokens: 220_000,
    });
    expect(summary?.costComplete).toBe(false);
    expect(summary?.tokensComplete).toBe(true);
    expect(threadHasUsage(room, '$root')).toBe(true);
  });

  it.each(['cancelled', 'error', 'interrupted'])(
    'marks costComplete false when a %s reply lacks cost.usd',
    async (status) => {
      completeReferences();
      const { room } = await createFixture([
        makeEvent('$r1', AGENT, {
          'io.mindroom.ai_run': { version: 1, status: 'completed', cost: { usd: '0.08' } },
        }),
        makeEvent('$r2', AGENT, {
          'io.mindroom.ai_run': { version: 1, status, cost: { subagents_usd: '0.02' } },
        }),
      ]);
      const summary = summarizeThreadUsage(room, '$root');
      expect(summary?.totalCostUsd).toBe(0.1);
      expect(summary?.tokensComplete).toBe(true);
      expect(summary?.costComplete).toBe(false);
    }
  );

  it('checks both aiRun.status and streamStatus against unknown-cost endings when contradictory', async () => {
    completeReferences();
    const { room } = await createFixture([
      makeEvent('$r1', AGENT, {
        'io.mindroom.ai_run': { version: 1, status: 'completed', cost: { usd: '0.12' } },
      }),
      makeEvent('$r2', AGENT, {
        'io.mindroom.ai_run': { version: 1, status: 'completed' },
        'io.mindroom.stream_status': 'interrupted',
      }),
    ]);
    const summary = summarizeThreadUsage(room, '$root');
    expect(summary?.totalCostUsd).toBe(0.12);
    expect(summary?.tokensComplete).toBe(true);
    expect(summary?.costComplete).toBe(false);

    const { room: room2 } = await createFixture([
      makeEvent('$r3', AGENT, {
        'io.mindroom.ai_run': { version: 1, status: 'completed', cost: { usd: '0.12' } },
      }),
      makeEvent('$r4', AGENT, {
        'io.mindroom.ai_run': { version: 1, status: 'cancelled' },
        'io.mindroom.stream_status': 'completed',
      }),
    ]);
    expect(summarizeThreadUsage(room2, '$root')?.costComplete).toBe(false);
  });

  it('walks linked older timelines and tracks partial vs complete history flags', async () => {
    completeReferences();
    const { room, thread, root } = await createFixture(
      [
        makeEvent('$new', AGENT, {
          'io.mindroom.ai_run': {
            version: 1,
            status: 'completed',
            cost: { usd: '0.50' },
            usage: { input_tokens: 10_000, output_tokens: 2_000 },
          },
        }),
      ],
      { fetched: false }
    );
    expect(summarizeThreadUsage(room, '$root')?.tokensComplete).toBe(false);

    thread.initialEventsFetched = true;
    const ts = thread.getUnfilteredTimelineSet();
    const live = ts.getLiveTimeline();
    const older = ts.addTimeline();
    const oldReply = inThread(
      makeEvent('$old', AGENT, {
        'io.mindroom.ai_run': {
          version: 1,
          status: 'completed',
          cost: { usd: '0.25' },
          usage: { input_tokens: 30_000, output_tokens: 6_000 },
        },
      })
    );
    ts.addEventToTimeline(root, older, { toStartOfTimeline: false, addToState: false });
    ts.addEventToTimeline(oldReply, older, { toStartOfTimeline: false, addToState: false });
    older.setPaginationToken('prev-page', Direction.Backward);
    older.setNeighbouringTimeline(live, Direction.Forward);
    live.setNeighbouringTimeline(older, Direction.Backward);

    const partial = summarizeThreadUsage(room, '$root');
    expect(partial?.totalCostUsd).toBe(0.75);
    expect(partial?.totalTokens).toBe(48_000);
    expect(partial?.costComplete).toBe(false);
    expect(partial?.tokensComplete).toBe(false);

    older.setPaginationToken(null, Direction.Backward);
    const complete = summarizeThreadUsage(room, '$root');
    expect(complete?.costComplete).toBe(true);
    expect(complete?.tokensComplete).toBe(true);
  });

  it('resolves latest readable same-sender m.replace edits with edit-only borrowing', async () => {
    const original = makeEvent(
      '$r1',
      AGENT,
      { 'io.mindroom.ai_run': { version: 1, status: 'completed', cost: { usd: '0.01' } } },
      1_000
    );
    const original2 = makeEvent(
      '$r2',
      AGENT,
      { 'io.mindroom.ai_run': { version: 1, status: 'completed', cost: { usd: '0.04' } } },
      1_500
    );
    const original3 = makeEvent(
      '$r3',
      AGENT,
      { 'io.mindroom.ai_run': { version: 1, status: 'completed', cost: { usd: '0.05' } } },
      1_600
    );
    const { room, thread } = await createFixture([original, original2, original3]);

    const olderAiEdit = makeEdit(
      '$e1',
      '$r1',
      AGENT,
      { body: 'final answer' },
      2_000,
      // Top-level io.mindroom.ai_run fallback when m.new_content omits it.
      {
        'io.mindroom.ai_run': {
          version: 1,
          status: 'completed',
          cost: { usd: '0.40' },
          model: { display_name: 'Opus 5.5' },
        },
      }
    );
    const newerTextOnlyEdit = makeEdit('$e2', '$r1', AGENT, { body: 'typo fix' }, 3_000);
    const spoofedEdit = makeEdit(
      '$e3',
      '$r1',
      VIEWER,
      { 'io.mindroom.ai_run': { version: 1, status: 'completed', cost: { usd: '99.00' } } },
      4_000
    );
    const redactedEdit = makeEdit(
      '$e4',
      '$r1',
      AGENT,
      { 'io.mindroom.ai_run': { version: 1, status: 'completed', cost: { usd: '77.00' } } },
      5_000
    );
    redactedEdit.makeRedacted(
      new MatrixEvent({
        type: EventType.RoomRedaction,
        event_id: '$red2',
        sender: AGENT,
        content: {},
      }),
      room
    );
    const rel = thread.timelineSet.relations;
    [olderAiEdit, newerTextOnlyEdit, spoofedEdit, redactedEdit].forEach((ev) =>
      rel.aggregateChildEvent(ev)
    );

    // For $r2, a readable same-sender text-only edit does NOT borrow ai_run from the original pre-edit message.
    const r2InThread = thread.findEventById('$r2')!;
    r2InThread.makeReplaced(makeEdit('$e5', '$r2', AGENT, { body: 'edited r2' }, 3_500));

    // For $r3, an undecryptable edit leaves no readable edits -> falls back to original pre-edit content.
    const r3InThread = thread.findEventById('$r3')!;
    const undecryptable = new MatrixEvent({
      type: EventType.RoomMessageEncrypted,
      event_id: '$e6',
      room_id: ROOM_ID,
      sender: AGENT,
      origin_server_ts: 3_600,
      content: {
        ciphertext: 'bad',
        'm.relates_to': { rel_type: RelationType.Replace, event_id: '$r3' },
      },
    });
    r3InThread.makeReplaced(undecryptable);

    const summary = summarizeThreadUsage(room, '$root');
    expect(summary?.totalCostUsd).toBe(0.45);
    expect(summary?.pricedReplyCount).toBe(2);
    expect(summary?.models).toEqual(['Opus 5.5']);
  });

  it('resolves bundled unsigned m.replace edits over stale SDK edits and enforces sender + ts checks', async () => {
    const target = makeEvent('$r1', AGENT, { body: 'Thinking...' }, 1_000);
    const spoofedTarget = makeEvent(
      '$r2',
      AGENT,
      { 'io.mindroom.ai_run': { version: 1, status: 'completed', cost: { usd: '0.10' } } },
      1_100
    );
    const missingTsTarget = makeEvent(
      '$r3',
      AGENT,
      { 'io.mindroom.ai_run': { version: 1, status: 'completed', cost: { usd: '0.05' } } },
      1_200
    );
    const { room, thread } = await createFixture([target, spoofedTarget, missingTsTarget]);

    // Stale SDK edit (ts 2_000) beaten by newer bundled replacement (ts 4_000).
    const r1 = thread.findEventById('$r1')!;
    r1.makeReplaced(
      makeEdit(
        '$sdk-stale',
        '$r1',
        AGENT,
        {
          'io.mindroom.ai_run': {
            version: 1,
            status: 'completed',
            cost: { usd: '0.11' },
            model: { display_name: 'Stale' },
          },
        },
        2_000
      )
    );
    r1.event.unsigned = {
      'm.relations': {
        'm.replace': {
          type: EventType.RoomMessage,
          event_id: '$bundled-latest',
          room_id: ROOM_ID,
          sender: AGENT,
          origin_server_ts: 4_000,
          content: {
            msgtype: 'm.text',
            body: '* final',
            'm.new_content': {
              msgtype: 'm.text',
              body: 'final',
              'io.mindroom.ai_run': {
                version: 1,
                status: 'completed',
                cost: { usd: '0.60' },
                model: { display_name: 'Opus 5.5' },
              },
            },
            'm.relates_to': { rel_type: RelationType.Replace, event_id: '$r1' },
          },
        },
      },
    };

    // Sender-mismatched bundled edit on $r2 must be rejected.
    const r2 = thread.findEventById('$r2')!;
    r2.event.unsigned = {
      'm.relations': {
        'm.replace': {
          type: EventType.RoomMessage,
          event_id: '$spoof-bundled',
          room_id: ROOM_ID,
          sender: VIEWER,
          origin_server_ts: 5_000,
          content: {
            msgtype: 'm.text',
            body: '* spoof',
            'm.new_content': {
              msgtype: 'm.text',
              body: 'spoof',
              'io.mindroom.ai_run': { version: 1, status: 'completed', cost: { usd: '99.00' } },
            },
            'm.relates_to': { rel_type: RelationType.Replace, event_id: '$r2' },
          },
        },
      },
    };

    // Bundled edit missing origin_server_ts on $r3 must be ignored.
    const r3 = thread.findEventById('$r3')!;
    r3.event.unsigned = {
      'm.relations': {
        'm.replace': {
          type: EventType.RoomMessage,
          event_id: '$no-ts-bundled',
          room_id: ROOM_ID,
          sender: AGENT,
          content: {
            msgtype: 'm.text',
            body: '* no ts',
            'm.new_content': {
              msgtype: 'm.text',
              body: 'no ts',
              'io.mindroom.ai_run': { version: 1, status: 'completed', cost: { usd: '88.00' } },
            },
            'm.relates_to': { rel_type: RelationType.Replace, event_id: '$r3' },
          },
        },
      },
    };

    const summary = summarizeThreadUsage(room, '$root');
    expect(summary?.totalCostUsd).toBe(0.75);
    expect(summary?.models).toEqual(['Opus 5.5']);
  });

  it('summarizes unopened threads from rootEvent and bundled replyToEvent as lower bounds', async () => {
    const client = createClient({ baseUrl: 'https://example.org', userId: VIEWER });
    vi.spyOn(client, 'supportsThreads').mockReturnValue(true);
    const room = new Room(ROOM_ID, client, VIEWER);
    client.store.storeRoom(room);

    const latestRaw = {
      type: EventType.RoomMessage,
      event_id: '$bundled_reply',
      room_id: ROOM_ID,
      sender: AGENT,
      origin_server_ts: 1_700_000_005_000,
      content: {
        msgtype: 'm.text',
        body: 'Latest agent reply',
        'm.relates_to': { rel_type: RelationType.Thread, event_id: '$unopened' },
        'io.mindroom.ai_run': {
          version: 1,
          status: 'completed',
          model: { display_name: 'Opus 5.5' },
          cost: { usd: '0.09', subagents_usd: '0.03' },
          usage: { cache_read_tokens: 30_000, uncached_input_tokens: 12_000, output_tokens: 6_000 },
          context: {
            input_tokens: 128_000,
            window_tokens: 200_000,
            cache_read_input_tokens: 96_000,
          },
        },
      },
    };
    const root = new MatrixEvent({
      type: EventType.RoomMessage,
      event_id: '$unopened',
      room_id: ROOM_ID,
      sender: VIEWER,
      origin_server_ts: 1_700_000_000_000,
      content: { msgtype: 'm.text', body: 'Start thread' },
      unsigned: {
        'm.relations': {
          'm.thread': { latest_event: latestRaw, count: 3, current_user_participated: true },
        },
      },
    });
    room.getUnfilteredTimelineSet().addLiveEvent(root, { addToState: false });
    const thread = room.createThread('$unopened', root, [], false);
    await vi.waitFor(() => expect(thread.replyToEvent?.getId()).toBe('$bundled_reply'));

    expect(thread.initialEventsFetched).toBe(false);
    expect(thread.events).toHaveLength(0);
    expect(threadHasUsage(room, '$unopened')).toBe(true);

    const summary = summarizeThreadUsage(room, '$unopened');
    expect(summary).toEqual({
      totalCostUsd: 0.12,
      subagentsCostUsd: 0.03,
      pricedReplyCount: 1,
      totalTokens: 48_000,
      tokenCounts: { cacheRead: 30_000, newInput: 12_000, output: 6_000 },
      tokenReplyCount: 1,
      models: ['Opus 5.5'],
      context: {
        inputTokens: 128_000,
        windowTokens: 200_000,
        percentage: 64,
        cacheReadTokens: 96_000,
      },
      costComplete: false,
      tokensComplete: false,
    });

    // Agent-authored rootEvent + bundled replyToEvent preserves chronological order (root first, latest reply last).
    const agentRoot = new MatrixEvent({
      type: EventType.RoomMessage,
      event_id: '$agent_root',
      room_id: ROOM_ID,
      sender: AGENT,
      origin_server_ts: 1_700_000_000_000,
      content: {
        msgtype: 'm.text',
        body: 'Agent root',
        'io.mindroom.ai_run': {
          version: 1,
          status: 'completed',
          model: { display_name: 'Sonnet 4.6' },
          cost: { usd: '0.05' },
          context: { input_tokens: 20_000, window_tokens: 200_000 },
        },
      },
      unsigned: {
        'm.relations': {
          'm.thread': {
            latest_event: {
              ...latestRaw,
              event_id: '$agent_latest',
              content: {
                ...latestRaw.content,
                'm.relates_to': { rel_type: RelationType.Thread, event_id: '$agent_root' },
              },
            },
            count: 2,
            current_user_participated: false,
          },
        },
      },
    });
    room.getUnfilteredTimelineSet().addLiveEvent(agentRoot, { addToState: false });
    const agentThread = room.createThread('$agent_root', agentRoot, [], false);
    await vi.waitFor(() => expect(agentThread.replyToEvent?.getId()).toBe('$agent_latest'));

    const both = summarizeThreadUsage(room, '$agent_root');
    expect(both?.totalCostUsd).toBe(0.17);
    expect(both?.models).toEqual(['Opus 5.5', 'Sonnet 4.6']);
    expect(both?.context?.percentage).toBe(64);
    expect(both?.costComplete).toBe(false);
    expect(both?.tokensComplete).toBe(false);
  });
});
