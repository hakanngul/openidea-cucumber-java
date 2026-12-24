// Helpers for running a Maven or Gradle build in a terminal. They do not use the VS Code API, so the
// unit tests can run them with plain Node.

import * as cp from 'child_process';

/** Cucumber's pretty formatter prints every scenario and step, with its colours, to the console. */
export const PRETTY_PLUGIN_ARG = '-Dcucumber.plugin=pretty';

/** How long a stopped build gets after SIGTERM before its process group is killed. */
const KILL_GRACE_MS = 3000;

/**
 * A terminal moves down on a line feed but does not return to the first column, so every line feed
 * from the build needs a carriage return in front of it. Lines that already end in CR LF are kept.
 */
export function toTerminalNewlines(text: string): string {
  return text.replace(/\r?\n/g, '\r\n');
}

/**
 * Spawns a build so that it leads its own process group on Unix. Maven and Gradle start the test
 * JVM (and Surefire's forks) as children, so the whole group can be stopped together.
 */
export function spawnInOwnGroup(
  executable: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; shell: boolean },
): cp.ChildProcess {
  return cp.spawn(executable, args, { ...options, detached: process.platform !== 'win32' });
}

/**
 * Stops a build and every process it started. On Windows `taskkill /T` walks the tree. On Unix the
 * group gets SIGTERM and, if anything is still alive after a short grace period, SIGKILL.
 */
export function stopProcessTree(child: cp.ChildProcess): void {
  const pid = child.pid;
  if (pid === undefined || child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  if (process.platform === 'win32') {
    cp.spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    return;
  }
  signalGroup(pid, 'SIGTERM');
  const timer = setTimeout(() => signalGroup(pid, 'SIGKILL'), KILL_GRACE_MS);
  timer.unref();
  child.once('close', () => clearTimeout(timer));
}

function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    // The group has already exited.
  }
}
