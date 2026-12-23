import type { ZodType } from 'zod';
import { config } from '../config.js';

export class AiUnavailable extends Error {}

/**
 * Asks Gemini for JSON that matches `schema`. We send a response schema so the
 * model is constrained, and still validate with zod, because "constrained"
 * isn't the same as "correct" (ids that don't exist, empty labels, etc.).
 *
 * Free tier limits are tight (a few requests a minute), so 429s get a short
 * backoff, then we give up and let the caller fall back to the local heuristics.
 */
export async function askJson<T>(opts: {
  system: string;
  prompt: string;
  responseSchema: object;
  validate: ZodType<T>;
}): Promise<T> {
  if (!config.geminiKey) throw new AiUnavailable('no GEMINI_API_KEY set');
  const body = {
    systemInstruction: { parts: [{ text: opts.system }] },
    contents: [{ role: 'user', parts: [{ text: opts.prompt }] }],
    // no temperature: newer Gemini models ignore it and later ones will reject it
    generationConfig: { responseMimeType: 'application/json', responseSchema: opts.responseSchema },
  };

  // Google retires models for new keys without warning: our first model,
  // gemini-2.5-flash, started answering 404 "no longer available to new users"
  // and every request quietly fell back to the offline heuristics. So we keep a
  // short list, stick with whichever model last worked, and move down the list
  // when a model is gone or not on this key's free tier.
  const order = [...new Set([workingModel, ...config.geminiModels].filter(Boolean))] as string[];
  let lastError = 'no model answered';
  for (const model of order) {
    try {
      const result = await callModel(model, body, opts.validate);
      if (workingModel !== model) console.log(`gemini: using ${model}`);
      workingModel = model;
      return result;
    } catch (err) {
      if (!(err instanceof ModelUnavailable)) throw err;
      lastError = err.message;
      console.warn(`gemini: ${model} unavailable (${err.message}), trying the next model`);
      if (workingModel === model) workingModel = null;
    }
  }
  throw new AiUnavailable(lastError);
}

let workingModel: string | null = null;

/** This model can't be used with this key (retired, unknown, or no free quota). */
class ModelUnavailable extends Error {}

async function callModel<T>(model: string, body: object, validate: ZodType<T>): Promise<T> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
  let lastError = 'unknown';
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': config.geminiKey! },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(45_000),
    }).catch((err: Error) => ({ ok: false, status: 0, text: async () => err.message }) as const);

    if (res.ok) {
      const data = (await (res as Response).json()) as GeminiResponse;
      const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
      try {
        const parsed = validate.safeParse(JSON.parse(text));
        if (parsed.success) return parsed.data;
        lastError = `bad shape: ${parsed.error.issues[0]?.message}`;
      } catch {
        lastError = 'not JSON';
      }
      continue;
    }

    // the body says why (bad key, unknown model, quota) without ever containing the key
    const detail = (await res.text()).replace(/\s+/g, ' ').slice(0, 300);
    if (res.status === 404 || res.status === 400 || res.status === 403 || /limit: 0|free_tier/i.test(detail)) {
      throw new ModelUnavailable(`${res.status}: ${detail}`);
    }
    // 429 (rate limit), 5xx and network errors: wait and retry the same model
    lastError = `gemini ${res.status}: ${detail}`;
    await sleep(2000 * (attempt + 1));
  }
  throw new AiUnavailable(lastError);
}

interface GeminiResponse {
  candidates?: { content?: { parts?: { text?: string }[] } }[];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
