import { defineConfig } from 'vitest/config';

// Against a remote deployment every request pays a round trip (GitHub's runners
// are in the US, the server is in Singapore, ~250 ms), so give tests more room.
const remote = Boolean(process.env.MIRRO_URL);

export default defineConfig({
  test: {
    testTimeout: remote ? 60_000 : 10_000,
    // the suites share one server; running them one at a time keeps timings honest
    fileParallelism: false,
  },
});
