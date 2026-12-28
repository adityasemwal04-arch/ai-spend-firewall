import test from 'node:test';
import assert from 'node:assert/strict';
import { createAlertNotifier, formatAlertMessage } from '../src/alerts.js';
import { DailyBudgetLedger } from '../src/budgetLedger.js';
import { calculateCostUsd, estimateTokens } from '../src/pricing.js';
import { RedisBudgetLedger } from '../src/redisLedger.js';
import { createFirewallServer } from '../src/server.js';

test('estimateTokens and calculateCostUsd compute expected spend', () => {
  assert.equal(estimateTokens('abcd1234'), 2);
  const cost = calculateCostUsd('gpt-4o', 1_000_000, 1_000_000);
  assert.equal(cost, 12.5);
});

test('ledger downgrades to cheaper fallback at 80% and blocks at 100% with deduped alerts', () => {
  const alerts = [];
  const ledger = new DailyBudgetLedger({
    defaultDailyCapUsd: 1.0,
    softCapRatio: 0.8,
    onAlert: (evt) => alerts.push(evt),
  });

  // Normal spend
  const first = ledger.evaluate('acme', 'gpt-4o', 0.2);
  assert.equal(first.action, 'ALLOW');
  assert.equal(first.model, 'gpt-4o');
  ledger.recordSpend('acme', 0.75);

  // Hits >= 80% soft cap -> downgrade to gpt-4o-mini + alert once
  const soft1 = ledger.evaluate('acme', 'gpt-4o', 0.1);
  assert.equal(soft1.action, 'DOWNGRADE');
  assert.equal(soft1.model, 'gpt-4o-mini');
  const soft2 = ledger.evaluate('acme', 'gpt-4o', 0.1);
  assert.equal(soft2.action, 'DOWNGRADE');
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].type, 'SOFT_CAP_WARNING');

  // Hits > 100% hard cap -> block + alert once
  const hard = ledger.evaluate('acme', 'gpt-4o', 0.3);
  assert.equal(hard.action, 'BLOCK');
  assert.equal(alerts.length, 2);
  assert.equal(alerts[1].type, 'HARD_CAP_REACHED');
});

test('proxy server falls back to cheaper model when primary provider throws 429', async () => {
  const calls = [];
  const server = createFirewallServer({
    callModel: async ({ model }) => {
      calls.push(model);
      if (model === 'gpt-4o') throw new Error('429 Too Many Requests');
      return { model, text: 'Fallback ok', inputTokens: 100, outputTokens: 50 };
    },
  });

  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();

  try {
    const res = await fetch(`http://127.0.0.1:${port}/v1/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-tenant-id': 'demo' },
      body: JSON.stringify({ model: 'gpt-4o', prompt: 'Hello world' }),
    });
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.firewallAction, 'PROVIDER_FALLBACK');
    assert.equal(body.servedModel, 'gpt-4o-mini');
    assert.deepEqual(calls, ['gpt-4o', 'gpt-4o-mini']);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('RedisBudgetLedger uses redis-lua when ready and emits deduped alert', async () => {
  const alerts = [];
  const fakeRedis = {
    isReady: true,
    evalCalls: 0,
    async eval() {
      this.evalCalls += 1;
      // [action=1 (DOWNGRADE), spent_micro=820000 ($0.82), alert=1 (SOFT_CAP_WARNING)]
      return [1, 820000, 1];
    },
    async hIncrBy() { return 1; },
    async expire() { return 1; },
  };
  const ledger = new RedisBudgetLedger({
    redisClient: fakeRedis,
    defaultDailyCapUsd: 1.0,
    onAlert: (evt) => alerts.push(evt),
  });

  const decision = await ledger.evaluateAsync('acme', 'gpt-4o', 0.1, 0.01);
  assert.equal(decision.action, 'DOWNGRADE');
  assert.equal(decision.model, 'gpt-4o-mini');
  assert.equal(decision.backend, 'redis-lua');
  assert.equal(fakeRedis.evalCalls, 1);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].type, 'SOFT_CAP_WARNING');
});

test('Telegram alert notifier formats message and dispatches via fetch', async () => {
  const sent = [];
  const notify = createAlertNotifier(
    { TELEGRAM_BOT_TOKEN: 'dummy-token', TELEGRAM_CHAT_ID: '12345' },
    async (url, opts) => {
      sent.push({ url, body: JSON.parse(opts.body) });
      return { ok: true, status: 200 };
    }
  );
  const evt = { type: 'HARD_CAP_REACHED', tenantId: 'acme', spentUsd: 1.0, capUsd: 1.0 };
  assert.match(formatAlertMessage(evt), /HARD_CAP_REACHED/);
  const res = await notify(evt);
  assert.equal(res.delivered, true);
  assert.equal(res.channel, 'telegram');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].body.chat_id, '12345');
});
