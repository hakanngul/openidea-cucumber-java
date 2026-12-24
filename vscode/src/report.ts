// Reads Cucumber's JSON report into one result per executed scenario. No VS Code API, so the unit
// tests can run it with plain Node.

export type ScenarioStatus = 'passed' | 'failed' | 'skipped';

export interface StepFailure {
  /** 0-based line of the step in the feature file; undefined for a hook. */
  line: number | undefined;
  message: string;
}

export interface ScenarioResult {
  /** The report's feature URI without its scheme, e.g. `features/login.feature`. */
  uri: string;
  /** 0-based line of the scenario, or of the Examples row for a Scenario Outline. */
  line: number;
  name: string;
  status: ScenarioStatus;
  durationMs: number;
  failures: StepFailure[];
}

interface JsonStep {
  line?: number;
  keyword?: string;
  name?: string;
  result?: { status?: string; duration?: number; error_message?: string };
}

interface JsonElement {
  type?: string;
  line?: number;
  name?: string;
  before?: JsonStep[];
  after?: JsonStep[];
  steps?: JsonStep[];
}

/** `classpath:features/a.feature` or `file:/x/a.feature` as a plain path with forward slashes. */
export function reportPath(uri: string): string {
  let out = uri.replace(/^(classpath|file):/, '').replace(/\\/g, '/');
  try {
    out = decodeURIComponent(out);
  } catch {
    // Not percent-encoded.
  }
  return out.replace(/^\/{2,}/, '/').replace(/^\/(?=[A-Za-z]:)/, '').replace(/^\.\//, '');
}

/** The feature URI inside a debugger's rendering of a value, e.g. `"classpath:features/a.feature"`. */
export function featureUriIn(value: string): string | undefined {
  return /(?:classpath|file):[^"]*\.feature/.exec(value)?.[0];
}

/** Whether a report path names this file. */
export function isSameFeature(fsPath: string, uri: string): boolean {
  const file = fsPath.replace(/\\/g, '/');
  const wanted = reportPath(uri);
  return file === wanted || file.endsWith(`/${wanted.replace(/^\//, '')}`);
}

export function parseCucumberReport(json: string): ScenarioResult[] {
  const features = JSON.parse(json) as { uri?: string; elements?: JsonElement[] }[];
  const results: ScenarioResult[] = [];
  for (const feature of features) {
    let background: JsonElement | undefined;
    for (const element of feature.elements ?? []) {
      if (element.type === 'background') {
        background = element;
        continue;
      }
      const stepsOf = [...(background?.steps ?? []), ...(element.steps ?? [])];
      const all = [...(element.before ?? []), ...stepsOf, ...(element.after ?? [])];
      background = undefined;

      let status: ScenarioStatus = 'passed';
      let nanos = 0;
      const failures: StepFailure[] = [];
      for (const step of all) {
        const state = step.result?.status ?? 'skipped';
        nanos += step.result?.duration ?? 0;
        if (state === 'failed' || state === 'undefined' || state === 'pending' || state === 'ambiguous') {
          status = 'failed';
          const title = step.name ? `${(step.keyword ?? '').trim()} ${step.name}`.trim() : 'Hook';
          failures.push({
            line: step.line === undefined ? undefined : step.line - 1,
            message: `${title}: ${state}${step.result?.error_message ? `\n${step.result.error_message}` : ''}`,
          });
        } else if (state !== 'passed' && status === 'passed') {
          status = 'skipped';
        }
      }
      results.push({
        uri: reportPath(feature.uri ?? ''),
        line: (element.line ?? 1) - 1,
        name: element.name ?? '',
        status,
        durationMs: nanos / 1e6,
        failures,
      });
    }
  }
  return results;
}
