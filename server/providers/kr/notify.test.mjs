import assert from 'node:assert/strict';
import test from 'node:test';

import { createNotifier } from './notify.js';
import { createCachePoller } from './poller.js';

const WEBHOOK = 'https://discord.com/api/webhooks/1/secret';

function fakeFetch(status = 204) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    return { ok: status < 300, status };
  };
  return { calls, fetchImpl };
}

test('notify: nothing configured makes no call', async () => {
  const { calls, fetchImpl } = fakeFetch();
  const notifier = createNotifier({ env: {}, fetchImpl });
  assert.equal(notifier.configured(), false);
  assert.equal(await notifier.send({ key: 'a', text: 'x' }), false);
  assert.equal(calls.length, 0);
});

test('notify: sends to Discord and Telegram without pings', async () => {
  const { calls, fetchImpl } = fakeFetch();
  const notifier = createNotifier({
    env: {
      KR_DISCORD_WEBHOOK_URL: WEBHOOK,
      KR_TELEGRAM_BOT_TOKEN: '123:abc',
      KR_TELEGRAM_CHAT_ID: '42',
    },
    fetchImpl,
  });
  assert.equal(await notifier.send({ key: 'a', text: '@everyone 낙뢰' }), true);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, WEBHOOK);
  assert.equal(calls[0].body.content, "[God's Eye] @everyone 낙뢰");
  assert.deepEqual(calls[0].body.allowed_mentions, { parse: [] });
  assert.equal(calls[1].url, 'https://api.telegram.org/bot123:abc/sendMessage');
  assert.equal(calls[1].body.chat_id, '42');
});

test('notify: rejects a non-Discord webhook URL and clips long text', async () => {
  const { calls, fetchImpl } = fakeFetch();
  const bad = createNotifier({
    env: { KR_DISCORD_WEBHOOK_URL: 'https://evil.example/api/webhooks/1' },
    fetchImpl,
  });
  assert.equal(bad.configured(), false);
  const good = createNotifier({
    env: { KR_DISCORD_WEBHOOK_URL: WEBHOOK },
    fetchImpl,
  });
  await good.send({ key: 'a', text: 'x'.repeat(5000) });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.content.length, 2000);
});

test('notify: cooldown per key, hourly cap, failures return false', async () => {
  let t = 0;
  const { calls, fetchImpl } = fakeFetch();
  const notifier = createNotifier({
    env: { KR_DISCORD_WEBHOOK_URL: WEBHOOK },
    fetchImpl,
    now: () => t,
    cooldownMs: 1000,
    maxPerHour: 2,
  });
  assert.equal(await notifier.send({ key: 'a', text: '1' }), true);
  assert.equal(await notifier.send({ key: 'a', text: '2' }), false);
  t = 1000;
  assert.equal(await notifier.send({ key: 'a', text: '3' }), true);
  assert.equal(await notifier.send({ key: 'b', text: '4' }), false); // cap
  t = 3_600_000;
  assert.equal(await notifier.send({ key: 'b', text: '5' }), true);
  assert.equal(calls.length, 3);

  const broken = createNotifier({
    env: { KR_DISCORD_WEBHOOK_URL: WEBHOOK },
    fetchImpl: async () => {
      throw new TypeError('fetch failed ' + WEBHOOK);
    },
  });
  assert.equal(await broken.send({ key: 'a', text: 'x' }), false);
});

test('poller: alerts when a source starts failing and runs layer rules', async () => {
  const sent = [];
  const notifier = { configured: () => true, send: async (a) => sent.push(a) };
  let fail = false;
  const poller = createCachePoller({
    layer: 'kr-test',
    source: '테스트',
    fetchItems: async () => {
      if (fail) throw new Error('down');
      return [{ id: '1' }];
    },
    alerts: (entry, previous) =>
      entry.count > previous.count
        ? [{ key: 'kr-test:new', text: `새 항목 ${entry.count}` }]
        : [],
    notifier,
  });
  await poller.pollOnce();
  assert.deepEqual(sent, [{ key: 'kr-test:new', text: '새 항목 1' }]);
  fail = true;
  await poller.pollOnce();
  await poller.pollOnce(); // still failing: no second failure alert
  assert.equal(sent.length, 2);
  assert.equal(sent[1].key, 'kr-test:status:error');
  assert.match(sent[1].text, /테스트 수집 실패 \(error\)/);
});
