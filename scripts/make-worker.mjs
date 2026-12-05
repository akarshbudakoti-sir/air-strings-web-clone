import { createHash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const all = (await readdir(dist, { recursive: true, withFileTypes: true }))
  .filter((entry) => entry.isFile() && entry.name !== 'sw.js')
  .map((entry) => join(entry.parentPath ?? entry.path, entry.name).slice(dist.length))
  .sort();
const version = createHash('sha256');
for (const entry of all) version.update(entry).update(await readFile(join(dist, entry)));
const shell = all.filter((entry) => !entry.startsWith('vision/'));
const template = await readFile(new URL('./service-worker.js', import.meta.url), 'utf8');
await writeFile(
  join(dist, 'sw.js'),
  template
    .replaceAll('__BUILD_VERSION__', JSON.stringify(version.digest('hex').slice(0, 16)))
    .replaceAll('__SHELL_FILES__', JSON.stringify(shell)),
);
