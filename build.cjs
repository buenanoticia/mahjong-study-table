const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');
fs.mkdirSync('dist', {recursive:true});
for (const file of ['index.html','style.css']) fs.copyFileSync(path.join('src',file),path.join('dist',file));
esbuild.buildSync({entryPoints:['src/app.js'],bundle:true,outfile:'dist/app.js',platform:'browser',target:['es2020'],minify:true,legalComments:'eof'});
fs.copyFileSync('node_modules/@kobalab/majiang-core/LICENSE','dist/MAJIANG-LICENSE.txt');
console.log('Built dist/ — offline-ready HTML, CSS, and JavaScript.');
