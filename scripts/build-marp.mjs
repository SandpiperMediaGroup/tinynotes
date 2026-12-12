// Bundles Marp (marp-core, MIT) into ui/vendor/marp.js (window.MarpCore) for presenting slide
// decks. Run after changing ui-src/marp-entry.js or its version in package.json:
// npm install && npm run build:marp
import { build } from 'esbuild';
await build({
  entryPoints: ['ui-src/marp-entry.js'],
  bundle: true, minify: true, format: 'iife', globalName: 'MarpCore', target: ['safari15', 'chrome100'],
  legalComments: 'eof',
  // Math is rendered with KaTeX; MathJax would add megabytes, so it's left out.
  plugins: [{ name: 'no-mathjax', setup(b) {
    b.onResolve({ filter: /^mathjax-full\// }, a => ({ path: a.path, namespace: 'no-mathjax' }));
    b.onLoad({ filter: /.*/, namespace: 'no-mathjax' }, () => ({ contents: 'module.exports = new Proxy({}, { get() { throw new Error("MathJax is not bundled; use KaTeX."); } });', loader: 'js' }));
  } }],
  define: { 'process.env.NODE_ENV': '"production"' },
  outfile: 'ui/vendor/marp.js',
});
// KaTeX's fonts, so math looks right offline (woff2 only; every engine TinyNotes runs on reads it).
import { mkdirSync, readdirSync, copyFileSync, rmSync } from 'node:fs';
rmSync('ui/vendor/katex', { recursive: true, force: true });
mkdirSync('ui/vendor/katex', { recursive: true });
for (const f of readdirSync('node_modules/katex/dist/fonts')) if (f.endsWith('.woff2')) copyFileSync(`node_modules/katex/dist/fonts/${f}`, `ui/vendor/katex/${f}`);
console.log('wrote ui/vendor/marp.js and ui/vendor/katex/');
