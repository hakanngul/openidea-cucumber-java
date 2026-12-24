// The Cucumber view: features → Background → scenarios → steps, as in the OpenIDEA panel.
// A click on any row opens its line; the inline ▶ runs a feature or scenario and ↗ opens it.

import * as vscode from 'vscode';
import { CucumberEngine, RunTarget, TreeFeature, TreeMessage, TreeScenario, TreeStep } from './engine';
import { rootOf } from './workspaceIndex';

export const VIEW_ID = 'cucumberJava.steps';

export type PanelNode =
  | { readonly kind: 'message'; readonly text: string }
  | { readonly kind: 'feature'; readonly feature: TreeFeature }
  | { readonly kind: 'background'; readonly path: string; readonly line: number; readonly steps: TreeStep[] }
  | { readonly kind: 'scenario'; readonly path: string; readonly scenario: TreeScenario }
  | { readonly kind: 'step'; readonly path: string; readonly step: TreeStep };

/** Whether a command argument is a panel row (rather than a code lens target). */
export function isPanelNode(arg: unknown): arg is PanelNode {
  return typeof arg === 'object' && arg !== null && 'kind' in arg && ('feature' in arg || 'scenario' in arg || 'step' in arg || 'steps' in arg);
}

/** The run target of a panel row: a whole feature, or one scenario. */
export function targetOf(node: PanelNode): RunTarget | undefined {
  switch (node.kind) {
    case 'feature':
      return { kind: 'feature', path: node.feature.path };
    case 'scenario':
      return { kind: 'scenario', path: node.path, line: node.scenario.line };
    default:
      return undefined;
  }
}

function pathAndLine(node: PanelNode): { path: string; line: number } | undefined {
  switch (node.kind) {
    case 'feature':
      return { path: node.feature.path, line: node.feature.line };
    case 'background':
      return { path: node.path, line: node.line };
    case 'scenario':
      return { path: node.path, line: node.scenario.line };
    case 'step':
      return { path: node.path, line: node.step.line };
    default:
      return undefined;
  }
}

export class CucumberPanel implements vscode.TreeDataProvider<PanelNode>, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<PanelNode | undefined>();
  readonly onDidChangeTreeData = this.changed.event;
  private message: TreeMessage | undefined;
  private root: string | undefined;
  private readonly view: vscode.TreeView<PanelNode>;

  constructor(private readonly engine: CucumberEngine) {
    this.view = vscode.window.createTreeView<PanelNode>(VIEW_ID, {
      treeDataProvider: this,
      showCollapseAll: true,
    });
  }

  /** Rebuilds the tree from the index and redraws it. */
  refresh(): void {
    this.load();
    this.changed.fire(undefined);
  }

  /** Reads the tree for the folder of the active editor (or the first folder). */
  private load(): void {
    const editor = vscode.window.activeTextEditor;
    this.root = (editor && rootOf(editor.document.uri)) ?? vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    this.message = this.root
      ? this.engine.tree(this.root)
      : { type: 'notice', text: 'Open a folder to see its Cucumber features.' };
    if (this.message.type === 'notice') {
      this.view.message = this.message.text;
      this.view.description = undefined;
    } else {
      this.view.message = undefined;
      this.view.description = this.message.status;
    }
  }

  getTreeItem(node: PanelNode): vscode.TreeItem {
    switch (node.kind) {
      case 'message': {
        const item = new vscode.TreeItem(node.text, vscode.TreeItemCollapsibleState.None);
        item.iconPath = new vscode.ThemeIcon('info');
        return item;
      }
      case 'feature': {
        const item = new vscode.TreeItem(node.feature.name, vscode.TreeItemCollapsibleState.Expanded);
        item.description = node.feature.file;
        item.tooltip = node.feature.file;
        item.iconPath = new vscode.ThemeIcon('book');
        item.contextValue = 'cucumberFeature';
        item.command = { command: 'cucumberJava.openLocation', title: 'Open', arguments: [pathAndLine(node)] };
        return item;
      }
      case 'background': {
        const item = new vscode.TreeItem('Background', vscode.TreeItemCollapsibleState.Collapsed);
        item.iconPath = new vscode.ThemeIcon('symbol-namespace');
        item.command = { command: 'cucumberJava.openLocation', title: 'Open', arguments: [pathAndLine(node)] };
        return item;
      }
      case 'scenario': {
        const item = new vscode.TreeItem(
          `${node.scenario.keyword}: ${node.scenario.name}`,
          vscode.TreeItemCollapsibleState.Collapsed,
        );
        item.description = `${node.scenario.steps.length} steps`;
        item.iconPath = new vscode.ThemeIcon('beaker');
        item.contextValue = 'cucumberScenario';
        item.command = { command: 'cucumberJava.openLocation', title: 'Open', arguments: [pathAndLine(node)] };
        return item;
      }
      case 'step': {
        const item = new vscode.TreeItem(`${node.step.keyword} ${node.step.text}`, vscode.TreeItemCollapsibleState.None);
        item.description = `:${node.step.line + 1}`;
        item.iconPath = new vscode.ThemeIcon('symbol-string');
        item.command = { command: 'cucumberJava.openLocation', title: 'Open', arguments: [pathAndLine(node)] };
        return item;
      }
    }
  }

  getChildren(node?: PanelNode): PanelNode[] {
    if (!node) {
      if (!this.message) {
        this.load();
      }
      const message = this.message;
      if (!message || message.type === 'notice') {
        return [];
      }
      return (message.features ?? []).map(feature => ({ kind: 'feature', feature }));
    }
    switch (node.kind) {
      case 'feature': {
        const children: PanelNode[] = [];
        const f = node.feature;
        if (f.background) {
          children.push({ kind: 'background', path: f.path, line: f.background.line, steps: f.background.steps });
        }
        for (const scenario of f.scenarios) {
          children.push({ kind: 'scenario', path: f.path, scenario });
        }
        return children;
      }
      case 'background':
        return node.steps.map(step => ({ kind: 'step', path: node.path, step }));
      case 'scenario':
        return node.scenario.steps.map(step => ({ kind: 'step', path: node.path, step }));
      default:
        return [];
    }
  }

  getParent(): PanelNode | undefined {
    return undefined;
  }

  /** The folder the panel currently shows, if any. */
  get currentRoot(): string | undefined {
    return this.root;
  }

  dispose(): void {
    this.view.dispose();
    this.changed.dispose();
  }
}
