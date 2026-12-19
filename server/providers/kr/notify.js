/**
 * Push alerts to Discord and/or Telegram (free: a Discord channel webhook,
 * a Telegram bot), so something important reaches a phone without the app
 * being open.
 *
 * Settings (server-only, .env). Either channel, both, or neither:
 *   KR_DISCORD_WEBHOOK_URL  Discord channel → Integrations → Webhooks → Copy URL
 *   KR_TELEGRAM_BOT_TOKEN   from @BotFather
 *   KR_TELEGRAM_CHAT_ID     your chat id (send the bot a message, then read
 *                           https://api.telegram.org/bot<token>/getUpdates)
 * With neither set, send() does nothing and makes no network call.
 *
 * Check the setup from the repository root:
 *   node --env-file=.env server/providers/kr/notify.js "테스트 알림"
 */

import { pathToFileURL } from 'node:url';

const DISCORD_MAX = 2000;
const TELEGRAM_MAX = 4096;

function readChannels(env) {
  const discord = String(env.KR_DISCORD_WEBHOOK_URL || '').trim();
  const token = String(env.KR_TELEGRAM_BOT_TOKEN || '').trim();
  const chatId = String(env.KR_TELEGRAM_CHAT_ID || '').trim();
  return {
    // Only a real Discord webhook: the server must not POST alerts anywhere else.
    discord: /^https:\/\/(?:\w+\.)?discord(?:app)?\.com\/api\/webhooks\//.test(
      discord,
    )
      ? discord
      : '',
    telegram: token && chatId ? { token, chatId } : null,
  };
}

const clip = (text, max) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

/**
 * @param {object} [options]
 * @param {Record<string, string|undefined>} [options.env]
 * @param {typeof fetch} [options.fetchImpl]
 * @param {() => number} [options.now]
 * @param {number} [options.cooldownMs] The same `key` is sent at most once per cooldown.
 * @param {number} [options.maxPerHour] Cap on all alerts, so a flapping source can't flood the phone.
 */
export function createNotifier({
  env = process.env,
  fetchImpl = (...args) => fetch(...args),
  now = Date.now,
  cooldownMs = 30 * 60_000,
  maxPerHour = 20,
} = {}) {
  const lastSent = new Map();
  let recent = [];

  const configured = () => {
    const { discord, telegram } = readChannels(env);
    return Boolean(discord || telegram);
  };

  async function post(name, url, body) {
    try {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) console.warn(`[kr-notify] ${name}: HTTP ${res.status}`);
      return res.ok;
    } catch (error) {
      // Never log the URL or the error text: they can hold the webhook secret / bot token.
      console.warn(`[kr-notify] ${name}: ${error?.name || 'error'}`);
      return false;
    }
  }

  /**
   * @param {{key: string, text: string}} alert `key` names the event for
   *   de-duplication, e.g. `kr-lightning:gwangju`.
   * @returns {Promise<boolean>} true when at least one channel accepted it.
   */
  async function send({ key, text }) {
    const { discord, telegram } = readChannels(env);
    if (!discord && !telegram) return false;
    const t = now();
    if (t - (lastSent.get(key) ?? -Infinity) < cooldownMs) return false;
    recent = recent.filter((at) => t - at < 3_600_000);
    if (recent.length >= maxPerHour) return false;
    lastSent.set(key, t);
    recent.push(t);

    const message = `[God's Eye] ${text}`;
    const sends = [];
    if (discord) {
      sends.push(
        post('discord', discord, {
          content: clip(message, DISCORD_MAX),
          allowed_mentions: { parse: [] }, // data text must never ping @everyone
        }),
      );
    }
    if (telegram) {
      sends.push(
        post(
          'telegram',
          `https://api.telegram.org/bot${telegram.token}/sendMessage`,
          {
            chat_id: telegram.chatId,
            text: clip(message, TELEGRAM_MAX),
            link_preview_options: { is_disabled: true },
          },
        ),
      );
    }
    return (await Promise.all(sends)).some(Boolean);
  }

  return { configured, send };
}

/** One notifier for the whole server, so cooldowns and the hourly cap are shared by every layer. */
export const sharedNotifier = createNotifier();

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const text = process.argv.slice(2).join(' ') || '알림 테스트입니다.';
  if (!sharedNotifier.configured()) {
    console.error(
      '.env 에 KR_DISCORD_WEBHOOK_URL 또는 KR_TELEGRAM_BOT_TOKEN 과 KR_TELEGRAM_CHAT_ID 를 넣어 주세요.',
    );
    process.exit(1);
  }
  const ok = await sharedNotifier.send({ key: 'manual-test', text });
  console.log(ok ? '보냈습니다.' : '보내지 못했습니다. 위 경고를 확인하세요.');
  process.exit(ok ? 0 : 1);
}
