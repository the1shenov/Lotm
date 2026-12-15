import { copyFile, cp, mkdir, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const project = fileURLToPath(new URL('../', import.meta.url));
const out = path.join(project, 'android-web');
await rm(out, { recursive: true, force: true });
await mkdir(out);

for (const name of ['index.html', 'manifest.json']) {
  await copyFile(path.join(project, name), path.join(out, name));
}
for (const name of ['js', 'css', 'icons', 'vendor']) {
  await cp(path.join(project, name), path.join(out, name), {
    recursive: true,
    filter: (src) => path.basename(src) !== 'package.json',
  });
}
