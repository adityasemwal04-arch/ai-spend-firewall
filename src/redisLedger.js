import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DailyBudgetLedger } from './budgetLedger.js';
import { FALLBACK_MODEL_MAP } from './pricing.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const BUDGET_LUA_SCRIPT = fs.readFileSync(
  path.resolve(__dirname, './lua/budgetGuard.lua'),
  'utf8'
);

const MICRO = 1_000_000;
const TTL_48H = 172_800;

/**
 * Distributed budget ledger backed by Redis + atomic Lua scripting.
 * Automatically falls back to in-memory DailyBudgetLedger when Redis is unavailable.
 */
export class RedisBudgetLedger {
  constructor({
    redisClient = null,
    defaultDailyCapUsd = 1.0,
    softCapRatio = 0.8,
    onAlert = () => {},
    nowFn = () => new Date(),
  } = {}) {
    this.redis = redisClient;
    this.defaultDailyCapUsd = defaultDailyCapUsd;
    this.softCapRatio = softCapRatio;
    this.onAlert = onAlert;
    this.nowFn = nowFn;
    this.tenantCaps = new Map();
    this.fallback = new DailyBudgetLedger({ defaultDailyCapUsd, softCapRatio, onAlert, nowFn });
  }

  setTenantCap(tenantId, capUsd) {
    this.tenantCaps.set(tenantId, capUsd);
    this.fallback.setTenantCap(tenantId, capUsd);
  }

  isRedisReady() {
    return Boolean(this.redis && this.redis.isReady);
  }

  _dayKey() {
    return this.nowFn().toISOString().slice(0, 10);
  }

  _redisKey(tenantId) {
    return `budget:${tenantId}:${this._dayKey()}`;
  }

  async evaluateAsync(tenantId, requestedModel, estimatedCostUsd = 0, fallbackEstimatedCostUsd = null) {
    if (!this.isRedisReady()) {
      return this.fallback.evaluate(tenantId, requestedModel, estimatedCostUsd, fallbackEstimatedCostUsd);
    }

    const capUsd = this.tenantCaps.get(tenantId) ?? this.defaultDailyCapUsd;
    const capMicro = Math.round(capUsd * MICRO);
    const softMicro = Math.round(capUsd * this.softCapRatio * MICRO);
    const primaryMicro = Math.round(estimatedCostUsd * MICRO);
    const fallbackModel = FALLBACK_MODEL_MAP[requestedModel] || requestedModel;
    const hasFallback = fallbackModel !== requestedModel ? 1 : 0;
    const fallbackMicro =
      fallbackEstimatedCostUsd !== null ? Math.round(fallbackEstimatedCostUsd * MICRO) : -1;

    try {
      const [actionCode, spentMicro, alertCode] = await this.redis.eval(BUDGET_LUA_SCRIPT, {
        keys: [this._redisKey(tenantId)],
        arguments: [
          String(capMicro),
          String(softMicro),
          String(primaryMicro),
          String(fallbackMicro),
          String(hasFallback),
          String(TTL_48H),
        ],
      });

      const spentUsd = Number((Number(spentMicro) / MICRO).toFixed(6));
      if (Number(alertCode) === 1) {
        this.onAlert({
          type: 'SOFT_CAP_WARNING',
          tenantId,
          day: this._dayKey(),
          spentUsd,
          capUsd,
          fallbackModel,
        });
      } else if (Number(alertCode) === 2) {
        this.onAlert({
          type: 'HARD_CAP_REACHED',
          tenantId,
          day: this._dayKey(),
          spentUsd,
          capUsd,
        });
      }

      const code = Number(actionCode);
      return {
        action: code === 2 ? 'BLOCK' : code === 1 ? 'DOWNGRADE' : 'ALLOW',
        model: code === 1 ? fallbackModel : requestedModel,
        capUsd,
        spentUsd,
        remainingUsd: Number(Math.max(0, capUsd - spentUsd).toFixed(6)),
        backend: 'redis-lua',
      };
    } catch (err) {
      console.warn('[RedisBudgetLedger] eval failed, falling back to memory:', err.message);
      return this.fallback.evaluate(tenantId, requestedModel, estimatedCostUsd, fallbackEstimatedCostUsd);
    }
  }

  async recordSpendAsync(tenantId, actualCostUsd) {
    if (!this.isRedisReady()) {
      return this.fallback.recordSpend(tenantId, actualCostUsd);
    }
    const deltaMicro = Math.round(actualCostUsd * MICRO);
    const key = this._redisKey(tenantId);
    try {
      await this.redis.hIncrBy(key, 'spent_micro', deltaMicro);
      await this.redis.hIncrBy(key, 'requests', 1);
      await this.redis.expire(key, TTL_48H);
      return { backend: 'redis-lua' };
    } catch (err) {
      console.warn('[RedisBudgetLedger] recordSpend failed, falling back to memory:', err.message);
      return this.fallback.recordSpend(tenantId, actualCostUsd);
    }
  }

  snapshot() {
    return this.fallback.snapshot();
  }
}
