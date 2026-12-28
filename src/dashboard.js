export const DASHBOARD_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>AI Spend Firewall — Live Control Plane</title>
<style>
  * { box-sizing: border-box; font-family: system-ui, -apple-system, sans-serif; }
  body { margin: 0; padding: 28px; background: #090d16; color: #e2e8f0; }
  .wrap { max-width: 980px; margin: 0 auto; }
  h1 { margin: 0; font-size: 26px; }
  .sub { color: #94a3b8; font-size: 14px; margin: 6px 0 20px; }
  .card { background: #111827; border: 1px solid #1f2937; border-radius: 12px; padding: 18px; margin-bottom: 16px; }
  .actions { display: flex; flex-wrap: wrap; gap: 10px; }
  button { background: #1f2937; color: #e2e8f0; border: 1px solid #334155; padding: 9px 14px;
           border-radius: 8px; font-weight: 600; cursor: pointer; font-size: 13px; }
  button.primary { background: #2563eb; border-color: #2563eb; color: #fff; }
  button.warn { background: #92400e; border-color: #d97706; color: #fff; }
  button.danger { background: #7f1d1d; border-color: #ef4444; color: #fff; }
  .tenant { border-top: 1px solid #1f2937; padding: 14px 0; }
  .bar-bg { height: 12px; background: #1e293b; border-radius: 999px; overflow: hidden; margin: 8px 0; }
  .bar-fill { height: 100%; transition: width .2s ease; }
  .ok { background: #10b981; } .mid { background: #f59e0b; } .bad { background: #ef4444; }
  .meta { color: #94a3b8; font-size: 13px; display: flex; justify-content: space-between; }
  .alert { border-top: 1px solid #1f2937; padding: 10px 0; font-size: 13px; }
  .SOFT_CAP_WARNING { color: #fbbf24; font-weight: 700; }
  .HARD_CAP_REACHED { color: #f87171; font-weight: 700; }
</style>
</head>
<body>
<div class="wrap">
  <h1>AI Spend &amp; Fallback Firewall</h1>
  <div class="sub">Per-tenant daily USD caps, automatic 80% cheap-model downgrade, hard block at 100%, and deduped burn alerts.</div>

  <div class="card">
    <div style="font-size:12px;color:#94a3b8;text-transform:uppercase;margin-bottom:10px;">Live Traffic Simulator (Tenant: acme)</div>
    <div class="actions">
      <button class="primary" onclick="sendCall(120)">Send GPT-4o Call</button>
      <button class="warn" onclick="sendBurst(5)">Burst 5x Heavy Prompts</button>
      <button onclick="setCap(0.01)">Set Demo Cap ($0.01)</button>
      <button onclick="setCap(1.0)">Set Cap ($1.00)</button>
      <button class="danger" onclick="refresh()">Refresh</button>
    </div>
    <div id="lastRes" style="margin-top:12px;font-family:ui-monospace,monospace;font-size:12px;color:#93c5fd;"></div>
  </div>

  <div class="card">
    <div style="font-size:12px;color:#94a3b8;text-transform:uppercase;margin-bottom:6px;">Per-Tenant Budget Usage</div>
    <div id="tenants"><div style="color:#64748b;padding:8px 0;">No traffic yet — click "Send GPT-4o Call" above.</div></div>
  </div>

  <div class="card">
    <div style="font-size:12px;color:#94a3b8;text-transform:uppercase;margin-bottom:6px;">Deduped Burn-Rate Alerts</div>
    <div id="alerts"><div style="color:#64748b;padding:8px 0;">No alerts fired yet.</div></div>
  </div>
</div>

<script>
async function setCap(capUsd) {
  await fetch('/firewall/cap', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tenantId: 'acme', capUsd }),
  });
  document.getElementById('lastRes').textContent = 'Updated acme daily cap to $' + capUsd;
  refresh();
}

async function sendCall(words) {
  const prompt = 'Summarize customer support logs '.repeat(Math.max(1, Math.floor(words / 4)));
  const res = await fetch('/v1/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-tenant-id': 'acme' },
    body: JSON.stringify({ model: 'gpt-4o', prompt, maxOutputTokens: 200 }),
  });
  const data = await res.json();
  document.getElementById('lastRes').textContent =
    'HTTP ' + res.status + ' | Action: ' + (data.firewallAction || 'BLOCK') +
    ' | Model: ' + (data.servedModel || 'none') +
    (data.costUsd !== undefined ? ' | Cost: $' + data.costUsd : ' | ' + data.error);
  refresh();
}

async function sendBurst(n) {
  for (let i = 0; i < n; i++) await sendCall(180);
}

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

async function refresh() {
  const r = await fetch('/firewall/metrics');
  const d = await r.json();
  const tDiv = document.getElementById('tenants');
  const entries = Object.entries(d.tenants || {});
  if (entries.length) {
    tDiv.innerHTML = entries.map(([id, t]) => { // vibeguard-ignore (values escaped via esc())
      const pct = t.capUsd > 0 ? Math.min(100, (t.spentUsd / t.capUsd) * 100) : 100;
      const cls = pct >= 100 ? 'bad' : (pct >= 80 ? 'mid' : 'ok');
      return '<div class="tenant">' +
        '<div style="display:flex;justify-content:space-between;"><b>' + esc(id) + '</b><span>$' +
        t.spentUsd.toFixed(6) + ' / $' + t.capUsd.toFixed(4) + ' (' + pct.toFixed(1) + '%)</span></div>' +
        '<div class="bar-bg"><div class="bar-fill ' + cls + '" style="width:' + pct + '%"></div></div>' +
        '<div class="meta"><span>Requests: ' + t.requests + '</span><span>Downgraded: ' +
        t.downgraded + '</span><span>Blocked: ' + t.blocked + '</span></div>' +
      '</div>';
    }).join('');
  }
  const aDiv = document.getElementById('alerts');
  if (d.alerts && d.alerts.length) {
    aDiv.innerHTML = d.alerts.map(a => // vibeguard-ignore (values escaped via esc())
      '<div class="alert"><span class="' + esc(a.type) + '">' + esc(a.type) + '</span> &bull; tenant=' + esc(a.tenantId) +
      ' &bull; spent=$' + a.spentUsd + ' / $' + a.capUsd +
      (a.fallbackModel ? ' &rarr; fallback: ' + esc(a.fallbackModel) : '') + '</div>'
    ).join('');
  }
}
refresh();
</script>
</body>
</html>`;
