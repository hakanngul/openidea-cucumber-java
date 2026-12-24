// Bridge to the Rust engine (engine/, compiled to wasm). The wasm module has no imports, so it
// is instantiated synchronously and each request is one JSON round trip through its memory.

import * as fs from 'fs';

export interface Position {
  line: number;
  character: number;
}

export interface Range {
  start: Position;
  end: Position;
}

export interface Related {
  path: string;
  line: number;
  message: string;
}

export interface EngineDiagnostic {
  range: Range;
  severity: 'error' | 'warning';
  message: string;
  code: string;
  related: Related[];
}

export interface EngineCompletion {
  label: string;
  kind: 'method' | 'text' | 'value';
  detail?: string | null;
  documentation?: string | null;
  insertText: string;
  snippet: boolean;
  filterText: string;
  sortText?: string | null;
  range: Range;
}

export interface EngineHover {
  markdown: string;
  range: Range;
}

export interface EngineHit {
  path: string;
  line: number;
  annotation: string;
  pattern: string;
  arguments: string[];
}

export interface EngineHighlight {
  range: Range;
  kind: 'text' | 'write';
}

export interface EngineSymbol {
  name: string;
  detail: string;
  kind: 'module' | 'namespace' | 'class' | 'method' | 'enum';
  range: Range;
  selectionRange: Range;
  parent: number | null;
}

export interface RunTarget {
  kind: 'feature' | 'scenario' | 'runner';
  path: string;
  line?: number;
  runnerClass?: string;
}

export interface EngineLens {
  range: Range;
  title: string;
  target: RunTarget;
}

export interface UndefinedStep {
  line: number;
  annotation: string;
  text: string;
}

export interface TextEditOut {
  range: Range;
  text: string;
}

export interface CreateStepsResult {
  edits: TextEditOut[];
  newFile: { path: string; text: string } | null;
  open: string;
}

export interface TreeStep {
  keyword: string;
  text: string;
  line: number;
}

export interface TreeScenario {
  keyword: string;
  name: string;
  line: number;
  steps: TreeStep[];
}

export interface TreeFeature {
  name: string;
  file: string;
  path: string;
  line: number;
  background: { line: number; steps: TreeStep[] } | null;
  scenarios: TreeScenario[];
}

export interface TreeMessage {
  type: 'tree' | 'notice';
  status?: string;
  features?: TreeFeature[];
  text?: string;
}

/** The engine returned an error for a request. */
export class EngineError extends Error {}

interface EngineExports {
  memory: WebAssembly.Memory;
  alloc(len: number): number;
  dealloc(ptr: number, len: number): void;
  call(ptr: number, len: number): bigint;
}

export class CucumberEngine {
  private readonly encoder = new TextEncoder();
  private readonly decoder = new TextDecoder();

  private constructor(private readonly exports: EngineExports) {}

  /** Compiles and instantiates the engine from a `.wasm` file. */
  static load(wasmPath: string): CucumberEngine {
    const bytes = fs.readFileSync(wasmPath);
    const module = new WebAssembly.Module(bytes);
    const instance = new WebAssembly.Instance(module, {});
    return new CucumberEngine(instance.exports as unknown as EngineExports);
  }

  /** Sends one JSON request and returns the parsed JSON response. */
  request<T>(op: string, body: Record<string, unknown> = {}): T {
    const input = this.encoder.encode(JSON.stringify({ op, ...body }));
    const inPtr = this.exports.alloc(input.length);
    new Uint8Array(this.exports.memory.buffer, inPtr, input.length).set(input);
    // `call` takes ownership of the input buffer.
    const packed = this.exports.call(inPtr, input.length);
    const outPtr = Number(packed >> 32n);
    const outLen = Number(packed & 0xffffffffn);
    const text = this.decoder.decode(new Uint8Array(this.exports.memory.buffer, outPtr, outLen));
    this.exports.dealloc(outPtr, outLen);
    const parsed = JSON.parse(text) as T & { error?: string };
    if (parsed && typeof parsed === 'object' && 'error' in parsed && parsed.error) {
      throw new EngineError(parsed.error);
    }
    return parsed as T;
  }

  index(path: string, text: string): void {
    this.request('index', { path, text });
  }

  forget(path: string): void {
    this.request('forget', { path });
  }

  removeRoot(root: string): void {
    this.request('remove', { root });
  }

  complete(path: string, language: string, text: string, pos: Position, root?: string): EngineCompletion[] {
    return this.request<{ items: EngineCompletion[] }>('complete', {
      path,
      language,
      text,
      line: pos.line,
      character: pos.character,
      root,
    }).items;
  }

  hover(path: string, language: string, text: string, line: number, root?: string): EngineHover | null {
    return this.request<{ hover: EngineHover | null }>('hover', { path, language, text, line, root }).hover;
  }

  definitions(path: string, language: string, text: string, line: number, root?: string): EngineHit[] {
    return this.request<{ definitions: EngineHit[] }>('definitions', { path, language, text, line, root }).definitions;
  }

  diagnostics(path: string, language: string, text: string, root: string | undefined, reportUndefined: boolean): EngineDiagnostic[] {
    return this.request<{ diagnostics: EngineDiagnostic[] }>('diagnostics', {
      path,
      language,
      text,
      root,
      reportUndefined,
    }).diagnostics;
  }

  format(text: string, tabSize: number, insertSpaces: boolean): string {
    return this.request<{ text: string }>('format', { text, tabSize, insertSpaces }).text;
  }

  highlights(text: string, pos: Position): EngineHighlight[] {
    return this.request<{ highlights: EngineHighlight[] }>('highlights', {
      text,
      line: pos.line,
      character: pos.character,
    }).highlights;
  }

  symbols(text: string): EngineSymbol[] {
    return this.request<{ symbols: EngineSymbol[] }>('symbols', { text }).symbols;
  }

  lenses(path: string, language: string, text: string): EngineLens[] {
    return this.request<{ lenses: EngineLens[] }>('lenses', { path, language, text }).lenses;
  }

  undefinedSteps(path: string, text: string, startLine: number, endLine: number, root?: string): UndefinedStep[] {
    return this.request<{ steps: UndefinedStep[] }>('undefined', { path, text, startLine, endLine, root }).steps;
  }

  /** The 0-based lines that hold a step (Background included; doc strings and tables are not). */
  stepLines(path: string, text: string): number[] {
    // Against a folder with no definitions, every step counts as undefined.
    return this.undefinedSteps(path, text, 0, 0xffffffff, '/no-such-folder').map(step => step.line);
  }

  stepTarget(path: string, root: string): string | null {
    return this.request<{ target: string | null }>('target', { path, root }).target;
  }

  createSteps(
    path: string,
    root: string,
    steps: UndefinedStep[],
    target: string | null,
    targetText: string | null,
  ): CreateStepsResult {
    return this.request<CreateStepsResult>('create', {
      path,
      root,
      steps,
      target,
      targetText,
    });
  }

  runArgs(tool: 'maven' | 'gradle', target: RunTarget, root?: string): string[] {
    return this.request<{ args: string[] }>('runArgs', {
      tool,
      path: target.path,
      line: target.line,
      runnerClass: target.runnerClass,
      root,
    }).args;
  }

  tree(root?: string): TreeMessage {
    return this.request<TreeMessage>('tree', { root });
  }

  counts(root?: string): { features: number; scenarios: number; definitions: number } {
    return this.request('counts', { root });
  }
}
