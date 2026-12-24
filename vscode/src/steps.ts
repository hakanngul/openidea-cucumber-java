// Quick fixes that create Java step definitions for undefined steps in the selection.

import * as vscode from 'vscode';
import { CucumberEngine, UndefinedStep } from './engine';
import { rootOf, textOf } from './workspaceIndex';

export const CREATE_STEPS_COMMAND = 'cucumberJava.createStepDefinitions';

function truncate(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length <= max ? text : `${chars.slice(0, max).join('')}…`;
}

export class CreateStepsCodeActions implements vscode.CodeActionProvider {
  static readonly providedCodeActionKinds = [vscode.CodeActionKind.QuickFix];

  constructor(
    private readonly engine: CucumberEngine,
    private readonly isIndexReady: () => boolean,
  ) {}

  provideCodeActions(doc: vscode.TextDocument, range: vscode.Range): vscode.CodeAction[] {
    const root = rootOf(doc.uri);
    if (!root || !this.isIndexReady()) {
      return [];
    }
    const steps = this.engine.undefinedSteps(doc.uri.fsPath, doc.getText(), range.start.line, range.end.line, root);
    if (steps.length === 0) {
      return [];
    }
    const args = [doc.uri.toString(), range.start.line, range.end.line];
    if (steps.length === 1) {
      const action = new vscode.CodeAction(
        `Cucumber Java: Create step definition for '${truncate(steps[0].text, 50)}'`,
        vscode.CodeActionKind.QuickFix,
      );
      action.command = { command: CREATE_STEPS_COMMAND, title: action.title, arguments: args };
      action.isPreferred = true;
      return [action];
    }
    const action = new vscode.CodeAction(
      `Cucumber Java: Create ${steps.length} undefined step definitions`,
      vscode.CodeActionKind.QuickFix,
    );
    action.command = { command: CREATE_STEPS_COMMAND, title: action.title, arguments: args };
    action.isPreferred = true;
    return [action];
  }
}

/**
 * Creates the definitions for the undefined steps in the given lines, in one workspace edit
 * (one undo step), then opens the Java file that received them.
 */
export async function createStepDefinitions(
  engine: CucumberEngine,
  uriText: string,
  startLine: number,
  endLine: number,
): Promise<void> {
  const uri = vscode.Uri.parse(uriText);
  const doc = await vscode.workspace.openTextDocument(uri);
  const root = rootOf(uri);
  if (!root) {
    throw new Error('Open a workspace folder that contains the feature file first.');
  }
  const steps: UndefinedStep[] = engine.undefinedSteps(uri.fsPath, doc.getText(), startLine, endLine, root);
  if (steps.length === 0) {
    void vscode.window.showInformationMessage('Cucumber Java: no undefined steps in the selection.');
    return;
  }
  const target = engine.stepTarget(uri.fsPath, root);
  const targetText = target ? await textOf(vscode.Uri.file(target)) : null;
  const result = engine.createSteps(uri.fsPath, root, steps, target, targetText);

  const edit = new vscode.WorkspaceEdit();
  if (result.newFile) {
    const newUri = vscode.Uri.file(result.newFile.path);
    edit.createFile(newUri, { ignoreIfExists: false });
    edit.insert(newUri, new vscode.Position(0, 0), result.newFile.text);
  } else if (target) {
    const targetUri = vscode.Uri.file(target);
    for (const e of result.edits) {
      edit.replace(
        targetUri,
        new vscode.Range(e.range.start.line, e.range.start.character, e.range.end.line, e.range.end.character),
        e.text,
      );
    }
  }
  const applied = await vscode.workspace.applyEdit(edit);
  if (!applied) {
    throw new Error('Cucumber Java: the step definitions could not be written.');
  }
  const openDoc = await vscode.workspace.openTextDocument(vscode.Uri.file(result.open));
  await vscode.window.showTextDocument(openDoc, { preview: false });
}
