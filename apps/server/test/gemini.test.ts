import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

// config is read when the module loads, so set the key and models first
process.env.GEMINI_API_KEY = 'test-key';
process.env.GEMINI_MODEL = 'model-a,model-b';
const { askJson } = await import('../src/ai/gemini.js');

const ask = () => askJson({ system: 's', prompt: 'p', responseSchema: {}, validate: z.object({ ok: z.boolean() }) });
const answer = (body: unknown) => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(body) }] } }] }));

describe('gemini rate limits', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('a rate-limited model steps aside and the next one answers', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      const model = url.includes('model-a') ? 'a' : 'b';
      calls.push(model);
      return model === 'a' ? new Response('quota exceeded', { status: 429 }) : answer({ ok: true });
    });

    expect(await ask()).toEqual({ ok: true });
    expect(calls).toEqual(['a', 'a', 'b']); // one retry on model a, then model b

    // model a is resting, so the next request goes straight to model b
    calls.length = 0;
    expect(await ask()).toEqual({ ok: true });
    expect(calls).toEqual(['b']);
  }, 15_000);

  it('a free-tier quota 429 hands over to the next model at once', async () => {
    vi.resetModules(); // a fresh module, so nothing is resting from the test above
    const { askJson: fresh } = await import('../src/ai/gemini.js');
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      const model = url.includes('model-a') ? 'a' : 'b';
      calls.push(model);
      return model === 'a'
        ? new Response('Quota exceeded for metric generate_content_free_tier_requests', { status: 429 })
        : answer({ ok: true });
    });
    expect(await fresh({ system: 's', prompt: 'p', responseSchema: {}, validate: z.object({ ok: z.boolean() }) })).toEqual({ ok: true });
    expect(calls).toEqual(['a', 'b']); // no wait on model a
  });
});
