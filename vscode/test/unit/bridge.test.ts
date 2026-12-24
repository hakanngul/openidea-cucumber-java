// Unit tests for the wasm bridge: every operation the extension uses, run against the real
// engine built from engine/ (npm run build:engine). Run with `npm run test:unit`.

import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import { test } from 'node:test';
import { CucumberEngine, EngineError } from '../../src/engine';

const WASM = path.resolve(__dirname, '..', '..', '..', 'dist', 'engine.wasm');
const ROOT = '/proj';
const LOGIN_STEPS = `package steps;

import io.cucumber.java.en.Given;
import io.cucumber.java.en.When;

public class LoginSteps {
    @Given("the user opens the login page")
    public void theUserOpensTheLoginPage() {
    }

    @When("the user enters {string} and {int} attempts")
    public void theUserEnters(String user, int attempts) {
    }
}
`;
const LOGIN_FEATURE = `Feature: Login

  Scenario: Open the page
    Given the user opens the login page
`;

function engine(): CucumberEngine {
  const e = CucumberEngine.load(WASM);
  e.removeRoot(ROOT);
  e.index(`${ROOT}/src/test/java/steps/LoginSteps.java`, LOGIN_STEPS);
  return e;
}

test('an unknown operation is reported as an EngineError', () => {
  const e = engine();
  assert.throws(() => e.request('does-not-exist'), (err: unknown) => err instanceof EngineError && /unknown operation/.test(err.message));
});

test('completion offers step definitions as snippets, with the replace range of the step text', () => {
  const e = engine();
  const text = 'Feature: X\nScenario: S\n  When the user ent\n';
  const items = e.complete(`${ROOT}/features/x.feature`, 'gherkin', text, { line: 2, character: 20 }, ROOT);
  const item = items.find(i => i.label.startsWith('the user enters'));
  assert.ok(item, 'the When step is offered');
  assert.equal(item.kind, 'method');
  assert.equal(item.snippet, true);
  assert.match(item.insertText, /\$\{1:/);
  assert.equal(item.range.start.line, 2);
  assert.equal(item.range.start.character, 7, 'the replace range starts at the step text');
  assert.match(item.documentation ?? '', /LoginSteps\.java:11/);
});

test('completion offers tags already used in the project', () => {
  const e = engine();
  e.index(`${ROOT}/features/tagged.feature`, 'Feature: T\n  @smoke\n  Scenario: A\n    Given x\n');
  const text = 'Feature: Y\n  @sm\n  Scenario: B\n';
  const items = e.complete(`${ROOT}/features/y.feature`, 'gherkin', text, { line: 1, character: 5 }, ROOT);
  assert.deepEqual(items.map(i => i.label), ['@smoke']);
  assert.equal(items[0].kind, 'value');
});

test('positions are UTF-16 code units, so completion after an emoji lines up with the editor', () => {
  const e = engine();
  // "😀" is two UTF-16 code units; the replace range must start after the keyword and the space.
  const text = 'Feature: 😀\nScenario: S\n  Given the user ope\n';
  const items = e.complete(`${ROOT}/features/emoji.feature`, 'gherkin', text, { line: 2, character: 19 }, ROOT);
  assert.ok(items.some(i => i.label === 'the user opens the login page'));
  const item = items[0];
  assert.equal(item.range.start.character, 8, '"  Given " is 8 code units');
});

test('hover shows the matching definition and the captured arguments', () => {
  const e = engine();
  const text = 'Feature: X\nScenario: S\n  When the user enters "alice" and 3 attempts\n';
  const hover = e.hover(`${ROOT}/features/x.feature`, 'gherkin', text, 2, ROOT);
  assert.ok(hover);
  assert.match(hover.markdown, /the user enters \{string\} and \{int\} attempts/);
  assert.match(hover.markdown, /`alice`/);
  assert.match(hover.markdown, /`3`/);
  assert.equal(hover.range.start.line, 2);
});

test('definitions point at the annotation line of each matching step', () => {
  const e = engine();
  const text = 'Feature: X\nScenario: S\n  Given the user opens the login page\n';
  const hits = e.definitions(`${ROOT}/features/x.feature`, 'gherkin', text, 2, ROOT);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].path, `${ROOT}/src/test/java/steps/LoginSteps.java`);
  assert.equal(hits[0].line, 6, 'the @Given line (0-based)');
  assert.equal(hits[0].annotation, 'Given');
});

test('diagnostics report Scenario Outline and data-table problems', () => {
  const e = engine();
  const text = [
    'Feature: X',
    'Scenario Outline: S',
    '  Given the user opens <page>',
    '  Then a table',
    '    | a | b |',
    '    | 1 |',
    '',
    '  Examples:',
    '    | unused |',
    '    | v |',
    '',
  ].join('\n');
  const found = e.diagnostics(`${ROOT}/features/x.feature`, 'gherkin', text, ROOT, false);
  const codes = found.map(d => d.code);
  assert.ok(codes.includes('outline-parameter'), codes.join(','));
  assert.ok(codes.includes('unused-example-column'));
  assert.ok(codes.includes('data-table-columns'));
});

test('undefined steps are reported only when asked, and never for a matched step', () => {
  const e = engine();
  const text = 'Feature: X\nScenario: S\n  Given the user opens the login page\n  Then a brand new thing\n';
  const path = `${ROOT}/features/x.feature`;
  const without = e.diagnostics(path, 'gherkin', text, ROOT, false);
  assert.equal(without.some(d => d.code === 'undefined-step'), false);
  const withUndefined = e.diagnostics(path, 'gherkin', text, ROOT, true);
  const undefinedSteps = withUndefined.filter(d => d.code === 'undefined-step');
  assert.equal(undefinedSteps.length, 1);
  assert.equal(undefinedSteps[0].range.start.line, 3);
});

test('ambiguous steps list every competing definition', () => {
  const e = engine();
  e.index(`${ROOT}/src/test/java/steps/OtherSteps.java`, 'package steps;\nimport io.cucumber.java.en.Given;\npublic class OtherSteps {\n  @Given("the user {word} the login page")\n  public void other() {}\n}\n');
  const text = 'Feature: X\nScenario: S\n  Given the user opens the login page\n';
  const found = e.diagnostics(`${ROOT}/features/x.feature`, 'gherkin', text, ROOT, false);
  const ambiguous = found.find(d => d.code === 'ambiguous-step');
  assert.ok(ambiguous);
  assert.equal(ambiguous.severity, 'error');
  assert.equal(ambiguous.related.length, 2);
  e.forget(`${ROOT}/src/test/java/steps/OtherSteps.java`);
});

test('formatting normalises indentation and aligns tables; a second pass changes nothing', () => {
  const e = engine();
  const messy = 'Feature:   Login\n\n\nScenario: S\n      Given   x\n|a|bb|\n|1|2|\n';
  const once = e.format(messy, 2, true);
  assert.notEqual(once, messy);
  assert.equal(e.format(once, 2, true), once, 'formatting is idempotent');
  assert.match(once, /\n {2}Scenario: S\n {4}Given x\n/);
});

test('symbols list the feature, scenarios and examples with parents that come first', () => {
  const e = engine();
  const text = 'Feature: Login\n  Rule: R\n    Scenario Outline: S\n      Given <n>\n      Examples:\n        | n |\n        | 1 |\n';
  const symbols = e.symbols(text);
  assert.deepEqual(symbols.map(s => s.name), ['Login', 'R', 'S', 'Examples']);
  assert.equal(symbols[1].parent, 0);
  assert.equal(symbols[2].parent, 1);
  assert.equal(symbols[3].parent, 2);
  assert.equal(symbols[2].kind, 'class');
});

test('run lenses cover the feature, each scenario and a Cucumber runner class', () => {
  const e = engine();
  const feature = e.lenses(`${ROOT}/features/x.feature`, 'gherkin', 'Feature: X\n\n  Background:\n    Given a\n\n  Scenario: One\n    When b\n');
  assert.deepEqual(
    feature.map(l => [l.target.kind, l.target.line ?? null]),
    [
      ['feature', null],
      ['scenario', 5],
    ],
    'the Background is not a run target',
  );
  const runner = `package com.acme;\nimport io.cucumber.junit.platform.engine.Cucumber;\n@Suite\n@IncludeEngines("cucumber")\npublic class RunCucumberTest {}\n`;
  const lens = e.lenses(`${ROOT}/src/test/java/com/acme/RunCucumberTest.java`, 'java', runner);
  assert.equal(lens.length, 1);
  assert.equal(lens[0].target.kind, 'runner');
  assert.equal(lens[0].target.runnerClass, 'com.acme.RunCucumberTest');
});

test('run arguments match the OpenIDEA plugin for Maven and Gradle', () => {
  const e = engine();
  const feature = `${ROOT}/src/test/resources/login.feature`;
  assert.deepEqual(e.runArgs('maven', { kind: 'scenario', path: feature, line: 4 }, ROOT), [
    '-Dcucumber.features=src/test/resources/login.feature:5',
  ]);
  assert.deepEqual(e.runArgs('gradle', { kind: 'feature', path: feature }, ROOT), [
    '-Dcucumber.features=src/test/resources/login.feature',
  ]);
  assert.deepEqual(e.runArgs('maven', { kind: 'runner', path: feature, runnerClass: 'com.acme.RunCucumberTest' }, ROOT), [
    '-Dtest=com.acme.RunCucumberTest',
  ]);
  assert.deepEqual(e.runArgs('gradle', { kind: 'runner', path: feature, runnerClass: 'com.acme.R' }, ROOT), ['--tests', 'com.acme.R']);
});

test('a scenario run passes the runner class found in the project', () => {
  const e = engine();
  e.index(`${ROOT}/src/test/java/com/acme/RunCucumberTest.java`, '@RunWith(Cucumber.class)\nimport io.cucumber.junit.Cucumber;\npublic class RunCucumberTest {}\n');
  const args = e.runArgs('maven', { kind: 'scenario', path: `${ROOT}/features/x.feature`, line: 0 }, ROOT);
  assert.equal(args[0], '-Dtest=RunCucumberTest');
  assert.equal(args[1], '-Dcucumber.features=features/x.feature:1');
  e.removeRoot(ROOT);
});

test('undefined steps in a selection are turned into Java definitions in the best step class', () => {
  const e = engine();
  const featurePath = `${ROOT}/features/login.feature`;
  const text = 'Feature: Login\nScenario: A\n  Given the user opens the login page\n  Then a new thing happens\n';
  const steps = e.undefinedSteps(featurePath, text, 0, 3, ROOT);
  assert.deepEqual(steps, [{ line: 3, annotation: 'Then', text: 'a new thing happens' }]);
  const target = e.stepTarget(featurePath, ROOT);
  assert.equal(target, `${ROOT}/src/test/java/steps/LoginSteps.java`);
  const created = e.createSteps(featurePath, ROOT, steps, target, LOGIN_STEPS);
  assert.equal(created.newFile, null);
  assert.equal(created.open, target);
  const inserted = created.edits.map(x => x.text).join('');
  assert.match(inserted, /@Then\("a new thing happens"\)/);
  assert.match(inserted, /import io\.cucumber\.java\.en\.Then;/);
});

test('without a step class the definitions go into a new StepDefinitions.java', () => {
  const e = engine();
  e.removeRoot('/fresh');
  const created = e.createSteps('/fresh/features/f.feature', '/fresh', [{ line: 0, annotation: 'Given', text: 'something new' }], null, null);
  assert.ok(created.newFile);
  assert.equal(created.newFile.path, '/fresh/src/test/java/steps/StepDefinitions.java');
  assert.match(created.newFile.text, /@Given\("something new"\)/);
});

test('the tree of a project lists features with their Background, scenarios and steps', () => {
  const e = engine();
  e.index(`${ROOT}/src/test/resources/login.feature`, 'Feature: Login\n\n  Background:\n    Given the app is open\n\n  Scenario: Works\n    When I log in\n');
  const tree = e.tree(ROOT);
  assert.equal(tree.type, 'tree');
  const feature = tree.features?.find(f => f.name === 'Login');
  assert.ok(feature);
  assert.equal(feature.file, 'src/test/resources/login.feature');
  assert.equal(feature.background?.steps[0].text, 'the app is open');
  assert.equal(feature.scenarios[0].steps[0].line, 6);
  e.forget(`${ROOT}/src/test/resources/login.feature`);
});

test('an empty project gets a notice instead of a tree', () => {
  const e = CucumberEngine.load(WASM);
  e.removeRoot('/nothing-here');
  const tree = e.tree('/nothing-here');
  assert.equal(tree.type, 'notice');
  assert.match(tree.text ?? '', /No \.feature files/);
});

test('many requests in a row keep working (memory is handed back)', () => {
  const e = engine();
  for (let i = 0; i < 500; i++) {
    const out = e.format(LOGIN_FEATURE, 2, true);
    assert.equal(typeof out, 'string');
  }
  assert.ok(e.complete(`${ROOT}/features/x.feature`, 'gherkin', LOGIN_FEATURE, { line: 3, character: 12 }, ROOT).length > 0);
});
