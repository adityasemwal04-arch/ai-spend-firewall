import { FALLBACK_MODEL_MAP } from './pricing.js';

/**
 * Tracks per-tenant daily USD spend with:
 * - Soft cap (default 80%): automatically downgrades to cheaper fallback model + fires 1 alert
 * - Hard cap (100%): blocks further calls cleanly so bills cannot explode overnight
 */
export class DailyBudgetLedger {
  constructor({
    defaultDailyCapUsd = 1.0,
    softCapRatio = 0.8,
    onAlert = () => {},
    nowFn = () => new Date(),
  } = {}) {
    this.defaultDailyCapUsd = defaultDailyCapUsd;
    this.softCapRatio = softCapRatio;
    this.onAlert = onAlert;
    this.nowFn = nowFn;
    this.tenants = new Map();
    this.tenantCaps = new Map();
  }

  setTenantCap(tenantId, capUsd) {
    this.tenantCaps.set(tenantId, capUsd);
  }

  _dayKey() {
    return this.nowFn().toISOString().slice(0, 10); // YYYY-MM-DD (UTC)
  }

  _getEntry(tenantId) {
    const today = this._dayKey();
    const existing = this.tenants.get(tenantId);
    if (!existing || existing.day !== today) {
      const fresh = {
        day: today,
        spentUsd: 0,
        requests: 0,
        blocked: 0,
        downgraded: 0,
        softAlertSent: false,
        hardAlertSent: false,
      };
      this.tenants.set(tenantId, fresh);
      return fresh;
    }
    return existing;
  }

  evaluate(tenantId, requestedModel, estimatedCostUsd = 0, fallbackEstimatedCostUsd = null) {
    const entry = this._getEntry(tenantId);
    const capUsd = this.tenantCaps.get(tenantId) ?? this.defaultDailyCapUsd;
    const ratio = capUsd > 0 ? (entry.spentUsd + estimatedCostUsd) / capUsd : 1;
    const fallbackModel = FALLBACK_MODEL_MAP[requestedModel] || requestedModel;
    const hasFallback = fallbackModel !== requestedModel;

    if (entry.spentUsd + estimatedCostUsd > capUsd) {
      // If the expensive model won't fit, downgrade to the cheaper fallback when it still fits.
      if (hasFallback && fallbackEstimatedCostUsd !== null && entry.spentUsd + fallbackEstimatedCostUsd <= capUsd) {
        entry.downgraded += 1;
        if (!entry.softAlertSent) {
          entry.softAlertSent = true;
          this.onAlert({
            type: 'SOFT_CAP_WARNING',
            tenantId,
            day: entry.day,
            spentUsd: Number(entry.spentUsd.toFixed(6)),
            capUsd,
            fallbackModel,
          });
        }
        return {
          action: 'DOWNGRADE',
          model: fallbackModel,
          capUsd,
          spentUsd: Number(entry.spentUsd.toFixed(6)),
          remainingUsd: Number(Math.max(0, capUsd - entry.spentUsd).toFixed(6)),
        };
      }

      entry.blocked += 1;
      if (!entry.hardAlertSent) {
        entry.hardAlertSent = true;
        this.onAlert({
          type: 'HARD_CAP_REACHED',
          tenantId,
          day: entry.day,
          spentUsd: Number(entry.spentUsd.toFixed(6)),
          capUsd,
        });
      }
      return {
        action: 'BLOCK',
        model: requestedModel,
        capUsd,
        spentUsd: Number(entry.spentUsd.toFixed(6)),
        remainingUsd: Number(Math.max(0, capUsd - entry.spentUsd).toFixed(6)),
      };
    }

    if (ratio >= this.softCapRatio) {
      if (hasFallback) entry.downgraded += 1;

      if (!entry.softAlertSent) {
        entry.softAlertSent = true;
        this.onAlert({
          type: 'SOFT_CAP_WARNING',
          tenantId,
          day: entry.day,
          spentUsd: Number(entry.spentUsd.toFixed(6)),
          capUsd,
          fallbackModel,
        });
      }

      return {
        action: hasFallback ? 'DOWNGRADE' : 'ALLOW',
        model: fallbackModel,
        capUsd,
        spentUsd: Number(entry.spentUsd.toFixed(6)),
        remainingUsd: Number(Math.max(0, capUsd - entry.spentUsd).toFixed(6)),
      };
    }

    return {
      action: 'ALLOW',
      model: requestedModel,
      capUsd,
      spentUsd: Number(entry.spentUsd.toFixed(6)),
      remainingUsd: Number(Math.max(0, capUsd - entry.spentUsd).toFixed(6)),
    };
  }

  recordSpend(tenantId, actualCostUsd) {
    const entry = this._getEntry(tenantId);
    entry.spentUsd = Number((entry.spentUsd + actualCostUsd).toFixed(6));
    entry.requests += 1;
    return entry;
  }

  snapshot() {
    const out = {};
    for (const [tenantId, entry] of this.tenants.entries()) {
      const capUsd = this.tenantCaps.get(tenantId) ?? this.defaultDailyCapUsd;
      out[tenantId] = { ...entry, capUsd };
    }
    return out;
  }
}
