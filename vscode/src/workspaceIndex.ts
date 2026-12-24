// Keeps the engine's project index current: a full scan of each workspace folder, file watchers
// for changes on disk, and the text of open editors (which may be unsaved).

import * as vscode from 'vscode';
import { CucumberEngine } from './engine';

export const INDEX_GLOB = '**/*.{feature,java,kt}';
const EXCLUDE = '**/{node_modules,target,build,out,bin,.git,.gradle,.idea,.vscode-test}/**';
const MAX_FILES = 20000;
const BATCH = 64;

const decoder = new TextDecoder();

/** Text of a file, preferring an open editor's (possibly unsaved) text. */
export async function textOf(uri: vscode.Uri): Promise<string> {
  const open = vscode.workspace.textDocuments.find(d => d.uri.toString() === uri.toString());
  if (open) {
    return open.getText();
  }
  return decoder.decode(await vscode.workspace.fs.readFile(uri));
}

/** The workspace folder that contains `uri`, as a path, or `undefined` outside any folder. */
export function rootOf(uri: vscode.Uri): string | undefined {
  return vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath;
}

export function isIndexable(uri: vscode.Uri): boolean {
  return uri.scheme === 'file' && /\.(feature|java|kt)$/i.test(uri.fsPath);
}

export class WorkspaceIndex implements vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<void>();
  /** Fires after the index changed: a scan finished, a file changed or was removed. */
  readonly onDidChange = this.changed.event;

  private ready = false;
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly disposables: vscode.Disposable[] = [];

  constructor(private readonly engine: CucumberEngine) {
    const watcher = vscode.workspace.createFileSystemWatcher(INDEX_GLOB);
    this.disposables.push(
      watcher,
      watcher.onDidCreate(uri => void this.reindexFile(uri)),
      watcher.onDidChange(uri => void this.reindexFile(uri)),
      watcher.onDidDelete(uri => this.forgetFile(uri)),
      vscode.workspace.onDidChangeTextDocument(event => {
        const doc = event.document;
        if (!isIndexable(doc.uri)) {
          return;
        }
        // Unsaved edits are indexed as the user types, so completion sees new steps at once.
        this.debounce(doc.uri.fsPath, () => {
          this.engine.index(doc.uri.fsPath, doc.getText());
          this.changed.fire();
        }, 300);
      }),
    );
  }

  /** True once a full scan has finished, so "undefined step" checks can be trusted. */
  get isReady(): boolean {
    return this.ready;
  }

  /** Scans every workspace folder. Resolves when the index is complete. */
  async scanAll(): Promise<{ features: number; definitions: number }> {
    const folders = vscode.workspace.workspaceFolders ?? [];
    for (const folder of folders) {
      await this.scanFolder(folder);
    }
    this.ready = true;
    this.changed.fire();
    const counts = this.engine.counts(undefined);
    return { features: counts.features, definitions: counts.definitions };
  }

  /** Rebuilds the index of one folder from its files. */
  async scanFolder(folder: vscode.WorkspaceFolder): Promise<void> {
    const root = folder.uri.fsPath;
    this.engine.removeRoot(root);
    const uris = await vscode.workspace.findFiles(new vscode.RelativePattern(folder, INDEX_GLOB), EXCLUDE, MAX_FILES);
    for (let i = 0; i < uris.length; i += BATCH) {
      const batch = uris.slice(i, i + BATCH);
      const texts = await Promise.all(batch.map(uri => textOf(uri).catch(() => undefined)));
      batch.forEach((uri, n) => {
        const text = texts[n];
        if (text !== undefined) {
          this.engine.index(uri.fsPath, text);
        }
      });
    }
  }

  private async reindexFile(uri: vscode.Uri): Promise<void> {
    if (!isIndexable(uri)) {
      return;
    }
    try {
      this.engine.index(uri.fsPath, await textOf(uri));
      this.changed.fire();
    } catch {
      // The file vanished between the event and the read; the delete event handles it.
    }
  }

  private forgetFile(uri: vscode.Uri): void {
    if (!isIndexable(uri)) {
      return;
    }
    this.engine.forget(uri.fsPath);
    this.changed.fire();
  }

  private debounce(key: string, fn: () => void, ms: number): void {
    const pending = this.timers.get(key);
    if (pending) {
      clearTimeout(pending);
    }
    this.timers.set(
      key,
      setTimeout(() => {
        this.timers.delete(key);
        fn();
      }, ms),
    );
  }

  dispose(): void {
    for (const timer of this.timers.values()) {
      clearTimeout(timer);
    }
    this.timers.clear();
    this.disposables.forEach(d => d.dispose());
    this.changed.dispose();
  }
}
