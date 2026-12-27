const { spawn } = require('child_process');
const http = require('http');

const VITE_PORT = 5173;
const isWin = process.platform === 'win32';
const npmCmd = isWin ? 'npm.cmd' : 'npm';
const npxCmd = isWin ? 'npx.cmd' : 'npx';

function waitForServer(url, timeoutMs = 30000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const check = () => {
      const req = http.get(url, (res) => {
        res.resume();
        resolve();
      });
      req.on('error', () => {
        if (Date.now() - start > timeoutMs) {
          reject(new Error('Timed out waiting for Vite dev server'));
        } else {
          setTimeout(check, 250);
        }
      });
    };
    check();
  });
}

function runSync(cmd, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: 'inherit', shell: isWin });
    p.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${cmd} ${args.join(' ')} exited with code ${code}`));
    });
  });
}

async function main() {
  console.log('[dev] Compiling Electron main process...');
  await runSync(npmCmd, ['run', 'build:electron']);

  console.log('[dev] Starting Vite dev server...');
  const viteProc = spawn(npmCmd, ['run', 'dev:vite'], {
    stdio: 'inherit',
    shell: isWin
  });

  await waitForServer(`http://127.0.0.1:${VITE_PORT}`);
  console.log('[dev] Vite ready. Launching Electron...');

  const env = { ...process.env, VITE_DEV_SERVER_URL: `http://localhost:${VITE_PORT}` };
  const electronProc = spawn(npxCmd, ['electron', '.'], {
    stdio: 'inherit',
    shell: isWin,
    env
  });

  const cleanup = () => {
    if (!viteProc.killed) viteProc.kill();
    if (!electronProc.killed) electronProc.kill();
  };

  electronProc.on('close', () => {
    cleanup();
    process.exit(0);
  });

  process.on('SIGINT', () => {
    cleanup();
    process.exit(0);
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
