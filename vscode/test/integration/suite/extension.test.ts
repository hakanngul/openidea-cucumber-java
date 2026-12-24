// Extension-host tests on the sample Maven + Cucumber project (test/fixtures/sample-maven, copied
// to a temporary folder by runTest.ts). They use VS Code's own provider commands, so they exercise
// the registrations as an editor would.

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { CucumberJavaApi } from '../../../src/extension';

const EXTENSION_ID = 'testfly.cucumber-java';
const FIXTURE = process.env.CUCUMBER_JAVA_FIXTURE ?? '';
const WORK = process.env.CUCUMBER_JAVA_WORKDIR ?? '';
const FEATURE = path.join(FIXTURE, 'src', 'test', 'resources', 'features', 'login.feature');
const STEPS = path.join(FIXTURE, 'src', 'test', 'java', 'steps', 'LoginSteps.java');
const RUNNER = path.join(FIXTURE, 'src', 'test', 'java', 'com', 'acme', 'RunCucumberTest.java');

function diagnosticCode(d: vscode.Diagnostic): string | undefined {
  const code = d.code;
  return typeof code === 'object' && code !== null ? String(code.value) : code === undefined ? undefined : String(code);
}

async function waitFor<T>(what: string, probe: () => Promise<T | undefined> | T | undefined, timeoutMs = 30_000): Promise<T> {
  const started = Date.now();
  for (;;) {
    const value = await probe();
    if (value) {
      return value;
    }
    if (Date.now() - started > timeoutMs) {
      throw new Error(`timed out waiting for ${what}`);
    }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
}

/** The most recently created terminal with this name: earlier runs may still have theirs open. */
function newestRunTerminal(name: string): vscode.Terminal | undefined {
  return vscode.window.terminals.filter(t => t.name === name).pop();
}

async function openFeature(): Promise<vscode.TextDocument> {
  const doc = await vscode.workspace.openTextDocument(FEATURE);
  await vscode.window.showTextDocument(doc, { preview: false });
  return doc;
}

suite('Cucumber Java extension', function () {
  this.timeout(120_000);

  suiteSetup(async () => {
    assert.ok(FIXTURE, 'CUCUMBER_JAVA_FIXTURE is set by runTest.ts');
    const ext = vscode.extensions.getExtension(EXTENSION_ID);
    assert.ok(ext, `${EXTENSION_ID} is loaded in the test host`);
    await openFeature();
    await ext.activate();
    // The first index scan runs in the background; wait until undefined steps are reported.
    const doc = await vscode.workspace.openTextDocument(FEATURE);
    await waitFor('the project index', () =>
      vscode.languages.getDiagnostics(doc.uri).some(d => diagnosticCode(d) === 'undefined-step'),
    );
  });

  test('activates for feature files and registers its commands', async () => {
    const ext = vscode.extensions.getExtension(EXTENSION_ID);
    assert.ok(ext?.isActive, 'the extension is active');
    const commands = await vscode.commands.getCommands(true);
    for (const id of ['cucumberJava.refresh', 'cucumberJava.reveal', 'cucumberJava.runTarget', 'cucumberJava.createStepDefinitions']) {
      assert.ok(commands.includes(id), `${id} is registered`);
    }
  });

  test('a feature file opens with the Gherkin language', async () => {
    const doc = await vscode.workspace.openTextDocument(FEATURE);
    assert.equal(doc.languageId, 'gherkin');
  });

  test('completes step definitions from the Java sources as snippets', async () => {
    const doc = await vscode.workspace.openTextDocument({
      language: 'gherkin',
      content: 'Feature: X\n  Scenario: S\n    When the user logs in as\n',
    });
    const list = await vscode.commands.executeCommand<vscode.CompletionList>(
      'vscode.executeCompletionItemProvider',
      doc.uri,
      new vscode.Position(2, doc.lineAt(2).text.length),
    );
    const labels = list.items.map(i => (typeof i.label === 'string' ? i.label : i.label.label));
    const parameterized = 'the user logs in as "<string>" with password "<string>"';
    assert.ok(labels.includes(parameterized), labels.join(' | '));
    const snippet = list.items.find(i => i.label === parameterized);
    assert.ok(snippet?.insertText instanceof vscode.SnippetString, 'parameters are inserted as tab stops');
  });

  test('reports undefined steps and Scenario Outline problems', async () => {
    const doc = await openFeature();
    const diagnostics = vscode.languages.getDiagnostics(doc.uri);
    const undefinedSteps = diagnostics.filter(d => diagnosticCode(d) === 'undefined-step');
    assert.equal(undefinedSteps.length, 1, 'the outline\'s banner step is undefined');
    assert.match(undefinedSteps[0].message, /the banner says/);
    assert.equal(diagnostics.some(d => diagnosticCode(d) === 'ambiguous-step'), false);
  });

  test('formats a feature file (indentation, blank lines, tables)', async () => {
    const doc = await vscode.workspace.openTextDocument({
      language: 'gherkin',
      content: 'Feature:   Login\n\n\nScenario: S\n      Given   x\n|a|bb|\n|1|2|\n',
    });
    const edits = await vscode.commands.executeCommand<vscode.TextEdit[]>(
      'vscode.executeFormatDocumentProvider',
      doc.uri,
      { tabSize: 2, insertSpaces: true },
    );
    assert.ok(edits.length > 0, 'the formatter proposes edits');
    // VS Code returns minimal edits; applying them gives the formatted document.
    const edit = new vscode.WorkspaceEdit();
    edit.set(doc.uri, edits);
    assert.ok(await vscode.workspace.applyEdit(edit));
    const lines = doc.getText().split('\n');
    assert.ok(lines.includes('  Scenario: S'), lines.join('\n'));
    assert.ok(lines.includes('    Given x'), lines.join('\n'));
  });

  test('lists the features, scenarios and examples as document symbols', async () => {
    const doc = await openFeature();
    const symbols = await vscode.commands.executeCommand<vscode.DocumentSymbol[]>(
      'vscode.executeDocumentSymbolProvider',
      doc.uri,
    );
    const feature = symbols.find(s => s.name === 'Login');
    assert.ok(feature, 'the Feature is a top-level symbol');
    const names = feature.children.map(c => c.name);
    assert.ok(names.includes('Valid user reaches the home page'), names.join(' | '));
    assert.ok(names.includes('Login with different users'), names.join(' | '));
    const outline = feature.children.find(c => c.name === 'Login with different users');
    assert.equal(outline?.children.some(c => c.name === 'Examples'), true, 'Examples nest under their outline');
  });

  test('feature lenses are off by default and can be turned on; runner lenses stay', async () => {
    const doc = await openFeature();
    const off = await vscode.commands.executeCommand<vscode.CodeLens[]>('vscode.executeCodeLensProvider', doc.uri);
    assert.equal(off.length, 0, off.map(l => l.command?.title).join(' | '));
    const config = () => vscode.workspace.getConfiguration('cucumberJava');
    await config().update('codeLens.enabled', true, vscode.ConfigurationTarget.Workspace);
    const lenses = await vscode.commands.executeCommand<vscode.CodeLens[]>('vscode.executeCodeLensProvider', doc.uri);
    const titles = lenses.map(l => l.command?.title ?? '');
    assert.ok(titles.some(t => t.includes('Run Feature')), titles.join(' | '));
    assert.equal(titles.filter(t => t.includes('Run Scenario')).length, 2);

    const runner = await vscode.workspace.openTextDocument(RUNNER);
    const runnerLenses = await vscode.commands.executeCommand<vscode.CodeLens[]>(
      'vscode.executeCodeLensProvider',
      runner.uri,
    );
    assert.ok(runnerLenses.some(l => (l.command?.title ?? '').includes('Run Cucumber Tests')));
    await config().update('codeLens.enabled', undefined, vscode.ConfigurationTarget.Workspace);
  });

  test('a .feature file with the cucumber language id gets the same features, once', async () => {
    const doc = await openFeature();
    const at = new vscode.Position(3, 10);
    const definitions = () => vscode.commands.executeCommand<vscode.Location[]>('vscode.executeDefinitionProvider', doc.uri, at);
    const asGherkin = (await definitions()).length;
    assert.equal(asGherkin, 1);
    // test/fixtures/cucumber-language registers the id, as another installed extension would.
    const other = await vscode.languages.setTextDocumentLanguage(doc, 'cucumber');
    assert.equal((await definitions()).length, asGherkin);
    assert.ok(vscode.languages.getDiagnostics(other.uri).some(d => diagnosticCode(d) === 'undefined-step'));
    await vscode.languages.setTextDocumentLanguage(other, 'gherkin');
  });

  test('hover describes the matching step definition', async () => {
    const doc = await openFeature();
    const hovers = await vscode.commands.executeCommand<vscode.Hover[]>(
      'vscode.executeHoverProvider',
      doc.uri,
      new vscode.Position(3, 10),
    );
    const text = hovers.flatMap(h => h.contents.map(c => (typeof c === 'string' ? c : c.value))).join('\n');
    assert.match(text, /Cucumber step definition/);
    assert.match(text, /LoginSteps\.java/);
  });

  test('go to definition from a step opens its Java annotation', async () => {
    const doc = await openFeature();
    const locations = await vscode.commands.executeCommand<vscode.Location[]>(
      'vscode.executeDefinitionProvider',
      doc.uri,
      new vscode.Position(3, 10),
    );
    assert.ok(locations.length >= 1);
    assert.ok(locations[0].uri.fsPath.endsWith(path.join('steps', 'LoginSteps.java')));
    const steps = await vscode.workspace.openTextDocument(STEPS);
    const givenLine = steps.getText().split('\n').findIndex(l => l.includes('@Given("the user opens the login page")'));
    assert.equal(locations[0].range.start.line, givenLine, 'the @Given line');
  });

  test('highlights every use of an Outline placeholder and its Examples column', async () => {
    const doc = await openFeature();
    const column = doc.lineAt(10).text.indexOf('<user>') + 1;
    const highlights = await vscode.commands.executeCommand<vscode.DocumentHighlight[]>(
      'vscode.executeDocumentHighlights',
      doc.uri,
      new vscode.Position(10, column),
    );
    assert.ok(highlights.length >= 2, `found ${highlights.length}`);
    assert.ok(highlights.some(h => h.kind === vscode.DocumentHighlightKind.Write), 'the Examples header is a write');
  });

  test('offers a quick fix that creates the missing Java step definition', async () => {
    const doc = await openFeature();
    const actions = await vscode.commands.executeCommand<vscode.CodeAction[]>(
      'vscode.executeCodeActionProvider',
      doc.uri,
      new vscode.Range(11, 0, 11, 0),
    );
    const titles = actions.map(a => a.title);
    assert.ok(titles.some(t => t.startsWith('Cucumber Java: Create step definition')), titles.join(' | '));
  });

  test('creating the step definition writes the annotated Java method', async () => {
    await openFeature();
    await vscode.commands.executeCommand('cucumberJava.createStepDefinitions', vscode.Uri.file(FEATURE).toString(), 11, 11);
    const steps = await vscode.workspace.openTextDocument(STEPS);
    const text = steps.getText();
    assert.ok(text.includes('@Then("the banner says {string}")'), 'the Then definition was added');
    assert.ok(text.includes('import io.cucumber.java.en.Then;'), 'the import is present');
    assert.equal(steps.isDirty, true, 'the edit is pending in the editor (one undo step)');
  });

  test('a scenario run passes the Maven arguments and streams the build output', async function () {
    // A stand-in mvn that records its arguments, so the command line can be checked without Maven.
    const binDir = path.join(WORK, 'fake-bin');
    fs.mkdirSync(binDir, { recursive: true });
    const fakeMvn = path.join(binDir, 'mvn');
    const recorded = path.join(WORK, 'mvn-args.txt');
    fs.writeFileSync(fakeMvn, '#!/bin/sh\necho "$@" > "$CUCUMBER_FAKE_OUT"\necho "1 Scenarios (1 passed)"\nexit 0\n');
    fs.chmodSync(fakeMvn, 0o755);
    process.env.CUCUMBER_FAKE_OUT = recorded;
    await vscode.workspace
      .getConfiguration('cucumberJava')
      .update('maven.executable', fakeMvn, vscode.ConfigurationTarget.Workspace);

    await vscode.commands.executeCommand('cucumberJava.runTarget', { kind: 'scenario', path: FEATURE, line: 5 });
    const args = await waitFor('the Maven run', () => (fs.existsSync(recorded) ? fs.readFileSync(recorded, 'utf8').trim() : undefined), 60_000);
    assert.ok(args.startsWith('test '), args);
    assert.ok(args.includes('-Dtest=com.acme.RunCucumberTest'), args);
    assert.ok(args.includes('-Dcucumber.features=src/test/resources/features/login.feature:6'), args);
    assert.ok(args.includes('-Dcucumber.plugin=pretty'), 'the pretty plugin prints each step');
  });

  test('the build output is shown in a terminal, with the colours Cucumber prints', async function () {
    const binDir = path.join(WORK, 'colour-bin');
    fs.mkdirSync(binDir, { recursive: true });
    const fakeMvn = path.join(binDir, 'mvn');
    // A passed step (green), a failed step (red) and a summary, with bare line feeds as Maven prints them.
    fs.writeFileSync(
      fakeMvn,
      '#!/bin/sh\nprintf "\\033[32mGiven passed step\\033[0m\\n"\nprintf "\\033[31mWhen failed step\\033[0m\\n"\necho "2 Scenarios (1 failed, 1 passed)"\nexit 1\n',
    );
    fs.chmodSync(fakeMvn, 0o755);
    await vscode.workspace.getConfiguration('cucumberJava').update('maven.executable', fakeMvn, vscode.ConfigurationTarget.Workspace);

    await vscode.commands.executeCommand('cucumberJava.runTarget', { kind: 'feature', path: FEATURE });
    const terminal = await waitFor('the run terminal', () => newestRunTerminal('Cucumber Java: login.feature'));
    const pty = (terminal.creationOptions as vscode.ExtensionTerminalOptions).pty as unknown as { output: string };
    await waitFor('the failed summary in the terminal', () => (pty.output.includes('failed (exit code 1)') ? true : undefined));
    assert.ok(pty.output.includes('\x1b[32mGiven passed step\x1b[0m\r\n'), JSON.stringify(pty.output));
    assert.ok(pty.output.includes('\x1b[31mWhen failed step\x1b[0m\r\n'), JSON.stringify(pty.output));
    assert.equal(/[^\r]\n/.test(pty.output), false, 'every line feed is a CR LF in the terminal');
    terminal.dispose();
  });

  test('closing the run terminal stops the build and the processes it started', async function () {
    const binDir = path.join(WORK, 'stop-bin');
    fs.mkdirSync(binDir, { recursive: true });
    const fakeMvn = path.join(binDir, 'mvn');
    const pids = path.join(WORK, 'stop-pids.txt');
    // The shell stands in for the build; the sleep stands in for the test JVM it starts.
    fs.writeFileSync(fakeMvn, '#!/bin/sh\necho $$ > "$CUCUMBER_FAKE_PIDS"\nsleep 300 &\necho $! >> "$CUCUMBER_FAKE_PIDS"\nwait\n');
    fs.chmodSync(fakeMvn, 0o755);
    process.env.CUCUMBER_FAKE_PIDS = pids;
    await vscode.workspace.getConfiguration('cucumberJava').update('maven.executable', fakeMvn, vscode.ConfigurationTarget.Workspace);

    const before = new Set(vscode.window.terminals);
    void vscode.commands.executeCommand('cucumberJava.runTarget', { kind: 'feature', path: FEATURE });
    const terminal = await waitFor('the run terminal', () => vscode.window.terminals.find(t => !before.has(t)));
    const started = await waitFor('the build processes', () => {
      if (!fs.existsSync(pids)) {
        return undefined;
      }
      const lines = fs.readFileSync(pids, 'utf8').trim().split('\n');
      return lines.length === 2 ? lines.map(Number) : undefined;
    });
    const alive = (pid: number) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    assert.ok(started.every(alive), 'the build and its child are running');

    terminal.dispose();
    await waitFor('the build to stop', () => (started.some(alive) ? undefined : true), 15_000);
  });

  test('a feature run in a Gradle project passes the Gradle arguments', async function () {
    // Swap the working copy to a Gradle build (pom.xml moved aside), and use a stand-in gradle.
    const pom = path.join(FIXTURE, 'pom.xml');
    const pomAside = path.join(FIXTURE, 'pom.xml.aside');
    fs.renameSync(pom, pomAside);
    fs.writeFileSync(path.join(FIXTURE, 'build.gradle'), '// gradle build for the test\n');
    try {
      const binDir = path.join(WORK, 'fake-gradle-bin');
      fs.mkdirSync(binDir, { recursive: true });
      const fakeGradle = path.join(binDir, 'gradle');
      const recorded = path.join(WORK, 'gradle-args.txt');
      fs.writeFileSync(fakeGradle, '#!/bin/sh\necho "$@" > "$CUCUMBER_FAKE_OUT"\nexit 0\n');
      fs.chmodSync(fakeGradle, 0o755);
      process.env.CUCUMBER_FAKE_OUT = recorded;
      await vscode.workspace
        .getConfiguration('cucumberJava')
        .update('gradle.executable', fakeGradle, vscode.ConfigurationTarget.Workspace);

      await vscode.commands.executeCommand('cucumberJava.runTarget', { kind: 'feature', path: FEATURE });
      const args = await waitFor('the Gradle run', () => (fs.existsSync(recorded) ? fs.readFileSync(recorded, 'utf8').trim() : undefined), 60_000);
      assert.ok(args.startsWith('test '), args);
      assert.ok(args.includes('--tests com.acme.RunCucumberTest'), args);
      assert.ok(args.includes('-Dcucumber.features=src/test/resources/features/login.feature'), args);
    } finally {
      fs.rmSync(path.join(FIXTURE, 'build.gradle'), { force: true });
      fs.renameSync(pomAside, pom);
    }
  });

  const api = () => vscode.extensions.getExtension(EXTENSION_ID)!.exports as CucumberJavaApi;

  test('every feature and scenario is a test item on its own line, so it gets a gutter icon', () => {
    const file = api().controller.items.get(vscode.Uri.file(FEATURE).toString());
    assert.equal(file?.label, 'Login');
    assert.equal(file?.range?.start.line, 0);
    const children: [string, number | undefined][] = [];
    file?.children.forEach(c => children.push([c.label, c.range?.start.line]));
    assert.deepEqual(children.sort((a, b) => a[1]! - b[1]!), [
      ['Scenario: Valid user reaches the home page', 5],
      ['Scenario Outline: Login with different users', 9],
    ]);
  });

  test('each scenario gets its own result from the Cucumber JSON report', async () => {
    const binDir = path.join(WORK, 'report-bin');
    fs.mkdirSync(binDir, { recursive: true });
    const fakeMvn = path.join(binDir, 'mvn');
    const report = JSON.stringify([
      {
        uri: 'classpath:features/login.feature',
        elements: [
          { type: 'scenario', line: 6, steps: [{ line: 7, result: { status: 'passed' } }] },
          { type: 'scenario', line: 16, steps: [{ line: 11, result: { status: 'failed', error_message: 'no banner' } }] },
        ],
      },
    ]);
    fs.writeFileSync(path.join(binDir, 'report.json'), report);
    fs.writeFileSync(
      fakeMvn,
      `#!/bin/sh\nfor a in "$@"; do case "$a" in *,json:*) cp "${path.join(binDir, 'report.json')}" "\${a#*,json:}";; esac; done\nexit 1\n`,
    );
    fs.chmodSync(fakeMvn, 0o755);
    await vscode.workspace.getConfiguration('cucumberJava').update('maven.executable', fakeMvn, vscode.ConfigurationTarget.Workspace);

    const controller = api().controller;
    const original = controller.createTestRun;
    const results: string[] = [];
    controller.createTestRun = (...args) => {
      const run = original.apply(controller, args);
      return new Proxy(run, {
        get(target, key) {
          const value = Reflect.get(target, key) as unknown;
          if (key === 'passed' || key === 'failed' || key === 'skipped' || key === 'errored') {
            return (item: vscode.TestItem, ...rest: unknown[]) => {
              results.push(`${key} ${item.label}`);
              (value as (...a: unknown[]) => void).call(target, item, ...rest);
            };
          }
          return value;
        },
      });
    };
    try {
      await vscode.commands.executeCommand('cucumberJava.runTarget', { kind: 'feature', path: FEATURE });
    } finally {
      controller.createTestRun = original;
    }
    assert.deepEqual(results.sort(), [
      'failed Scenario Outline: Login with different users',
      'passed Scenario: Valid user reaches the home page',
    ]);
  });

  test('breakpoints in the feature become breakpoints in the step definition', async () => {
    const debug = api().createDebug(vscode.workspace.workspaceFolders![0]);
    const at = (line: number) =>
      new vscode.SourceBreakpoint(new vscode.Location(vscode.Uri.file(FEATURE), new vscode.Position(line, 0)));
    // Two steps: the When and the Then of the first scenario.
    const mine = [at(6), at(7)];
    const inJava = () =>
      vscode.debug.breakpoints
        .filter((b): b is vscode.SourceBreakpoint => b instanceof vscode.SourceBreakpoint && b.location.uri.fsPath.endsWith('.java'))
        .map(b => b.location.range.start.line);
    vscode.debug.addBreakpoints(mine);
    try {
      await debug.syncBreakpoints();
      const lines = fs.readFileSync(STEPS, 'utf8').split('\n');
      const bodyOf = (method: string) => lines.findIndex(l => l.includes(`void ${method}(`)) + 1;
      assert.deepEqual(inJava().sort((a, b) => a - b), [bodyOf('theUserLogsIn'), bodyOf('theHomePageIsShown')]);
    } finally {
      debug.dispose();
      vscode.debug.removeBreakpoints(mine);
    }
    assert.deepEqual(inJava(), [], 'the temporary breakpoints are removed');
  });

  test('feature breakpoints stay on step lines only; other files are never touched', async () => {
    const at = (file: string, line: number) =>
      new vscode.SourceBreakpoint(new vscode.Location(vscode.Uri.file(file), new vscode.Position(line, 0)));
    const background = at(FEATURE, 3);
    const step = at(FEATURE, 6);
    const java = at(STEPS, 0);
    // The Feature line, a blank line, a Scenario line and the Examples keyword.
    const stray = [at(FEATURE, 0), at(FEATURE, 1), at(FEATURE, 5), at(FEATURE, 13)];
    const ids = () => new Set(vscode.debug.breakpoints.map(b => b.id));
    vscode.debug.addBreakpoints([background, step, java, ...stray]);
    try {
      await waitFor('the stray breakpoints to go', () => (stray.some(b => ids().has(b.id)) ? undefined : true));
      assert.ok([background, step, java].every(b => ids().has(b.id)));
    } finally {
      vscode.debug.removeBreakpoints([background, step, java]);
    }
  });

  test('after the step is created, a refresh keeps the index and the step is no longer undefined', async () => {
    await vscode.commands.executeCommand('cucumberJava.refresh');
    await vscode.commands.executeCommand('cucumberJava.reveal');
    const doc = await openFeature();
    // The created definition lives in the open (unsaved) Java editor, and the index reads open editors.
    const undefinedSteps = vscode.languages.getDiagnostics(doc.uri).filter(d => diagnosticCode(d) === 'undefined-step');
    assert.equal(undefinedSteps.length, 0, undefinedSteps.map(d => d.message).join(' | '));
  });
});
