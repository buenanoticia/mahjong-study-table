/** Local-only Node adapter. Run: node server/dev.mjs (Node 20.12+). */
import http from 'node:http';
import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {loadEnvFile} from 'node:process';
import worker, {MAX_REQUEST_BYTES} from './worker.mjs';

const localEnv = fileURLToPath(new URL('.dev.vars', import.meta.url));
if (existsSync(localEnv)) loadEnvFile(localEnv);
const port = Number(process.env.AI_PORT || 8787);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('AI_PORT must be between 1024 and 65535.');
if (!process.env.ACCESS_TOKEN || process.env.ACCESS_TOKEN.length < 32) {
  console.error('server/.dev.vars に ACCESS_TOKEN（32文字以上）を設定してください。');
  process.exit(1);
}
const server = http.createServer(async (req, res) => {
  try {
    const chunks = []; let bytes = 0;
    for await (const chunk of req) {
      bytes += chunk.length;
      if (bytes > MAX_REQUEST_BYTES) {
        res.writeHead(413, {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'});
        res.end(JSON.stringify({error: {code: 'request_too_large', message: '局面データが大きすぎます。'}}));
        return;
      }
      chunks.push(chunk);
    }
    const method = req.method || 'GET';
    const body = ['GET', 'HEAD'].includes(method) ? undefined : Buffer.concat(chunks);
    const request = new Request(new URL(req.url || '/', `http://127.0.0.1:${port}`), {method, headers: req.headers, body});
    const response = await worker.fetch(request, process.env);
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch {
    res.writeHead(500, {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'});
    res.end(JSON.stringify({error: {code: 'service_error', message: '中継サーバーでエラーが発生しました。'}}));
  }
});
server.listen(port, '127.0.0.1', () => {
  console.log(`AI explanation server: http://127.0.0.1:${port}`);
  console.log('ローカル開発専用。リクエスト内容・キー・トークンはログへ出力しません。');
});
