import {mkdir, readFile, readdir, writeFile} from 'node:fs/promises';
import {extname} from 'node:path';

const types = {
  '.css':'text/css; charset=utf-8',
  '.html':'text/html; charset=utf-8',
  '.js':'text/javascript; charset=utf-8',
  '.json':'application/json; charset=utf-8',
  '.svg':'image/svg+xml',
  '.webp':'image/webp',
  '.woff2':'font/woff2',
};
const assets = Object.create(null);
async function collect(directory, relative = '') {
  for (const entry of await readdir(directory + relative,{withFileTypes:true})) {
    const path = relative + '/' + entry.name;
    if (entry.isDirectory()) { await collect(directory,path); continue; }
    const extension = extname(path);
    const type = types[extension];
    if (!type) throw Error('Unsupported asset ' + path);
    const raw = await readFile(directory + path);
    const binary = ['.webp','.woff2'].includes(extension);
    assets[path] = [type, binary ? raw.toString('base64') : raw.toString('utf8').replace(extension==='.html' ? /<meta\s+name="robots"\s+content="noindex, nofollow"\s*\/?>/g : /$^/g, ''), binary];
  }
}
await collect('original');
await collect('prototype');
await mkdir('dist/server',{recursive:true});
const research = (await Promise.all(['research','context-data','company-dossier','stock-stream','source-status'].map(name => readFile('worker/'+name+'.mjs','utf8')))).join('\n');
const newsroom = (await Promise.all(['eia','news-official','news-vi','news-preview'].map(name => readFile('worker/'+name+'.mjs','utf8')))).join('\n');
const handler = await readFile('worker/handler.mjs','utf8');
await writeFile('dist/server/index.js','const assets = Object.assign(Object.create(null), ' + JSON.stringify(assets) + ');\n' + research + '\n' + newsroom + '\n' + handler);
console.log('Packaged ' + Object.keys(assets).length + ' website files.');
