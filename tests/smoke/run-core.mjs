// Run the no-bundle coretest executable with the offline smoke page, then exit.
import { spawn } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
const binary = process.argv[2];
if (!binary) throw new Error('Pass the path to the coretest executable');
const dataDir = process.platform === 'win32' ? process.env.APPDATA : join(homedir(), 'Library/Application Support');
const report = join(dataDir, 'C2Refresh/test/core-smoke.json');
const started = Date.now();
const child = spawn(binary, [], { stdio:'ignore', env:{ ...process.env, C2DESK_START:'tests/smoke/core.html' } });
try {
  for (;;) {
    if (child.exitCode !== null || child.signalCode) throw new Error('Smoke app exited early');
    if ((await stat(report).catch(() => null))?.mtimeMs >= started) {
      const result = JSON.parse(await readFile(report, 'utf8'));
      if (!result.ok) throw new Error('Core smoke failed');
      console.log(result.text);
      break;
    }
    if (Date.now() - started > 60_000) throw new Error('Core smoke timed out');
    await delay(250);
  }
} finally { child.kill(); }
