const API_URL = import.meta.env.VITE_API_URL ?? '';

/**
 * Difference between the server's clock and this machine's, in ms. Shared timers
 * store an absolute end time, so a laptop whose clock is 20 s fast would otherwise
 * show a different countdown from everyone else. Measured once, halfway through
 * the round trip (the usual NTP-style estimate).
 */
let offset = 0;

export async function syncClock() {
  try {
    const t0 = Date.now();
    const res = await fetch(`${API_URL}/health`);
    const t1 = Date.now();
    const { now } = await res.json();
    if (typeof now === 'number') offset = now - (t0 + t1) / 2;
  } catch {
    // keep the local clock; worst case the countdown is off by the clock drift
  }
}

export const serverNow = () => Date.now() + offset;
