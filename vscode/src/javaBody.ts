// Finds where a debugger can stop inside the method that follows a step annotation. No VS Code
// API, so the unit tests can run it with plain Node.

export interface MethodBody {
  /** 0-based line of the first statement (the closing brace for an empty method). */
  line: number;
  /** 0-based line of the method's closing brace. */
  endLine: number;
}

/** The source with comments, strings and character literals blanked, keeping every line. */
function blank(source: string): string {
  return source.replace(
    /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"""[\s\S]*?"""|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g,
    match => match.replace(/[^\n]/g, ' '),
  );
}

/** The body of the first method at or after `annotationLine`, or undefined if there is none. */
export function methodBody(source: string, annotationLine: number): MethodBody | undefined {
  const code = blank(source.replace(/\r/g, ''));
  const lines = code.split('\n');
  if (annotationLine < 0 || annotationLine >= lines.length) {
    return undefined;
  }
  const lineAt = (offset: number) => code.slice(0, offset).split('\n').length - 1;
  const start = lines.slice(0, annotationLine).reduce((sum, l) => sum + l.length + 1, 0);

  let parens = 0;
  for (let i = start; i < code.length; i++) {
    const c = code[i];
    if (c === '(') {
      parens++;
    } else if (c === ')') {
      parens--;
    } else if (parens === 0 && c === '=') {
      // A Kotlin expression body: `fun x() = call()`.
      const rest = code.slice(i + 1).search(/\S/);
      const line = lineAt(rest < 0 ? i : i + 1 + rest);
      return { line, endLine: line };
    } else if (parens === 0 && c === '{') {
      let depth = 1;
      let end = i + 1;
      for (; end < code.length && depth > 0; end++) {
        depth += code[end] === '{' ? 1 : code[end] === '}' ? -1 : 0;
      }
      if (depth > 0) {
        return undefined;
      }
      const first = code.slice(i + 1).search(/\S/);
      return { line: lineAt(i + 1 + first), endLine: lineAt(end - 1) };
    }
  }
  return undefined;
}
