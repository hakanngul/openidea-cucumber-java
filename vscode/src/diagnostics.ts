// Feature diagnostics: ambiguous steps, Scenario Outline and data-table checks, and (when the
// index is complete and the setting allows it) undefined steps.

import * as vscode from 'vscode';
import { CucumberEngine } from './engine';
import { FEATURE_LANGUAGES, toRange } from './language';
import { rootOf } from './workspaceIndex';

export const DIAGNOSTIC_SOURCE = 'Cucumber Java';

export class DiagnosticsController implements vscode.Disposable {
  private readonly collection = vscode.languages.createDiagnosticCollection(DIAGNOSTIC_SOURCE);
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    private readonly engine: CucumberEngine,
    private readonly isIndexReady: () => boolean,
  ) {
    this.disposables.push(
      vscode.workspace.onDidOpenTextDocument(doc => this.refresh(doc)),
      vscode.workspace.onDidChangeTextDocument(e => this.schedule(e.document)),
      vscode.workspace.onDidCloseTextDocument(doc => this.collection.delete(doc.uri)),
    );
  }

  /** Re-checks every open feature file, e.g. after the step index changed. */
  refreshOpenFeatures(): void {
    for (const doc of vscode.workspace.textDocuments) {
      this.refresh(doc);
    }
  }

  private schedule(doc: vscode.TextDocument): void {
    const key = doc.uri.toString();
    const pending = this.timers.get(key);
    if (pending) {
      clearTimeout(pending);
    }
    this.timers.set(
      key,
      setTimeout(() => {
        this.timers.delete(key);
        this.refresh(doc);
      }, 250),
    );
  }

  refresh(doc: vscode.TextDocument): void {
    if (!FEATURE_LANGUAGES.includes(doc.languageId) || doc.uri.scheme !== 'file') {
      return;
    }
    const reportUndefined = this.isIndexReady() && vscode.workspace.getConfiguration('cucumberJava').get<boolean>('reportUndefinedSteps', true);
    const found = this.engine.diagnostics(doc.uri.fsPath, doc.languageId, doc.getText(), rootOf(doc.uri), reportUndefined);
    this.collection.set(
      doc.uri,
      found.map(d => {
        const out = new vscode.Diagnostic(
          toRange(d.range),
          d.message,
          d.severity === 'error' ? vscode.DiagnosticSeverity.Error : vscode.DiagnosticSeverity.Warning,
        );
        out.code = d.code;
        out.source = DIAGNOSTIC_SOURCE;
        out.relatedInformation = d.related.map(
          r =>
            new vscode.DiagnosticRelatedInformation(
              new vscode.Location(vscode.Uri.file(r.path), new vscode.Position(r.line, 0)),
              r.message,
            ),
        );
        return out;
      }),
    );
  }

  dispose(): void {
    for (const timer of this.timers.values()) {
      clearTimeout(timer);
    }
    this.disposables.forEach(d => d.dispose());
    this.collection.dispose();
  }
}
