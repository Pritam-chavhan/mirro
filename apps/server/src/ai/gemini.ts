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

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${config.geminiModel}:generateContent`;
  const body = {
    systemInstruction: { parts: [{ text: opts.system }] },
    contents: [{ role: 'user', parts: [{ text: opts.prompt }] }],
    generationConfig: { temperature: 0.3, responseMimeType: 'application/json', responseSchema: opts.responseSchema },
  };

  let lastError = 'unknown';
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': config.geminiKey },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(45_000),
    }).catch((err: Error) => ({ ok: false, status: 0, text: async () => err.message }) as const);

    if (res.status === 429 || res.status >= 500 || res.status === 0) {
      lastError = `gemini ${res.status}`;
      await sleep(2000 * (attempt + 1));
      continue;
    }
    if (!res.ok) {
      // the body says why (bad key, unknown model, quota) without ever containing the key
      throw new AiUnavailable(`gemini ${res.status}: ${(await res.text()).replace(/\s+/g, ' ').slice(0, 300)}`);
    }

    const data = (await (res as Response).json()) as GeminiResponse;
    const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
    try {
      const parsed = opts.validate.safeParse(JSON.parse(text));
      if (parsed.success) return parsed.data;
      lastError = `bad shape: ${parsed.error.issues[0]?.message}`;
    } catch {
      lastError = 'not JSON';
    }
  }
  throw new AiUnavailable(lastError);
}

interface GeminiResponse {
  candidates?: { content?: { parts?: { text?: string }[] } }[];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
