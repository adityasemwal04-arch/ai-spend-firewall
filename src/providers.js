import { estimateTokens } from './pricing.js';

/**
 * Safe zero-cost mock caller used whenever no provider API key is configured.
 */
export async function mockCallModel({ model, prompt, maxOutputTokens }) {
  const inputTokens = estimateTokens(prompt);
  const outputTokens = Math.min(maxOutputTokens, Math.max(12, Math.ceil(inputTokens * 0.6)));
  return {
    model,
    text: `[${model}] Processed prompt (${inputTokens} in / ${outputTokens} out tokens).`,
    inputTokens,
    outputTokens,
  };
}

async function callOpenAI({ model, prompt, maxOutputTokens, apiKey }) {
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages: [{ role: 'user', content: prompt }],
      max_tokens: maxOutputTokens,
    }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) {
    throw new Error(`OpenAI HTTP ${res.status}`);
  }
  const data = await res.json();
  return {
    model,
    text: data.choices?.[0]?.message?.content || '',
    inputTokens: data.usage?.prompt_tokens ?? estimateTokens(prompt),
    outputTokens: data.usage?.completion_tokens ?? 0,
  };
}

async function callGemini({ model, prompt, maxOutputTokens, apiKey }) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { maxOutputTokens },
    }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) {
    throw new Error(`Gemini HTTP ${res.status}`);
  }
  const data = await res.json();
  const text = data.candidates?.[0]?.content?.parts?.[0]?.text || '';
  return {
    model,
    text,
    inputTokens: data.usageMetadata?.promptTokenCount ?? estimateTokens(prompt),
    outputTokens: data.usageMetadata?.candidatesTokenCount ?? estimateTokens(text),
  };
}

/**
 * Selects real OpenAI/Gemini fetch adapters when API keys exist in env,
 * otherwise cleanly stays in $0 mock mode for safe local demos.
 */
export function createProviderCaller(env = process.env) {
  return async function callModel({ model, prompt, maxOutputTokens }) {
    if (model.startsWith('gpt-') && env.OPENAI_API_KEY) {
      return callOpenAI({ model, prompt, maxOutputTokens, apiKey: env.OPENAI_API_KEY });
    }
    if (model.startsWith('gemini-') && env.GEMINI_API_KEY) {
      return callGemini({ model, prompt, maxOutputTokens, apiKey: env.GEMINI_API_KEY });
    }
    return mockCallModel({ model, prompt, maxOutputTokens });
  };
}
