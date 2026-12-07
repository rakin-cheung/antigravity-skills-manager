import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const bundled = await esbuild.build({
  entryPoints: [path.join(ROOT, 'ui-src', 'app.ts')],
  bundle: true,
  minify: true,
  format: 'iife',
  target: ['es2022'],
  write: false,
});

const jsCode = bundled.outputFiles[0].text;
const cssCode = await fs.readFile(path.join(ROOT, 'ui-src', 'styles.css'), 'utf8');
const template = await fs.readFile(path.join(ROOT, 'ui-src', 'template.html'), 'utf8');

const safeJs = jsCode.replace(/<\/script>/gi, '<\\/script>');
const html = template
  .replace('/*__INLINE_CSS__*/', () => cssCode)
  .replace('/*__INLINE_JS__*/', () => safeJs);

const outDir = path.join(ROOT, 'dist');
await fs.mkdir(outDir, { recursive: true });
const outFile = path.join(outDir, 'app.html');
await fs.writeFile(outFile, html, 'utf8');

const stat = await fs.stat(outFile);
console.log(`Built ${outFile} (${(stat.size / 1024).toFixed(1)} KiB)`);
