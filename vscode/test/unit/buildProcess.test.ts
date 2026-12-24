// Unit tests for the run helpers that do not need VS Code: terminal line endings, the pretty
// plugin argument, and stopping a build together with the processes it started. Run with
// `npm run test:unit`.

import * as assert from 'node:assert/strict';
import * as os from 'node:os';
import { test } from 'node:test';
import * as cp from 'node:child_process';
import * as net from 'node:net';
import { PRETTY_PLUGIN_ARG, spawnInOwnGroup, stopProcessTree, toTerminalNewlines, waitForPort } from '../../src/buildProcess';

test('a bare line feed becomes CR LF, and existing CR LF pairs are kept', () => {
  assert.equal(toTerminalNewlines('a\nb\n'), 'a\r\nb\r\n');
  assert.equal(toTerminalNewlines('a\r\nb'), 'a\r\nb');
  assert.equal(toTerminalNewlines('no newline'), 'no newline');
  assert.equal(toTerminalNewlines('\x1b[32mGiven \x1b[0m\n'), '\x1b[32mGiven \x1b[0m\r\n', 'colour codes are left alone');
});

test('the pretty plugin is the Cucumber property that prints each step', () => {
  assert.equal(PRETTY_PLUGIN_ARG, '-Dcucumber.plugin=pretty');
});

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitUntil(what: string, probe: () => boolean, timeoutMs = 5000): Promise<void> {
  const started = Date.now();
  while (!probe()) {
    if (Date.now() - started > timeoutMs) {
      throw new Error(`timed out waiting for ${what}`);
    }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
}

test('stopping a build also stops the processes it started', { skip: process.platform === 'win32' }, async () => {
  // The shell plays the build: it starts a long-lived child (like the test JVM) and reports its pid.
  const child = spawnInOwnGroup('sh', ['-c', 'sleep 30 & echo $!; wait'], {
    cwd: os.tmpdir(),
    env: process.env,
    shell: false,
  });
  let stdout = '';
  child.stdout?.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
  await waitUntil('the child pid', () => /^\d+\n/.test(stdout));
  const grandchild = Number(stdout.trim());
  assert.ok(alive(grandchild), 'the grandchild is running before the stop');

  const closed = new Promise<void>(resolve => child.once('close', () => resolve()));
  stopProcessTree(child);
  await closed;
  await waitUntil('the grandchild to stop', () => !alive(grandchild));
});

test('stopping a build that already finished does nothing', async () => {
  const child = cp.spawn('sh', ['-c', 'exit 0'], { stdio: 'ignore' });
  await new Promise<void>(resolve => child.once('close', () => resolve()));
  assert.doesNotThrow(() => stopProcessTree(child));
});

test('waiting for the debug port ends when something listens, or when told to give up', async () => {
  const server = net.createServer(socket => socket.destroy());
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as net.AddressInfo;
  await new Promise<void>(resolve => server.close(() => resolve()));

  let tries = 0;
  assert.equal(await waitForPort(port, () => ++tries > 3, 10), false, 'nothing listens');
  const found = waitForPort(port, () => false, 10);
  await new Promise<void>(resolve => server.listen(port, '127.0.0.1', resolve));
  assert.equal(await found, true);
  server.close();
});
