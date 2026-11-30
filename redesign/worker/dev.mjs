import {createServer} from 'node:http';
import {Readable} from 'node:stream';
import worker from '../dist/server/index.js';
const portFlag = process.argv.indexOf('--port');
const port = Number(process.env.PORT || (portFlag !== -1 && process.argv[portFlag + 1]) || 3000);
createServer(async (req,res) => {
  try {
    const url = new URL(req.url,'http://localhost:' + port);
    const result = await worker.fetch(new Request(url, {method:req.method}));
    res.writeHead(result.status,Object.fromEntries(result.headers));
    if (result.body) {
      const stream = Readable.fromWeb(result.body);
      res.once('close', () => stream.destroy());
      stream.on('error', () => res.end());
      stream.pipe(res);
    } else res.end();
  } catch {
    res.writeHead(500).end();
  }
}).listen(port,'0.0.0.0', () => console.log('Listening on ' + port));
