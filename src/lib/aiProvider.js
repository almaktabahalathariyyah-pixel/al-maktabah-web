/**
 * Unified Free-Tier AI Engine (Server-Only)
 *
 * Automatically routes requests through whichever free API keys are present
 * in `.env.local` / Vercel Environment Variables, with seamless failover when
 * a provider hits a rate limit (429) or transient error:
 *
 *   1. Google AI Studio (GEMINI_API_KEY)  — best Thai/Arabic quality & huge context
 *   2. Groq             (GROQ_API_KEY)    — ultra-fast permanent free fallback
 *   3. OpenRouter       (OPENROUTER_API_KEY) — optional multi-model `:free` fallback
 */

const GEMINI_MODELS = ['gemini-2.5-flash', 'gemini-2.0-flash'];
const GROQ_MODELS = ['openai/gpt-oss-120b', 'qwen/qwen3.8-27b', 'openai/gpt-oss-20b'];
const OPENROUTER_MODEL = 'openrouter/free';

export function hasAnyAiKey() {
  return Boolean(
    process.env.GEMINI_API_KEY?.trim() ||
    process.env.GROQ_API_KEY?.trim() ||
    process.env.OPENROUTER_API_KEY?.trim(),
  );
}

async function callGemini({ apiKey, model, system, prompt, expectJson, temperature }) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const body = {
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: {
      temperature,
      ...(expectJson ? { responseMimeType: 'application/json' } : {}),
    },
  };
  if (system) {
    body.systemInstruction = { parts: [{ text: system }] };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const msg = data?.error?.message || `HTTP ${res.status}`;
      throw new Error(`Gemini (${model}): ${msg}`);
    }
    const text =
      data?.candidates?.[0]?.content?.parts
        ?.map((p) => p?.text || '')
        .join('')
        .trim() || '';
    if (!text) throw new Error(`Gemini (${model}): empty response`);
    return { text, provider: `gemini:${model}` };
  } finally {
    clearTimeout(timer);
  }
}

async function callOpenAiCompat({ url, apiKey, model, system, prompt, expectJson, temperature, extraHeaders = {} }) {
  const messages = [];
  if (system) messages.push({ role: 'system', content: system });
  messages.push({ role: 'user', content: prompt });

  const body = {
    model,
    messages,
    temperature,
    ...(expectJson ? { response_format: { type: 'json_object' } } : {}),
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        ...extraHeaders,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const msg = data?.error?.message || `HTTP ${res.status}`;
      throw new Error(`${model}: ${msg}`);
    }
    const text = data?.choices?.[0]?.message?.content?.trim() || '';
    if (!text) throw new Error(`${model}: empty response`);
    return { text, provider: model };
  } finally {
    clearTimeout(timer);
  }
}

/** Extracts a JSON object/array even if a model wraps it in markdown fences. */
function parseLooseJson(raw) {
  const trimmed = String(raw ?? '').trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  try {
    return JSON.parse(candidate);
  } catch {
    const firstObj = candidate.indexOf('{');
    const lastObj = candidate.lastIndexOf('}');
    if (firstObj !== -1 && lastObj > firstObj) {
      return JSON.parse(candidate.slice(firstObj, lastObj + 1));
    }
    throw new Error('AI ตอบกลับไม่เป็นรูปแบบ JSON ที่ถูกต้อง');
  }
}

async function runWithFailover({ system, prompt, expectJson = false, temperature = 0.4 }) {
  const geminiKey = process.env.GEMINI_API_KEY?.trim();
  const groqKey = process.env.GROQ_API_KEY?.trim();
  const openRouterKey = process.env.OPENROUTER_API_KEY?.trim();

  if (!geminiKey && !groqKey && !openRouterKey) {
    const err = new Error(
      'ยังไม่ได้ตั้งค่า AI API Key — กรุณาใส่ GEMINI_API_KEY (ฟรีที่ aistudio.google.com/apikey) หรือ GROQ_API_KEY (ฟรีที่ console.groq.com/keys) ในไฟล์ .env.local',
    );
    err.status = 503;
    throw err;
  }

  const attempts = [];
  if (geminiKey) {
    for (const model of GEMINI_MODELS) {
      attempts.push(() =>
        callGemini({ apiKey: geminiKey, model, system, prompt, expectJson, temperature }),
      );
    }
  }
  if (groqKey) {
    for (const model of GROQ_MODELS) {
      attempts.push(() =>
        callOpenAiCompat({
          url: 'https://api.groq.com/openai/v1/chat/completions',
          apiKey: groqKey,
          model,
          system,
          prompt,
          expectJson,
          temperature,
        }),
      );
    }
  }
  if (openRouterKey) {
    attempts.push(() =>
      callOpenAiCompat({
        url: 'https://openrouter.ai/api/v1/chat/completions',
        apiKey: openRouterKey,
        model: OPENROUTER_MODEL,
        system,
        prompt,
        expectJson,
        temperature,
        extraHeaders: {
          'HTTP-Referer': 'https://al-maktabah.local',
          'X-Title': 'Al-Maktabah',
        },
      }),
    );
  }

  let lastErr = null;
  for (const run of attempts) {
    try {
      return await run();
    } catch (err) {
      lastErr = err;
      console.warn('AI provider attempt failed, trying next:', err?.message || err);
    }
  }

  const outErr = new Error(
    `เชื่อมต่อ AI ไม่สำเร็จชั่วคราว (${lastErr?.message || 'unknown'}) กรุณาลองใหม่อีกครั้ง`,
  );
  outErr.status = 502;
  throw outErr;
}

export async function callAiText({ system, prompt, temperature = 0.4 }) {
  return runWithFailover({ system, prompt, expectJson: false, temperature });
}

export async function callAiJson({ system, prompt, temperature = 0.3 }) {
  const { text, provider } = await runWithFailover({
    system,
    prompt,
    expectJson: true,
    temperature,
  });
  const data = parseLooseJson(text);
  return { data, provider };
}
