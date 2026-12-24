// Debugging: attaches the Java debugger to the test JVM, and turns breakpoints in feature files
// into temporary breakpoints in the matching step definitions.
//
// A step definition is often used by several steps, so each time a temporary breakpoint is hit
// the running step's feature line is read from Cucumber's PickleStepTestStep on the stack (plain
// debug adapter `scopes`/`variables` requests). If that line has no breakpoint, the session is
// continued. If the line cannot be read, the session stays stopped.

import * as vscode from 'vscode';
import { CucumberEngine } from './engine';
import { methodBody } from './javaBody';
import { featureUriIn, isSameFeature } from './report';
import { textOf } from './workspaceIndex';

export const JAVA_DEBUGGER_ID = 'vscjava.vscode-java-debug';
const SESSION_KEY = '__cucumberJavaRun';

/** True when the Java debugger is installed; otherwise says so and offers to show it. */
export async function ensureJavaDebugger(): Promise<boolean> {
  if (vscode.extensions.getExtension(JAVA_DEBUGGER_ID)) {
    return true;
  }
  const show = 'Show Extension';
  void vscode.window
    .showErrorMessage(
      `Cucumber Java: debugging needs the "Debugger for Java" extension (${JAVA_DEBUGGER_ID}) and "Language Support for Java" (redhat.java). Install them, then debug again.`,
      show,
    )
    .then(choice => {
      if (choice === show) {
        void vscode.commands.executeCommand('workbench.extensions.search', `@id:${JAVA_DEBUGGER_ID}`);
      }
    });
  return false;
}

interface FeatureLine {
  path: string;
  /** 0-based step line. */
  line: number;
}

interface TempBreakpoint {
  uri: vscode.Uri;
  startLine: number;
  endLine: number;
  wanted: FeatureLine[];
  breakpoint: vscode.SourceBreakpoint;
}

/**
 * Keeps feature-file breakpoints on step lines. Anywhere else one covers the run icon (Feature and
 * Scenario lines) or could never be hit, so it is removed. Breakpoints in other files are never
 * touched. Call once at activation; it also checks the breakpoints that already exist.
 */
export function keepBreakpointsOnSteps(engine: CucumberEngine): vscode.Disposable {
  const check = async (breakpoints: readonly vscode.Breakpoint[]) => {
    const stray: vscode.Breakpoint[] = [];
    for (const bp of breakpoints) {
      if (!(bp instanceof vscode.SourceBreakpoint) || !isFeatureBreakpoint(bp)) {
        continue;
      }
      const uri = bp.location.uri;
      try {
        if (!engine.stepLines(uri.fsPath, await textOf(uri)).includes(bp.location.range.start.line)) {
          stray.push(bp);
        }
      } catch {
        // The file cannot be read; leave its breakpoint alone.
      }
    }
    if (stray.length > 0) {
      vscode.debug.removeBreakpoints(stray);
      vscode.window.setStatusBarMessage('Cucumber Java: breakpoints go on step lines only.', 4000);
    }
  };
  const listener = vscode.debug.onDidChangeBreakpoints(event => void check([...event.added, ...event.changed]));
  void check(vscode.debug.breakpoints);
  return listener;
}

interface StackFrame {
  id: number;
  name: string;
  line: number;
  source?: { path?: string };
}

interface Variable {
  name: string;
  value: string;
  variablesReference: number;
}

export class CucumberDebug implements vscode.Disposable {
  private temp: TempBreakpoint[] = [];
  private session: vscode.DebugSession | undefined;
  private readonly disposables: vscode.Disposable[] = [];
  private readonly id = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

  constructor(
    private readonly engine: CucumberEngine,
    private readonly folder: vscode.WorkspaceFolder,
    private readonly log: (message: string) => void,
  ) {
    this.disposables.push(
      vscode.debug.registerDebugAdapterTrackerFactory('java', {
        createDebugAdapterTracker: session => {
          if (session.configuration[SESSION_KEY] !== this.id) {
            return undefined;
          }
          this.session = session;
          return {
            onDidSendMessage: message => {
              if (message.type === 'event' && message.event === 'stopped' && message.body?.reason?.includes('breakpoint')) {
                void this.onBreakpoint(session, message.body.threadId).catch(err => this.log(`breakpoint filter: ${err}`));
              }
            },
          };
        },
      }),
      vscode.debug.onDidChangeBreakpoints(event => {
        const feature = (b: vscode.Breakpoint) => b instanceof vscode.SourceBreakpoint && isFeatureBreakpoint(b);
        if ([...event.added, ...event.removed, ...event.changed].some(feature)) {
          void this.syncBreakpoints();
        }
      }),
    );
  }

  private syncing: Promise<void> = Promise.resolve();

  /** Replaces the temporary Java breakpoints with ones for the current feature breakpoints. */
  syncBreakpoints(): Promise<void> {
    this.syncing = this.syncing.then(() => this.doSync()).catch(err => this.log(`breakpoints: ${err}`));
    return this.syncing;
  }

  private async doSync(): Promise<void> {
    const root = this.folder.uri.fsPath;
    const features = this.engine.tree(root).features ?? [];
    const found = new Map<string, TempBreakpoint & { source: vscode.SourceBreakpoint[] }>();

    for (const bp of vscode.debug.breakpoints) {
      if (!(bp instanceof vscode.SourceBreakpoint) || !bp.enabled || !isFeatureBreakpoint(bp)) {
        continue;
      }
      const file = bp.location.uri;
      const feature = features.find(f => f.path === file.fsPath);
      if (!feature) {
        continue;
      }
      const line = bp.location.range.start.line;
      const where = `${feature.file}:${line + 1}`;
      const text = await textOf(file);
      if (!this.engine.stepLines(file.fsPath, text).includes(line)) {
        continue;
      }
      const hits = this.engine.definitions(file.fsPath, 'gherkin', text, line, root);
      if (hits.length === 0) {
        this.log(`${where}: no step definition matches this step, so it cannot be stopped at.`);
      }
      for (const hit of hits) {
        const uri = vscode.Uri.file(hit.path);
        const body = methodBody(await textOf(uri), hit.line);
        if (!body) {
          this.log(`${where}: no method body found after ${hit.path}:${hit.line + 1}.`);
          continue;
        }
        const key = `${uri.fsPath}:${body.line}`;
        const entry = found.get(key);
        if (entry) {
          entry.wanted.push({ path: file.fsPath, line });
          entry.source.push(bp);
        } else {
          found.set(key, {
            uri,
            startLine: body.line,
            endLine: body.endLine,
            wanted: [{ path: file.fsPath, line }],
            source: [bp],
            breakpoint: undefined as unknown as vscode.SourceBreakpoint,
          });
        }
      }
    }

    const previous = this.temp.map(t => t.breakpoint);
    if (previous.length > 0) {
      vscode.debug.removeBreakpoints(previous);
    }
    const added: TempBreakpoint[] = [];
    for (const entry of found.values()) {
      const taken = vscode.debug.breakpoints.some(
        b =>
          b instanceof vscode.SourceBreakpoint &&
          b.enabled &&
          b.location.uri.fsPath === entry.uri.fsPath &&
          b.location.range.start.line === entry.startLine,
      );
      // The user's own breakpoint on that line stays as it is and always stops.
      if (taken) {
        continue;
      }
      // Conditions and log messages are only unambiguous when one feature breakpoint maps here.
      const only = entry.source.length === 1 ? entry.source[0] : undefined;
      const breakpoint = new vscode.SourceBreakpoint(
        new vscode.Location(entry.uri, new vscode.Position(entry.startLine, 0)),
        true,
        only?.condition,
        only?.hitCondition,
        only?.logMessage,
      );
      added.push({ ...entry, breakpoint });
    }
    this.temp = added;
    if (added.length > 0) {
      vscode.debug.addBreakpoints(added.map(t => t.breakpoint));
    }
  }

  /** Attaches the Java debugger to the JVM that is waiting on `port`. */
  async attach(port: number, label: string): Promise<boolean> {
    return vscode.debug.startDebugging(this.folder, {
      type: 'java',
      name: `Cucumber Java: ${label}`,
      request: 'attach',
      hostName: '127.0.0.1',
      port,
      [SESSION_KEY]: this.id,
    });
  }

  async stop(): Promise<void> {
    if (this.session) {
      await vscode.debug.stopDebugging(this.session);
    }
  }

  private async onBreakpoint(session: vscode.DebugSession, threadId: number): Promise<void> {
    const { stackFrames } = (await session.customRequest('stackTrace', { threadId, startFrame: 0, levels: 80 })) as {
      stackFrames: StackFrame[];
    };
    const top = stackFrames[0];
    const hit = this.temp.find(
      t => top?.source?.path === t.uri.fsPath && top.line - 1 >= t.startLine && top.line - 1 <= t.endLine,
    );
    if (!hit) {
      return;
    }
    const running = await this.runningStep(session, stackFrames);
    if (!running) {
      this.log('could not tell which feature step is running, so the debugger stays stopped here.');
      return;
    }
    if (!hit.wanted.some(w => w.line === running.line && (!running.uri || isSameFeature(w.path, running.uri)))) {
      this.log(
        `continuing: line ${running.line + 1} of ${running.uri ?? 'the feature'} is running; breakpoints are on ` +
          hit.wanted.map(w => `${w.path}:${w.line + 1}`).join(', '),
      );
      await session.customRequest('continue', { threadId });
    }
  }

  /** The feature URI and 0-based line of the step Cucumber is executing on this stack. */
  private async runningStep(
    session: vscode.DebugSession,
    frames: StackFrame[],
  ): Promise<{ uri: string | undefined; line: number } | undefined> {
    const variables = async (reference: number) =>
      ((await session.customRequest('variables', { variablesReference: reference })) as { variables: Variable[] }).variables;
    const child = async (reference: number, name: string) => (await variables(reference)).find(v => v.name === name);

    for (const frame of frames.filter(f => /TestStep\.run\b/.test(f.name))) {
      const { scopes } = (await session.customRequest('scopes', { frameId: frame.id })) as {
        scopes: { variablesReference: number }[];
      };
      const self = scopes[0] && (await child(scopes[0].variablesReference, 'this'));
      if (!self) {
        continue;
      }
      const fields = await variables(self.variablesReference);
      const step = fields.find(v => v.name === 'step');
      const location = step && (await child(step.variablesReference, 'location'));
      const line = location && (await child(location.variablesReference, 'line'));
      // Shown as `6`, or as `Long@12 6` when boxed.
      const number = line && /(\d+)\s*$/.exec(line.value);
      if (number) {
        const uri = fields.find(v => v.name === 'uri');
        // java.net.URI keeps its full text in the `string` field.
        const text = uri && uri.variablesReference ? await child(uri.variablesReference, 'string') : uri;
        return { uri: text && featureUriIn(text.value), line: Number(number[1]) - 1 };
      }
    }
    return undefined;
  }

  dispose(): void {
    this.disposables.forEach(d => d.dispose());
    if (this.temp.length > 0) {
      vscode.debug.removeBreakpoints(this.temp.map(t => t.breakpoint));
      this.temp = [];
    }
  }
}

function isFeatureBreakpoint(breakpoint: vscode.SourceBreakpoint): boolean {
  return /\.feature$/i.test(breakpoint.location.uri.fsPath);
}
