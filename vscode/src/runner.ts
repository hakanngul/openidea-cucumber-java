// Runs features, scenarios and runner classes through Maven or Gradle. The command line matches
// the OpenIDEA plugin (see engine/src/features.rs) and, unless cucumberJava.run.prettyOutput is off,
// adds -Dcucumber.plugin=pretty so every scenario and step is printed. The build runs in a terminal
// that renders the colours Cucumber prints (green for passed steps, red for failed ones). Stopping
// the terminal, pressing Ctrl+C in it, or cancelling the progress notification ends the build and
// every process it started. Nothing runs in a workspace that is not trusted. Which features run,
// and the results shown in the editor, are in testing.ts.

import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { PRETTY_PLUGIN_ARG, spawnInOwnGroup, stopProcessTree, toTerminalNewlines, isListening, waitForPort } from './buildProcess';
import { CucumberEngine, RunTarget } from './engine';
import { parseCucumberReport, ScenarioResult } from './report';

/** Both Maven and Gradle run the tests with their `test` goal or task. */
const GOAL = 'test';
const GREEN = '\x1b[32m';
const RED = '\x1b[31m';
const RESET = '\x1b[0m';
const ANSI = /\x1b\[[0-9;]*m/g;

/**
 * The pseudoterminal a run writes to. Output is converted to terminal line endings, buffered until
 * the terminal is open, and kept as a transcript. Ctrl+C in the terminal and closing it both stop
 * the run.
 */
class BuildTerminal implements vscode.Pseudoterminal {
  private readonly writes = new vscode.EventEmitter<string>();
  readonly onDidWrite = this.writes.event;
  private readonly pending: string[] = [];
  private transcript = '';
  private opened = false;
  private closed = false;

  constructor(private readonly onStop: () => void) {}

  /** Everything the run has printed so far, as the terminal receives it. */
  get output(): string {
    return this.transcript;
  }

  write(text: string): void {
    const converted = toTerminalNewlines(text);
    this.transcript += converted;
    if (this.closed) {
      return;
    }
    if (this.opened) {
      this.writes.fire(converted);
    } else {
      this.pending.push(converted);
    }
  }

  open(): void {
    this.opened = true;
    for (const text of this.pending.splice(0)) {
      this.writes.fire(text);
    }
  }

  close(): void {
    this.closed = true;
    this.onStop();
    this.writes.dispose();
  }

  handleInput(data: string): void {
    if (data.includes('\x03')) {
      this.onStop();
    }
  }
}

export type BuildTool = 'maven' | 'gradle';

export interface RunRequest {
  /** The workspace folder the build runs in. */
  folderRoot: string;
  /** Feature files or scenarios of that folder, or one runner class. */
  targets: RunTarget[];
  /** Shown in the terminal name and the result messages. */
  label: string;
  token?: vscode.CancellationToken;
  /** Makes the test JVM wait for a debugger; `attach` is called with its port. */
  debug?: { attach(port: number): Promise<boolean> };
}

export interface RunOutcome {
  kind: 'passed' | 'failed' | 'cancelled' | 'notStarted';
  message: string;
  /** Per-scenario results, when Cucumber wrote its JSON report. */
  report?: ScenarioResult[];
}

/** Where Gradle's --debug-jvm makes the test JVM wait. */
const GRADLE_DEBUG_PORT = 5005;
const FEATURES_ARG = '-Dcucumber.features=';

function notStarted(message: string): RunOutcome {
  return { kind: 'notStarted', message };
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as net.AddressInfo).port;
      server.close(() => resolve(port));
    });
  });
}

export class CucumberRunner implements vscode.Disposable {
  private readonly running = new Set<string>();
  private readonly stops = new Set<() => void>();

  constructor(
    private readonly engine: CucumberEngine,
    private readonly output: vscode.OutputChannel,
  ) {}

  /** Builds the command line for the request and runs it. */
  async execute(request: RunRequest): Promise<RunOutcome> {
    if (!vscode.workspace.isTrusted) {
      void vscode.window
        .showWarningMessage(
          'Cucumber Java runs Maven or Gradle only in a trusted workspace. Trust this folder to run tests.',
          'Manage Workspace Trust',
        )
        .then(choice => {
          if (choice) {
            void vscode.commands.executeCommand('workbench.trust.manage');
          }
        });
      return notStarted('the workspace is not trusted');
    }
    const root = request.folderRoot;
    let tool: BuildTool;
    if (fs.existsSync(path.join(root, 'pom.xml'))) {
      tool = 'maven';
    } else if (fs.existsSync(path.join(root, 'build.gradle')) || fs.existsSync(path.join(root, 'build.gradle.kts'))) {
      tool = 'gradle';
    } else {
      const message = 'no pom.xml or build.gradle found in the project root';
      void vscode.window.showErrorMessage(`Cucumber Java: ${message}.`);
      return notStarted(message);
    }

    const args = this.buildArgs(tool, request.targets, root);
    const executable = this.executableFor(tool);
    const key = `${root}|${executable}|${args.join(' ')}`;
    if (this.running.has(key)) {
      void vscode.window.showInformationMessage('Cucumber Java: this run is already in progress.');
      return notStarted('this run is already in progress');
    }
    this.running.add(key);
    const reportDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cucumber-java-run-'));
    try {
      let port: number | undefined;
      if (request.debug) {
        if (tool === 'maven') {
          port = await freePort();
          args.push(this.quote(`-Dmaven.surefire.debug=-agentlib:jdwp=transport=dt_socket,server=y,suspend=y,address=127.0.0.1:${port}`));
        } else {
          // Gradle's own switch: the test JVM waits on port 5005. `--rerun` stops an up-to-date skip.
          port = GRADLE_DEBUG_PORT;
          if (await isListening(port)) {
            const message = `port ${port}, which Gradle's --debug-jvm uses, is already in use`;
            void vscode.window.showErrorMessage(`Cucumber Java: ${message}.`);
            return notStarted(message);
          }
          args.push('--rerun', '--debug-jvm');
        }
      }
      const report = path.join(reportDir, 'report.json');
      const pretty = vscode.workspace.getConfiguration('cucumberJava').get<boolean>('run.prettyOutput', true);
      if (pretty) {
        args.push(this.quote(`${PRETTY_PLUGIN_ARG},json:${report}`));
      }
      const outcome = await this.spawnBuild(tool, executable, args, request, port);
      if (fs.existsSync(report)) {
        try {
          outcome.report = parseCucumberReport(fs.readFileSync(report, 'utf8'));
        } catch (err) {
          this.output.appendLine(`Cucumber Java: the JSON report could not be read: ${err}`);
        }
      }
      return outcome;
    } finally {
      this.running.delete(key);
      fs.rmSync(reportDir, { recursive: true, force: true });
    }
  }

  private quote(arg: string): string {
    // On Windows the build is started through a shell.
    return process.platform === 'win32' ? `"${arg}"` : arg;
  }

  /** The engine's arguments; several targets share one build through a comma-separated feature list. */
  private buildArgs(tool: BuildTool, targets: RunTarget[], root: string): string[] {
    const all = targets.map(target => this.engine.runArgs(tool, target, root));
    const specs = all.flatMap(args => args.filter(a => a.startsWith(FEATURES_ARG)).map(a => a.slice(FEATURES_ARG.length)));
    return all[0].map(a => (a.startsWith(FEATURES_ARG) ? `${FEATURES_ARG}${specs.join(',')}` : a));
  }

  private executableFor(tool: BuildTool): string {
    const config = vscode.workspace.getConfiguration('cucumberJava');
    return tool === 'maven' ? config.get<string>('maven.executable', 'mvn') : config.get<string>('gradle.executable', 'gradle');
  }

  private async spawnBuild(
    tool: BuildTool,
    executable: string,
    args: string[],
    request: RunRequest,
    debugPort: number | undefined,
  ): Promise<RunOutcome> {
    const { label } = request;
    this.output.appendLine(`> ${executable} ${GOAL} ${args.join(' ')}   (${label})`);

    let stopBuild: () => void = () => undefined;
    const pty = new BuildTerminal(() => stopBuild());
    const terminal = vscode.window.createTerminal({ name: `Cucumber Java: ${label}`, pty });
    terminal.show(true);

    return vscode.window.withProgress(
      { location: vscode.ProgressLocation.Window, title: `Cucumber Java: running ${label}`, cancellable: true },
      (_progress, token) =>
        new Promise<RunOutcome>(resolve => {
          let summary = '';
          let stopping = false;
          let finished = false;
          let attaching = false;
          const child = spawnInOwnGroup(executable, [GOAL, ...args], {
            cwd: request.folderRoot,
            env: process.env,
            shell: process.platform === 'win32',
          });
          const listeners: vscode.Disposable[] = [];
          const finish = () => {
            finished = true;
            this.stops.delete(stop);
            listeners.forEach(l => l.dispose());
          };
          const stop = () => {
            if (finished || stopping) {
              return;
            }
            stopping = true;
            pty.write('\nCucumber Java: stopping the run...\n');
            stopProcessTree(child);
          };
          stopBuild = stop;
          this.stops.add(stop);
          listeners.push(token.onCancellationRequested(stop));
          if (request.token) {
            listeners.push(request.token.onCancellationRequested(stop));
            if (request.token.isCancellationRequested) {
              stop();
            }
          }

          const fail = (message: string) => {
            pty.write(`\nCucumber Java: ${message}\n`);
            this.output.appendLine(`Cucumber Java: ${message}`);
            void vscode.window.showErrorMessage(`Cucumber Java: ${message}`);
          };
          const attach = (port: number) => {
            attaching = true;
            pty.write(`\nCucumber Java: attaching the Java debugger to port ${port}...\n`);
            void Promise.resolve(request.debug?.attach(port))
              .catch(err => {
                this.output.appendLine(`Cucumber Java: ${err instanceof Error ? err.message : String(err)}`);
                return false;
              })
              .then(attached => {
                if (!attached && !finished) {
                  fail('the Java debugger could not attach, so the run is stopped.');
                  stop();
                }
              });
          };

          const onData = (chunk: Buffer) => {
            const text = chunk.toString();
            pty.write(text);
            const plain = text.replace(ANSI, '');
            const found = /^\d+ Scenarios? \(.*\)$/m.exec(plain) ?? /Tests run: .*$/m.exec(plain);
            if (found) {
              summary = found[0];
            }
          };
          child.stdout?.on('data', onData);
          child.stderr?.on('data', onData);
          if (debugPort !== undefined) {
            void waitForPort(debugPort, () => finished || stopping).then(listening => {
              if (listening && !finished && !stopping) {
                attach(debugPort);
              }
            });
          }

          let failedToStart = false;
          child.on('error', err => {
            failedToStart = true;
            finish();
            const message = `could not start ${executable}: ${err.message}`;
            pty.write(`\nCucumber Java: ${message}\n`);
            pty.write(`Set cucumberJava.${tool}.executable if it is not on the PATH.\n`);
            this.output.appendLine(`Cucumber Java: ${message}`);
            this.output.appendLine(`Set cucumberJava.${tool}.executable if it is not on the PATH.`);
            void vscode.window.showErrorMessage(
              `Cucumber Java: could not start ${executable}. Make sure it is on the PATH, or set cucumberJava.${tool}.executable.`,
            );
            resolve(notStarted(message));
          });
          child.on('close', (code: number | null, signal: NodeJS.Signals | null) => {
            if (failedToStart) {
              return;
            }
            finish();
            if (stopping) {
              pty.write('Cucumber Java: the run was cancelled.\n');
              this.output.appendLine('Cucumber Java: the run was cancelled.');
              resolve({ kind: 'cancelled', message: 'the run was cancelled' });
              return;
            }
            if (request.debug && !attaching) {
              fail('the build ended without a test JVM waiting for the debugger (no tests ran, or Surefire does not fork).');
            }
            const detail = summary ? ` — ${summary.trim()}` : '';
            if (code === 0) {
              const text = `Cucumber Java: ${label} passed${detail}`;
              pty.write(`\n${GREEN}${text}${RESET}\n`);
              this.output.appendLine(text);
              void vscode.window.showInformationMessage(text);
              resolve({ kind: 'passed', message: text });
            } else {
              const how = code === null ? `terminated by ${signal ?? 'a signal'}` : `exit code ${code}`;
              const text = `Cucumber Java: ${label} failed (${how})${detail}`;
              pty.write(`\n${RED}${text}${RESET}\n`);
              this.output.appendLine(text);
              void vscode.window.showErrorMessage(text);
              resolve({ kind: 'failed', message: text });
            }
          });
        }),
    );
  }

  dispose(): void {
    for (const stop of [...this.stops]) {
      stop();
    }
    this.stops.clear();
    this.running.clear();
  }
}
