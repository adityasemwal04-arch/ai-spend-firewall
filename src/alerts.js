/**
 * Formats and optionally dispatches burn-rate alerts to Telegram Bot API.
 * Completely free forever (no Twilio trial restrictions).
 */
export function formatAlertMessage(evt) {
  const icon = evt.type === 'HARD_CAP_REACHED' ? 'BLOCKED' : 'WARNING';
  const lines = [
    `[AI Spend Firewall — ${icon}]`,
    `Event: ${evt.type}`,
    `Tenant: ${evt.tenantId}`,
    `Spent: $${evt.spentUsd} / $${evt.capUsd}`,
  ];
  if (evt.fallbackModel) {
    lines.push(`Fallback model: ${evt.fallbackModel}`);
  }
  return lines.join('\n');
}

export function createAlertNotifier(env = process.env, fetchImpl = fetch) {
  const token = env.TELEGRAM_BOT_TOKEN;
  const chatId = env.TELEGRAM_CHAT_ID;

  return async function notify(evt) {
    const text = formatAlertMessage(evt);
    if (!token || !chatId) {
      return { delivered: false, channel: 'console' };
    }
    try {
      const url = `https://api.telegram.org/bot${encodeURIComponent(token)}/sendMessage`;
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text }),
        signal: AbortSignal.timeout(8_000),
      });
      return { delivered: res.ok, channel: 'telegram', status: res.status };
    } catch (err) {
      console.warn('[AlertNotifier] Telegram send failed:', err.message);
      return { delivered: false, channel: 'telegram', error: err.message };
    }
  };
}
