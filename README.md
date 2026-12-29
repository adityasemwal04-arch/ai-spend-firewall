# AI Spend & Fallback Firewall

**Live Demo:** https://ai-spend-firewall.onrender.com/

Drop-in AI API proxy that stops runaway LLM bills with **per-tenant daily USD caps**, **automatic cheap-model downgrade at 80%**, **hard block at 100%**, **provider 429 fallback**, **atomic Redis Lua spend tracking**, and **free Telegram burn-rate alerts**.

## Features
- **Zero mandatory npm dependencies** (pure Node.js built-ins).
- **Integer micro-dollar accounting** (`$1.00 = 1,000,000` micro-USD) inside Redis Lua (`src/lua/budgetGuard.lua`) to eliminate floating-point drift and multi-replica race conditions.
- **Smart fallback-fit downgrading:** Automatically routes traffic from expensive models (`gpt-4o`, `gemini-2.5-pro`, `claude-sonnet`) to cheaper fallbacks (`gpt-4o-mini`, `gemini-2.5-flash`, `claude-haiku`) at 80% usage or when only the cheaper model fits inside the remaining daily budget.
- **Deduped burn-rate alerts:** Fires at most 1 `SOFT_CAP_WARNING` and 1 `HARD_CAP_REACHED` per tenant per day via Telegram Bot API (optional).
- **Built-in Live Control Plane UI:** Simulate traffic bursts and watch per-tenant budget bars, downgrades, blocks, and alerts in real time.
- **Safe `$0` mock mode:** Works out of the box without API keys; switches automatically to real OpenAI/Gemini REST calls when `OPENAI_API_KEY` or `GEMINI_API_KEY` are set.

## Run Locally
```bash
npm start
```
Open `http://localhost:8090`.

Run tests:
```bash
npm test
```

## Deploy with Docker (Render / Railway / Fly.io)
```bash
docker build -t ai-spend-firewall .
docker run -p 8090:8090 ai-spend-firewall
```

### Optional Environment Variables
See `.env.example`:
- `PORT` — HTTP port (default `8090`)
- `OPENAI_API_KEY` / `GEMINI_API_KEY` — enable real LLM upstream calls
- `TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID` — instant burn-rate alerts
- `REDIS_URL` — enable distributed atomic Lua budget tracking (falls back to in-memory ledger if unset)
