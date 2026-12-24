// Language features for Gherkin, and run lenses for Gherkin and Cucumber runner classes.
// Each provider asks the engine and maps its JSON to VS Code types.

import * as vscode from 'vscode';
import { CucumberEngine, EngineSymbol, Range as EngRange } from './engine';
import { rootOf } from './workspaceIndex';

/** Feature files: our `gherkin` language, or `cucumber` (a common `files.associations` value). */
export const FEATURE_LANGUAGES = ['gherkin', 'cucumber'];
export const FEATURES: vscode.DocumentFilter[] = FEATURE_LANGUAGES.map(language => ({ language }));
export const JAVA_LIKE: vscode.DocumentFilter[] = [{ language: 'java' }, { language: 'kotlin' }];

export function toRange(r: EngRange): vscode.Range {
  return new vscode.Range(r.start.line, r.start.character, r.end.line, r.end.character);
}

export function fullRange(doc: vscode.TextDocument): vscode.Range {
  const last = doc.lineAt(Math.max(0, doc.lineCount - 1));
  return new vscode.Range(0, 0, last.lineNumber, last.text.length);
}

export class StepCompletionProvider implements vscode.CompletionItemProvider {
  constructor(private readonly engine: CucumberEngine) {}

  provideCompletionItems(doc: vscode.TextDocument, pos: vscode.Position): vscode.CompletionItem[] {
    const items = this.engine.complete(
      doc.uri.fsPath,
      doc.languageId,
      doc.getText(),
      { line: pos.line, character: pos.character },
      rootOf(doc.uri),
    );
    return items.map(item => {
      const kind =
        item.kind === 'method'
          ? vscode.CompletionItemKind.Method
          : item.kind === 'value'
            ? vscode.CompletionItemKind.Value
            : vscode.CompletionItemKind.Text;
      const out = new vscode.CompletionItem(item.label, kind);
      out.insertText = item.snippet ? new vscode.SnippetString(item.insertText) : item.insertText;
      out.range = toRange(item.range);
      out.filterText = item.filterText;
      out.sortText = item.sortText ?? undefined;
      out.detail = item.detail ?? undefined;
      if (item.documentation) {
        out.documentation = new vscode.MarkdownString(item.documentation);
      }
      return out;
    });
  }
}

export class StepHoverProvider implements vscode.HoverProvider {
  constructor(private readonly engine: CucumberEngine) {}

  provideHover(doc: vscode.TextDocument, pos: vscode.Position): vscode.Hover | undefined {
    const hover = this.engine.hover(doc.uri.fsPath, doc.languageId, doc.getText(), pos.line, rootOf(doc.uri));
    if (!hover) {
      return undefined;
    }
    return new vscode.Hover(new vscode.MarkdownString(hover.markdown), toRange(hover.range));
  }
}

/** Go to definition: a step in a feature jumps to the annotation of each matching definition. */
export class StepDefinitionProvider implements vscode.DefinitionProvider {
  constructor(private readonly engine: CucumberEngine) {}

  provideDefinition(doc: vscode.TextDocument, pos: vscode.Position): vscode.Location[] {
    return this.engine
      .definitions(doc.uri.fsPath, doc.languageId, doc.getText(), pos.line, rootOf(doc.uri))
      .map(hit => new vscode.Location(vscode.Uri.file(hit.path), new vscode.Position(hit.line, 0)));
  }
}

export class GherkinFormatter implements vscode.DocumentFormattingEditProvider {
  constructor(private readonly engine: CucumberEngine) {}

  provideDocumentFormattingEdits(doc: vscode.TextDocument, options: vscode.FormattingOptions): vscode.TextEdit[] {
    const text = doc.getText();
    const formatted = this.engine.format(text, options.tabSize, options.insertSpaces);
    if (formatted === text) {
      return [];
    }
    return [vscode.TextEdit.replace(fullRange(doc), formatted)];
  }
}

export class PlaceholderHighlightProvider implements vscode.DocumentHighlightProvider {
  constructor(private readonly engine: CucumberEngine) {}

  provideDocumentHighlights(doc: vscode.TextDocument, pos: vscode.Position): vscode.DocumentHighlight[] {
    return this.engine.highlights(doc.getText(), { line: pos.line, character: pos.character }).map(
      h =>
        new vscode.DocumentHighlight(
          toRange(h.range),
          h.kind === 'write' ? vscode.DocumentHighlightKind.Write : vscode.DocumentHighlightKind.Text,
        ),
    );
  }
}

const SYMBOL_KINDS: Record<EngineSymbol['kind'], vscode.SymbolKind> = {
  module: vscode.SymbolKind.Module,
  namespace: vscode.SymbolKind.Namespace,
  class: vscode.SymbolKind.Class,
  method: vscode.SymbolKind.Method,
  enum: vscode.SymbolKind.Enum,
};

export class GherkinSymbolProvider implements vscode.DocumentSymbolProvider {
  constructor(private readonly engine: CucumberEngine) {}

  provideDocumentSymbols(doc: vscode.TextDocument): vscode.DocumentSymbol[] {
    const flat = this.engine.symbols(doc.getText());
    // The engine lists parents before their children, so one pass builds the tree.
    const nodes = flat.map(s => {
      const node = new vscode.DocumentSymbol(
        s.name,
        s.detail,
        SYMBOL_KINDS[s.kind],
        toRange(s.range),
        toRange(s.selectionRange),
      );
      return node;
    });
    const roots: vscode.DocumentSymbol[] = [];
    flat.forEach((s, i) => {
      if (s.parent === null || s.parent === undefined) {
        roots.push(nodes[i]);
      } else {
        nodes[s.parent].children.push(nodes[i]);
      }
    });
    return roots;
  }
}

export class RunLensProvider implements vscode.CodeLensProvider {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses = this.changed.event;

  constructor(private readonly engine: CucumberEngine) {}

  refresh(): void {
    this.changed.fire();
  }

  provideCodeLenses(doc: vscode.TextDocument): vscode.CodeLens[] {
    // Feature files have run icons in the gutter; their lenses are opt-in.
    const feature = FEATURE_LANGUAGES.includes(doc.languageId) || doc.uri.fsPath.endsWith('.feature');
    if (feature && !vscode.workspace.getConfiguration('cucumberJava', doc.uri).get<boolean>('codeLens.enabled', false)) {
      return [];
    }
    return this.engine.lenses(doc.uri.fsPath, doc.languageId, doc.getText()).map(
      lens =>
        new vscode.CodeLens(toRange(lens.range), {
          title: `$(play) ${lens.title}`,
          command: 'cucumberJava.runTarget',
          arguments: [lens.target],
          tooltip: lens.title,
        }),
    );
  }

  dispose(): void {
    this.changed.dispose();
  }
}
