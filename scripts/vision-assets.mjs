import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const vendorWasm = join(dirname(require.resolve('@mediapipe/tasks-vision')), 'wasm');
const visionDir = join(root, 'public', 'vision');
const wasmDir = join(visionDir, 'wasm');
const modelPath = join(visionDir, 'hand_landmarker.task');
const modelSource =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';
const modelHash = 'fbc2a30080c3c557093b5ddfc334698132eb341044ccee322ccf8bcf3607cde1';
const hash = (value) => createHash('sha256').update(value).digest('hex');

await mkdir(wasmDir, { recursive: true });
let existing;
try {
  existing = await readFile(modelPath);
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
if (!existing || hash(existing) !== modelHash) {
  const response = await fetch(modelSource, { signal: AbortSignal.timeout(90_000) });
  if (!response.ok) throw new Error(`Hand model download failed (HTTP ${response.status})`);
  const bits = Buffer.from(await response.arrayBuffer());
  if (hash(bits) !== modelHash)
    throw new Error('Hand model checksum does not match the pinned model');
  await writeFile(modelPath, bits);
}
const wasm = (await readdir(vendorWasm)).filter((file) => /\.(?:js|wasm)$/.test(file));
if (!wasm.length) throw new Error('MediaPipe WASM distribution not found');
await Promise.all(
  wasm.map((file) => copyFile(join(vendorWasm, file), join(wasmDir, basename(file)))),
);
// MediaPipe's WASM loader uses importScripts in workers. Emit a classic worker in both dev and production.
await build({
  entryPoints: [join(root, 'src/tracking/worker.ts')],
  outfile: join(visionDir, 'frame-worker.js'),
  bundle: true,
  minify: true,
  platform: 'browser',
  format: 'iife',
  target: 'es2022',
  legalComments: 'eof',
});
