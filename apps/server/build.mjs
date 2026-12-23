// Bundles the server into plain JS for production. Running TypeScript through
// tsx costs ~40 MB per process, and with two servers, a worker and the launcher
// that's a big slice of the 512 MB free instance.
import { build } from 'esbuild';
import { copyFile, mkdir, readFile } from 'node:fs/promises';

const pkg = JSON.parse(await readFile('package.json', 'utf8'));
// npm packages stay as normal imports (one copy of yjs for everyone); our own
// shared package is TypeScript source, so it gets bundled in.
const external = Object.keys(pkg.dependencies).filter((d) => d !== '@mirro/shared');

await mkdir('dist', { recursive: true });
await build({
  entryPoints: { index: 'src/index.ts', worker: 'src/worker/index.ts', launch: 'src/launch.ts' },
  outdir: 'dist',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  external,
  sourcemap: true,
  logLevel: 'info',
});
await copyFile('src/db/schema.sql', 'dist/schema.sql');
