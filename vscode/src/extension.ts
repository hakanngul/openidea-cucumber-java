// Cucumber Java for VS Code: activation, providers, the Cucumber view and commands.
// The parsing, matching and formatting logic is the Rust engine in engine/ (compiled to wasm).

import * as path from 'path';
import * as vscode from 'vscode';
import { CucumberDebug, keepBreakpointsOnSteps } from './debug';
import { CucumberEngine, RunTarget } from './engine';
import { DiagnosticsController } from './diagnostics';
import {
  FEATURES,
  GherkinFormatter,
  GherkinSymbolProvider,
  JAVA_LIKE,
  PlaceholderHighlightProvider,
  RunLensProvider,
  StepCompletionProvider,
  StepDefinitionProvider,
  StepHoverProvider,
} from './language';
import { CucumberPanel, PanelNode, VIEW_ID } from './panel';
import { CucumberRunner } from './runner';
import { CucumberTests } from './testing';
import { CREATE_STEPS_COMMAND, CreateStepsCodeActions, createStepDefinitions } from './steps';
import { WorkspaceIndex } from './workspaceIndex';

const COMMANDS = {
  refresh: 'cucumberJava.refresh',
  reveal: 'cucumberJava.reveal',
  runTarget: 'cucumberJava.runTarget',
  openLocation: 'cucumberJava.openLocation',
} as const;

interface Location {
  path: string;
  line: number;
}

/** Puts the cursor on a line (at its first character), as a click in the panel should. */
async function openAtLine(filePath: string, line: number): Promise<void> {
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(filePath));
  const editor = await vscode.window.showTextDocument(doc, { preview: true });
  const target = Math.min(Math.max(0, line), doc.lineCount - 1);
  const column = doc.lineAt(target).firstNonWhitespaceCharacterIndex;
  const pos = new vscode.Position(target, column);
  editor.selection = new vscode.Selection(pos, pos);
  editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
}

/** What `activate` returns, for the extension's own tests. */
export interface CucumberJavaApi {
  controller: vscode.TestController;
  createDebug(folder: vscode.WorkspaceFolder): CucumberDebug;
}

export function activate(context: vscode.ExtensionContext): CucumberJavaApi {
  const output = vscode.window.createOutputChannel('Cucumber Java');
  const engine = CucumberEngine.load(path.join(context.extensionPath, 'dist', 'engine.wasm'));
  const index = new WorkspaceIndex(engine);
  const isReady = () => index.isReady;
  const lenses = new RunLensProvider(engine);
  const panel = new CucumberPanel(engine);
  const diagnostics = new DiagnosticsController(engine, isReady);
  const runner = new CucumberRunner(engine, output);
  const tests = new CucumberTests(engine, runner, output, () => vscode.commands.executeCommand(COMMANDS.refresh));

  context.subscriptions.push(
    output,
    index,
    lenses,
    panel,
    diagnostics,
    runner,
    tests,
    keepBreakpointsOnSteps(engine),
    vscode.languages.registerCompletionItemProvider(FEATURES, new StepCompletionProvider(engine), '@'),
    vscode.languages.registerHoverProvider(FEATURES, new StepHoverProvider(engine)),
    vscode.languages.registerDefinitionProvider(FEATURES, new StepDefinitionProvider(engine)),
    vscode.languages.registerDocumentFormattingEditProvider(FEATURES, new GherkinFormatter(engine)),
    vscode.languages.registerDocumentHighlightProvider(FEATURES, new PlaceholderHighlightProvider(engine)),
    vscode.languages.registerDocumentSymbolProvider(FEATURES, new GherkinSymbolProvider(engine)),
    vscode.languages.registerCodeLensProvider([...FEATURES, ...JAVA_LIKE], lenses),
    vscode.languages.registerCodeActionsProvider(FEATURES, new CreateStepsCodeActions(engine, isReady), {
      providedCodeActionKinds: CreateStepsCodeActions.providedCodeActionKinds,
    }),
    vscode.window.onDidChangeActiveTextEditor(() => panel.refresh()),
    index.onDidChange(() => {
      panel.refresh();
      lenses.refresh();
      tests.refresh();
      diagnostics.refreshOpenFeatures();
    }),
    vscode.commands.registerCommand(COMMANDS.refresh, () => refreshIndex(index, panel)),
    vscode.commands.registerCommand(COMMANDS.reveal, () => vscode.commands.executeCommand(`${VIEW_ID}.focus`)),
    vscode.commands.registerCommand(COMMANDS.runTarget, (arg?: RunTarget | PanelNode) => tests.runCommand(arg)),
    vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration('cucumberJava.codeLens.enabled')) {
        lenses.refresh();
      }
    }),
    vscode.commands.registerCommand(COMMANDS.openLocation, (arg: Location | undefined) => {
      if (arg?.path) {
        return openAtLine(arg.path, arg.line ?? 0);
      }
      return undefined;
    }),
    vscode.commands.registerCommand(CREATE_STEPS_COMMAND, (uri: string, startLine: number, endLine: number) =>
      createStepDefinitions(engine, uri, startLine, endLine).catch(err =>
        vscode.window.showErrorMessage(`Cucumber Java: ${err instanceof Error ? err.message : String(err)}`),
      ),
    ),
  );

  // The first scan runs in the background; the view and diagnostics fill in when it finishes.
  void refreshIndex(index, panel, false);
  return {
    controller: tests.controller,
    createDebug: folder => new CucumberDebug(engine, folder, message => output.appendLine(`Cucumber Java: ${message}`)),
  };
}

/** Rebuilds the whole index. `announce` shows the result, as the Refresh command does. */
async function refreshIndex(index: WorkspaceIndex, panel: CucumberPanel, announce = true): Promise<void> {
  const counts = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Window, title: 'Cucumber Java: indexing project' },
    () => index.scanAll(),
  );
  panel.refresh();
  if (announce) {
    void vscode.window.showInformationMessage(
      `Cucumber Java: indexed ${counts.features} feature file(s) and ${counts.definitions} step definition(s).`,
    );
  }
}

export function deactivate(): void {
  // Everything is registered in context.subscriptions and disposed by VS Code.
}
