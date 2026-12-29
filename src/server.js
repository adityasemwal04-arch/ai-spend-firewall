import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { createAlertNotifier } from './alerts.js';
import { DailyBudgetLedger } from './budgetLedger.js';
import { DASHBOARD_HTML } from './dashboard.js';
import { FALLBACK_MODEL_MAP, calculateCostUsd, estimateTokens } from './pricing.js';
import { createProviderCaller } from './providers.js';

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1_000_000) {
        reject(new Error('Payload too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, payload, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  res.end(JSON.stringify(payload, null, 2));
}

export function createFirewallServer({
  ledger = new DailyBudgetLedger(),
  callModel = createProviderCaller(),
  notifyAlert = createAlertNotifier(),
} = {}) {
  const alerts = [];
  const origOnAlert = ledger.onAlert;
  ledger.onAlert = (evt) => {
    alerts.unshift({ ...evt, at: new Date().toISOString() });
    if (alerts.length > 50) alerts.pop();
    origOnAlert(evt);
    notifyAlert(evt).catch(() => {});
  };

  return http.createServer(async (req, res) => {
    const pathname = new URL(req.url || '/', 'http://localhost').pathname;

    if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(req.method === 'HEAD' ? undefined : DASHBOARD_HTML);
      return;
    }

    if (req.method === 'POST' && pathname === '/firewall/cap') {
      try {
        const body = await readJsonBody(req);
        const capUsd = Number(body.capUsd);
        if (!body.tenantId || Number.isNaN(capUsd) || capUsd <= 0) {
          return sendJson(res, 400, { error: 'Valid tenantId and positive capUsd required' });
        }
        ledger.setTenantCap(String(body.tenantId), capUsd);
        return sendJson(res, 200, { ok: true, tenantId: String(body.tenantId), capUsd });
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
    }

    if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/firewall/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(req.method === 'HEAD' ? undefined : JSON.stringify({ status: 'ok', service: 'ai-spend-firewall' }));
      return;
    }

    if (req.method === 'GET' && pathname === '/firewall/metrics') {
      return sendJson(res, 200, { tenants: ledger.snapshot(), alerts });
    }

    if (req.method === 'POST' && req.url === '/v1/chat') {
      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }

      const tenantId = (req.headers['x-tenant-id'] || 'default').toString().trim();
      const requestedModel = body.model || 'gpt-4o';
      const prompt = body.prompt || '';
      const maxOutputTokens = Number(body.maxOutputTokens) || 256;

      const estInputTokens = estimateTokens(prompt);
      let estimatedCost;
      let fallbackEstimatedCost = null;
      try {
        estimatedCost = calculateCostUsd(requestedModel, estInputTokens, maxOutputTokens);
        const fallbackModel = FALLBACK_MODEL_MAP[requestedModel];
        if (fallbackModel) {
          fallbackEstimatedCost = calculateCostUsd(fallbackModel, estInputTokens, maxOutputTokens);
        }
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }

      const decision = ledger.evaluateAsync
        ? await ledger.evaluateAsync(tenantId, requestedModel, estimatedCost, fallbackEstimatedCost)
        : ledger.evaluate(tenantId, requestedModel, estimatedCost, fallbackEstimatedCost);
      if (decision.action === 'BLOCK') {
        return sendJson(
          res,
          429,
          {
            error: 'Daily AI spend cap reached',
            tenantId,
            spentUsd: decision.spentUsd,
            capUsd: decision.capUsd,
          },
          { 'X-Firewall-Action': 'BLOCK', 'X-Firewall-Spent-USD': String(decision.spentUsd) }
        );
      }

      let activeModel = decision.model;
      let providerFallbackUsed = false;
      let result;

      try {
        result = await callModel({ model: activeModel, prompt, maxOutputTokens });
      } catch (primaryErr) {
        const backupModel = FALLBACK_MODEL_MAP[activeModel];
        if (!backupModel) {
          return sendJson(res, 502, { error: 'Upstream AI call failed', detail: primaryErr.message });
        }
        providerFallbackUsed = true;
        activeModel = backupModel;
        result = await callModel({ model: activeModel, prompt, maxOutputTokens });
      }

      const actualCost = calculateCostUsd(activeModel, result.inputTokens, result.outputTokens);
      if (ledger.recordSpendAsync) {
        await ledger.recordSpendAsync(tenantId, actualCost);
      } else {
        ledger.recordSpend(tenantId, actualCost);
      }

      return sendJson(
        res,
        200,
        {
          tenantId,
          requestedModel,
          servedModel: activeModel,
          firewallAction: providerFallbackUsed ? 'PROVIDER_FALLBACK' : decision.action,
          costUsd: actualCost,
          response: result.text,
        },
        {
          'X-Firewall-Action': providerFallbackUsed ? 'PROVIDER_FALLBACK' : decision.action,
          'X-Firewall-Model': activeModel,
          'X-Firewall-Cost-USD': String(actualCost),
        }
      );
    }

    return sendJson(res, 404, { error: 'Not found' });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const PORT = Number(process.env.PORT) || 8090;
  const HOST = process.env.HOST || '0.0.0.0';
  const server = createFirewallServer();
  server.listen(PORT, HOST, () => {
    console.log(`[AI Spend Firewall] Listening on http://${HOST}:${PORT}`);
  });
}
