import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const nodeExe = existsSync("C:\\Program Files\\nodejs\\node.exe")
  ? "C:\\Program Files\\nodejs\\node.exe"
  : process.execPath;
const wranglerJs = resolve(process.cwd(), "node_modules/wrangler/bin/wrangler.js");

console.log('[workerd-test] Starting wrangler pages dev for orderking-partners...');
const port = 8799;
const child = spawn(nodeExe, [
  wranglerJs,
  'pages',
  'dev',
  'orderking-partners/dist',
  '--port',
  String(port),
  '--ip',
  '127.0.0.1'
], {
  stdio: ['ignore', 'pipe', 'pipe'],
  env: {
    ...process.env,
    NODE_ENV: 'production'
  }
});

let ready = false;
let output = '';

child.stdout.on('data', (d) => {
  const str = d.toString();
  output += str;
  if (str.includes('Ready on') || str.includes('http://127.0.0.1:8799')) {
    ready = true;
  }
});

child.stderr.on('data', (d) => {
  const str = d.toString();
  output += str;
});

// Wait up to 15s for wrangler to be ready
async function waitReady() {
  for (let i = 0; i < 30; i++) {
    if (ready) return true;
    await new Promise(r => setTimeout(r, 500));
  }
  return false;
}

async function run() {
  const isUp = await waitReady();
  if (!isUp) {
    console.error('[workerd-test] Wrangler failed to become ready in 15s. Output:\n', output);
    child.kill('SIGKILL');
    process.exit(1);
  }
  console.log('[workerd-test] Wrangler is ready! Testing consecutive requests...');

  const endpoints = ['/login', '/', '/login', '/api/v1/catalog', '/login'];
  const results = [];

  for (let i = 0; i < endpoints.length; i++) {
    const ep = endpoints[i];
    const start = Date.now();
    try {
      const res = await fetch(`http://127.0.0.1:${port}${ep}`, {
        redirect: 'manual'
      });
      const text = await res.text();
      const latency = Date.now() - start;
      results.push({
        req: i + 1,
        endpoint: ep,
        status: res.status,
        latencyMs: latency,
        bytes: text.length,
        ok: res.status < 500
      });
      console.log(`Req #${i + 1} ${ep} -> Status ${res.status} in ${latency}ms (${text.length} bytes)`);
    } catch (err) {
      const latency = Date.now() - start;
      results.push({
        req: i + 1,
        endpoint: ep,
        status: 'FETCH_ERROR',
        error: err.message,
        latencyMs: latency,
        ok: false
      });
      console.error(`Req #${i + 1} ${ep} -> FAILED: ${err.message}`);
    }
  }

  child.kill('SIGKILL');
  console.log('[workerd-test] Results summary:');
  console.table(results);

  const allPassed = results.every(r => r.ok);
  if (!allPassed) {
    console.error('[workerd-test] Some requests failed in workerd!');
    process.exit(1);
  } else {
    console.log('[workerd-test] ALL 5 CONSECUTIVE REQUESTS SUCCEEDED CLEANLY WITH ZERO HANGS!');
    process.exit(0);
  }
}

run().catch(err => {
  console.error('[workerd-test] Fatal:', err);
  child.kill('SIGKILL');
  process.exit(1);
});
