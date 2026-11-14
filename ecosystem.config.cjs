// pm2 process file: `pm2 start ecosystem.config.cjs`.
// Settings come from the .env file next to this file. Next.js loads .env itself, but `tsx worker.ts` does not,
// so this file reads .env and passes the variables to both apps explicitly.
// MODE must be set when running `npm run build` AND here at run time (the Edge middleware reads it).
const fs = require('node:fs');
const path = require('node:path');

function readEnvFile(file) {
  const out = {};
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return out;
  }
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m || m[1].startsWith('#')) continue;
    let v = m[2];
    if (/^(".*"|'.*')$/.test(v)) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}

const env = { ...readEnvFile(path.join(__dirname, '.env')), NODE_ENV: 'production' };

module.exports = {
  apps: [
    { name: 'web', cwd: __dirname, script: 'npm', args: 'run start', env, max_restarts: 10 },
    {
      name: 'worker',
      cwd: __dirname,
      script: 'npm',
      args: 'run worker',
      env,
      // Let the worker finish its current job on SIGTERM before pm2 kills it.
      kill_timeout: 60000,
      max_restarts: 10,
    },
  ],
};
