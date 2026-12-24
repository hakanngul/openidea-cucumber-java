// The Testing API side: one test item per feature file and per scenario (so VS Code draws its run
// icon in the gutter, with Run and Debug, and keeps pass/fail results), and every run request.

import * as path from 'path';
import * as vscode from 'vscode';
import { CucumberDebug, ensureJavaDebugger } from './debug';
import { CucumberEngine, RunTarget } from './engine';
import { isPanelNode, PanelNode, targetOf } from './panel';
import { isSameFeature, ScenarioResult } from './report';
import { CucumberRunner, RunOutcome } from './runner';
import { rootOf } from './workspaceIndex';

/** The items of one build: everything requested in one workspace folder. */
interface Group {
  targets: RunTarget[];
  /** The scenario items (or a feature without scenarios) whose results are reported. */
  cases: vscode.TestItem[];
}

export class CucumberTests implements vscode.Disposable {
  readonly controller = vscode.tests.createTestController('cucumberJava', 'Cucumber Java');
  private readonly disposables: vscode.Disposable[] = [this.controller];

  constructor(
    private readonly engine: CucumberEngine,
    private readonly runner: CucumberRunner,
    private readonly output: vscode.OutputChannel,
    refreshIndex: () => Thenable<unknown>,
  ) {
    this.controller.createRunProfile('Run', vscode.TestRunProfileKind.Run, (request, token) => this.run(request, token, false), true);
    this.controller.createRunProfile('Debug', vscode.TestRunProfileKind.Debug, (request, token) => this.run(request, token, true), false);
    this.controller.refreshHandler = async () => {
      await refreshIndex();
    };
  }

  /** Brings the test items up to date with the index, keeping existing items and their results. */
  refresh(): void {
    const files: vscode.TestItem[] = [];
    for (const folder of vscode.workspace.workspaceFolders ?? []) {
      for (const feature of this.engine.tree(folder.uri.fsPath).features ?? []) {
        const uri = vscode.Uri.file(feature.path);
        const file = this.item(this.controller.items, uri.toString(), feature.name, uri, feature.line);
        const seen = new Map<string, number>();
        const children = feature.scenarios.map(scenario => {
          const name = `${scenario.keyword}: ${scenario.name}`;
          const count = (seen.get(name) ?? 0) + 1;
          seen.set(name, count);
          const id = count === 1 ? name : `${name} #${count}`;
          return this.item(file.children, id, name, uri, scenario.line);
        });
        file.children.replace(children);
        files.push(file);
      }
    }
    this.controller.items.replace(files);
  }

  private item(
    siblings: vscode.TestItemCollection,
    id: string,
    label: string,
    uri: vscode.Uri,
    line: number,
  ): vscode.TestItem {
    const item = siblings.get(id) ?? this.controller.createTestItem(id, label, uri);
    item.label = label;
    if (item.range?.start.line !== line) {
      item.range = new vscode.Range(line, 0, line, 0);
    }
    return item;
  }

  /** What a code lens, a panel row or a command argument points at, run like a gutter click. */
  async runCommand(arg: RunTarget | PanelNode | undefined): Promise<void> {
    const target = isPanelNode(arg) ? targetOf(arg) : (arg as RunTarget | undefined);
    if (!target?.path) {
      void vscode.window.showWarningMessage('Cucumber Java: choose a feature, a scenario or a runner class to run.');
      return;
    }
    const source = new vscode.CancellationTokenSource();
    try {
      if (target.kind === 'runner') {
        const root = rootOf(vscode.Uri.file(target.path));
        if (!root) {
          void vscode.window.showErrorMessage('Cucumber Java: open the project folder first.');
          return;
        }
        // Everything the runner class executes may report a result.
        const cases = this.casesUnder(root);
        const run = this.controller.createTestRun(new vscode.TestRunRequest(cases), target.runnerClass);
        const outcome = await this.runner.execute({
          folderRoot: root,
          targets: [target],
          label: target.runnerClass ?? 'runner',
          token: run.token,
        });
        this.report(run, cases, outcome, true);
        run.end();
        return;
      }
      const uri = vscode.Uri.file(target.path);
      const file = this.controller.items.get(uri.toString());
      let item = file;
      if (target.kind === 'scenario' && file) {
        item = undefined;
        file.children.forEach(child => {
          if (child.range?.start.line === target.line) {
            item = child;
          }
        });
      }
      if (item) {
        await this.run(new vscode.TestRunRequest([item]), source.token, false);
        return;
      }
      // Not indexed (yet): run it anyway, without results in the editor.
      const root = rootOf(uri);
      if (!root) {
        void vscode.window.showErrorMessage('Cucumber Java: open the project folder first.');
        return;
      }
      await this.runner.execute({ folderRoot: root, targets: [target], label: path.basename(target.path) });
    } finally {
      source.dispose();
    }
  }

  private casesUnder(root: string): vscode.TestItem[] {
    const cases: vscode.TestItem[] = [];
    this.controller.items.forEach(file => {
      if (file.uri && rootOf(file.uri) === root) {
        file.children.forEach(child => cases.push(child));
      }
    });
    return cases;
  }

  private plan(request: vscode.TestRunRequest): Map<string, Group> {
    const excluded = new Set(request.exclude ?? []);
    let included: vscode.TestItem[] = [...(request.include ?? [])];
    if (!request.include) {
      this.controller.items.forEach(item => included.push(item));
    }
    // A scenario whose feature is also selected runs with the feature.
    included = included.filter(item => !excluded.has(item) && !(item.parent && included.includes(item.parent)));

    const groups = new Map<string, Group>();
    for (const item of included) {
      const uri = item.uri;
      const root = uri && rootOf(uri);
      if (!uri || !root) {
        continue;
      }
      const group = groups.get(root) ?? { targets: [], cases: [] };
      groups.set(root, group);
      const children: vscode.TestItem[] = [];
      item.children.forEach(child => children.push(child));
      const wanted = children.filter(child => !excluded.has(child));
      const scenario = (s: vscode.TestItem): RunTarget => ({ kind: 'scenario', path: uri.fsPath, line: s.range?.start.line });
      if (item.parent) {
        group.targets.push(scenario(item));
        group.cases.push(item);
      } else if (wanted.length === children.length) {
        group.targets.push({ kind: 'feature', path: uri.fsPath });
        group.cases.push(...(children.length ? children : [item]));
      } else {
        group.targets.push(...wanted.map(scenario));
        group.cases.push(...wanted);
      }
    }
    return groups;
  }

  private async run(request: vscode.TestRunRequest, token: vscode.CancellationToken, debug: boolean): Promise<void> {
    if (debug && !(await ensureJavaDebugger())) {
      return;
    }
    const groups = [...this.plan(request)].filter(([, group]) => group.targets.length > 0);
    const run = this.controller.createTestRun(request);
    groups.forEach(([, group]) => group.cases.forEach(item => run.enqueued(item)));
    try {
      for (const [root, group] of groups) {
        if (token.isCancellationRequested || run.token.isCancellationRequested) {
          break;
        }
        const files = new Set(group.targets.map(t => t.path));
        const label = files.size === 1 ? path.basename(group.targets[0].path) : `${files.size} features`;
        group.cases.forEach(item => run.started(item));
        const session = debug ? this.debugSession(root) : undefined;
        const cancel = new vscode.CancellationTokenSource();
        const listeners = [token, run.token].map(t => t.onCancellationRequested(() => cancel.cancel()));
        listeners.push(cancel.token.onCancellationRequested(() => void session?.stop()));
        try {
          if (session) {
            await session.syncBreakpoints();
          }
          const outcome = await this.runner.execute({
            folderRoot: root,
            targets: group.targets,
            label,
            token: cancel.token,
            debug: session && { attach: port => session.attach(port, label) },
          });
          this.report(run, group.cases, outcome, false);
        } finally {
          listeners.forEach(l => l.dispose());
          cancel.dispose();
          session?.dispose();
        }
      }
    } finally {
      run.end();
    }
  }

  private debugSession(root: string): CucumberDebug {
    const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(root));
    if (!folder) {
      throw new Error(`${root} is not a workspace folder`);
    }
    return new CucumberDebug(this.engine, folder, message => this.output.appendLine(`Cucumber Java: ${message}`));
  }

  /**
   * Sets each item's result from Cucumber's report. Without a report, the build's own result is
   * all there is. `partial` leaves items alone that the run did not execute.
   */
  private report(run: vscode.TestRun, cases: vscode.TestItem[], outcome: RunOutcome, partial: boolean): void {
    const found = new Map<vscode.TestItem, ScenarioResult[]>();
    for (const result of outcome.report ?? []) {
      // A Scenario Outline reports the line of each Examples row, below its own line.
      let best: vscode.TestItem | undefined;
      for (const item of cases) {
        const line = item.range?.start.line ?? 0;
        if (item.uri && isSameFeature(item.uri.fsPath, result.uri) && line <= result.line && line >= (best?.range?.start.line ?? 0)) {
          // Only if no unselected scenario sits between this item and the result.
          if (!this.hasScenarioBetween(item, result.line)) {
            best = item;
          }
        }
      }
      if (best) {
        found.set(best, [...(found.get(best) ?? []), result]);
      }
    }

    for (const item of cases) {
      const results = found.get(item);
      if (results) {
        const duration = results.reduce((sum, r) => sum + r.durationMs, 0);
        const failures = results.flatMap(r => r.failures);
        if (results.some(r => r.status === 'failed')) {
          run.failed(
            item,
            failures.map(f => {
              const message = new vscode.TestMessage(f.message);
              message.location = new vscode.Location(item.uri!, new vscode.Position(f.line ?? item.range?.start.line ?? 0, 0));
              return message;
            }),
            duration,
          );
        } else if (results.every(r => r.status === 'skipped')) {
          run.skipped(item);
        } else {
          run.passed(item, duration);
        }
      } else if (partial) {
        continue;
      } else if (outcome.kind === 'cancelled' || outcome.kind === 'notStarted' || outcome.report) {
        run.skipped(item);
      } else if (outcome.kind === 'passed') {
        run.passed(item);
      } else {
        run.errored(item, new vscode.TestMessage(`${outcome.message}. No per-scenario result; see the run terminal.`));
      }
    }
  }

  private hasScenarioBetween(item: vscode.TestItem, line: number): boolean {
    const start = item.range?.start.line ?? 0;
    let between = false;
    item.parent?.children.forEach(other => {
      const at = other.range?.start.line ?? 0;
      between ||= at > start && at <= line;
    });
    return between;
  }

  dispose(): void {
    this.disposables.forEach(d => d.dispose());
  }
}
