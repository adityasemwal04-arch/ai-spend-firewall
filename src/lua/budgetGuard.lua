-- Atomic per-tenant daily USD spend guard (uses integer micro-dollars to avoid float drift).
-- KEYS[1]: budget hash key (e.g., budget:acme:2026-12-27)
-- ARGV[1]: cap_micro (hard daily cap in micro-USD; $1.00 = 1,000,000)
-- ARGV[2]: soft_cap_micro (typically 80% of hard cap)
-- ARGV[3]: est_primary_micro (worst-case cost of requested model)
-- ARGV[4]: est_fallback_micro (worst-case cost of cheaper fallback model; -1 if none)
-- ARGV[5]: has_fallback (1 or 0)
-- ARGV[6]: ttl_seconds (e.g., 172800 for 48h auto-cleanup)
--
-- Returns: { action_code, spent_micro, emit_alert_code }
--   action_code:     0 = ALLOW, 1 = DOWNGRADE, 2 = BLOCK
--   emit_alert_code: 0 = NONE,  1 = SOFT_CAP_WARNING, 2 = HARD_CAP_REACHED

local key = KEYS[1]
local cap_micro = tonumber(ARGV[1])
local soft_cap_micro = tonumber(ARGV[2])
local est_primary = tonumber(ARGV[3])
local est_fallback = tonumber(ARGV[4])
local has_fallback = tonumber(ARGV[5])
local ttl_seconds = tonumber(ARGV[6])

local vals = redis.call('HMGET', key, 'spent_micro', 'soft_alerted', 'hard_alerted', 'blocked', 'downgraded')
local spent = tonumber(vals[1]) or 0
local soft_alerted = tonumber(vals[2]) or 0
local hard_alerted = tonumber(vals[3]) or 0
local blocked = tonumber(vals[4]) or 0
local downgraded = tonumber(vals[5]) or 0

local action = 0
local emit_alert = 0

if spent + est_primary > cap_micro then
  if has_fallback == 1 and est_fallback >= 0 and (spent + est_fallback <= cap_micro) then
    action = 1
    downgraded = downgraded + 1
    if soft_alerted == 0 then
      soft_alerted = 1
      emit_alert = 1
    end
  else
    action = 2
    blocked = blocked + 1
    if hard_alerted == 0 then
      hard_alerted = 1
      emit_alert = 2
    end
  end
elseif spent + est_primary >= soft_cap_micro then
  if has_fallback == 1 then
    action = 1
    downgraded = downgraded + 1
  end
  if soft_alerted == 0 then
    soft_alerted = 1
    emit_alert = 1
  end
end

redis.call('HMSET', key,
  'spent_micro', spent,
  'soft_alerted', soft_alerted,
  'hard_alerted', hard_alerted,
  'blocked', blocked,
  'downgraded', downgraded
)
redis.call('EXPIRE', key, ttl_seconds)

return { action, spent, emit_alert }
