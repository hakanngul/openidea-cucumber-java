// Runs features, scenarios and runner classes through Maven or Gradle. The command line matches
// the OpenIDEA plugin (see engine/src/features.rs) and, unless cucumberJava.run.prettyOutput is off,
// adds -Dcucumber.plugin=pretty so every scenario and step is printed. The build runs in a terminal
// that renders the colours Cucumber prints (green for passed steps, red for failed ones). Stopping
// the terminal, pressing Ctrl+C in it, or cancelling the progress notification ends the build and
// every process it started. Nothing runs in a workspace that is not trusted.

import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { PRETTY_PLUGIN_ARG, spawnInOwnGroup, stopProcessTree, toTerminalNewlines } from './buildProcess';
import { CucumberEngine, RunTarget } from './engine';
import { isPanelNode, PanelNode, targetOf } from './panel';
import { rootOf } from './workspaceIndex';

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

export class CucumberRunner implements vscode.Disposable {
  private readonly running = new Set<string>();
  private readonly stops = new Set<() => void>();

  constructor(
    private readonly engine: CucumberEngine,
    private readonly output: vscode.OutputChannel,
  ) {}

  /** Runs what a code lens, a panel row or a command argument points at. */
  async run(arg: RunTarget | PanelNode | undefined): Promise<void> {
    const target = isPanelNode(arg) ? targetOf(arg) : (arg as RunTarget | undefined);
    if (!target || !target.path) {
      void vscode.window.showWarningMessage('Cucumber Java: choose a feature, a scenario or a runner class to run.');
      return;
    }
    if (!vscode.workspace.isTrusted) {
      const choice = await vscode.window.showWarningMessage(
        'Cucumber Java runs Maven or Gradle only in a trusted workspace. Trust this folder to run tests.',
        'Manage Workspace Trust',
      );
      if (choice) {
        await vscode.commands.executeCommand('workbench.trust.manage');
      }
      return;
    }
    const folderRoot = rootOf(vscode.Uri.file(target.path));
    if (!folderRoot) {
      void vscode.window.showErrorMessage('Cucumber Java: open the project folder first.');
      return;
    }
    let tool: 'maven' | 'gradle';
    if (fs.existsSync(path.join(folderRoot, 'pom.xml'))) {
      tool = 'maven';
    } else if (fs.existsSync(path.join(folderRoot, 'build.gradle')) || fs.existsSync(path.join(folderRoot, 'build.gradle.kts'))) {
      tool = 'gradle';
    } else {
      void vscode.window.showErrorMessage('Cucumber Java: no pom.xml or build.gradle found in the project root.');
      return;
    }
    const args = this.buildArgs(tool, target, folderRoot);
    const executable = this.executableFor(tool);
    await this.spawnBuild(tool, executable, args, folderRoot, target);
  }

  private buildArgs(tool: 'maven' | 'gradle', target: RunTarget, folderRoot: string): string[] {
    const args = this.engine.runArgs(tool, target, folderRoot);
    const pretty = vscode.workspace.getConfiguration('cucumberJava').get<boolean>('run.prettyOutput', true);
    return pretty ? [...args, PRETTY_PLUGIN_ARG] : args;
  }

  private executableFor(tool: 'maven' | 'gradle'): string {
    const config = vscode.workspace.getConfiguration('cucumberJava');
    return tool === 'maven' ? config.get<string>('maven.executable', 'mvn') : config.get<string>('gradle.executable', 'gradle');
  }

  private async spawnBuild(
    tool: 'maven' | 'gradle',
    executable: string,
    args: string[],
    cwd: string,
    target: RunTarget,
  ): Promise<void> {
    const key = `${cwd}|${executable}|${args.join(' ')}`;
    if (this.running.has(key)) {
      void vscode.window.showInformationMessage('Cucumber Java: this run is already in progress.');
      return;
    }
    this.running.add(key);
    const label = target.kind === 'runner' ? target.runnerClass ?? 'runner' : path.basename(target.path);
    this.output.appendLine(`> ${executable} ${GOAL} ${args.join(' ')}   (${label})`);

    let stopBuild: () => void = () => undefined;
    const pty = new BuildTerminal(() => stopBuild());
    const terminal = vscode.window.createTerminal({ name: `Cucumber Java: ${label}`, pty });
    terminal.show(true);

    try {
      await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Window, title: `Cucumber Java: running ${label}`, cancellable: true },
        (_progress, token) =>
          new Promise<void>(resolve => {
            let summary = '';
            let stopping = false;
            let finished = false;
            const child = spawnInOwnGroup(executable, [GOAL, ...args], {
              cwd,
              env: process.env,
              shell: process.platform === 'win32',
            });
            const finish = () => {
              finished = true;
              this.stops.delete(stop);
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
            token.onCancellationRequested(stop);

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
              resolve();
            });
            child.on('close', (code: number | null, signal: NodeJS.Signals | null) => {
              if (failedToStart) {
                return;
              }
              finish();
              if (stopping) {
                pty.write('Cucumber Java: the run was cancelled.\n');
                this.output.appendLine('Cucumber Java: the run was cancelled.');
                resolve();
                return;
              }
              const detail = summary ? ` — ${summary.trim()}` : '';
              if (code === 0) {
                const text = `Cucumber Java: ${label} passed${detail}`;
                pty.write(`\n${GREEN}${text}${RESET}\n`);
                this.output.appendLine(text);
                void vscode.window.showInformationMessage(text);
              } else {
                const how = code === null ? `terminated by ${signal ?? 'a signal'}` : `exit code ${code}`;
                const text = `Cucumber Java: ${label} failed (${how})${detail}`;
                pty.write(`\n${RED}${text}${RESET}\n`);
                this.output.appendLine(text);
                void vscode.window.showErrorMessage(text);
              }
              resolve();
            });
          }),
      );
    } finally {
      this.running.delete(key);
    }
  }

  dispose(): void {
    for (const stop of [...this.stops]) {
      stop();
    }
    this.stops.clear();
    this.running.clear();
  }
}
