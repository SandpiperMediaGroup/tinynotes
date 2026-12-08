// Bundles CodeMirror 6 into ui/vendor/codemirror.js (window.CM). Run after changing
// ui-src/codemirror-entry.js or the versions in package.json: npm install && npm run build:codemirror
import { build } from 'esbuild';
await build({
  entryPoints: ['ui-src/codemirror-entry.js'],
  bundle: true, minify: true, format: 'iife', globalName: 'CM', target: ['safari15', 'chrome100'],
  legalComments: 'eof',
  outfile: 'ui/vendor/codemirror.js',
});
console.log('wrote ui/vendor/codemirror.js');
