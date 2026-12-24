// Unit tests for the Cucumber JSON report reader and the Java method-body locator.

import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { methodBody } from '../../src/javaBody';
import { featureUriIn, isSameFeature, parseCucumberReport } from '../../src/report';

const step = (line: number, status: string, extra: object = {}) => ({
  line,
  keyword: 'Given ',
  name: `step ${line}`,
  result: { status, duration: 2_000_000, ...extra },
});

test('one result per scenario, with Background steps counted into it', () => {
  const report = JSON.stringify([
    {
      uri: 'classpath:features/login.feature',
      elements: [
        { type: 'background', line: 3, steps: [step(4, 'passed')] },
        { type: 'scenario', line: 6, name: 'ok', steps: [step(7, 'passed')] },
        { type: 'background', line: 3, steps: [step(4, 'failed', { error_message: 'boom' })] },
        { type: 'scenario', line: 9, name: 'bad', steps: [step(10, 'skipped')] },
        { type: 'scenario', line: 12, name: 'undefined', steps: [step(13, 'undefined')] },
        { type: 'scenario', line: 15, name: 'skipped', steps: [step(16, 'skipped')] },
        { type: 'scenario', line: 18, name: 'hook', before: [{ result: { status: 'failed' } }], steps: [step(19, 'skipped')] },
      ],
    },
  ]);
  const results = parseCucumberReport(report);
  assert.deepEqual(
    results.map(r => [r.name, r.line, r.status]),
    [['ok', 5, 'passed'], ['bad', 8, 'failed'], ['undefined', 11, 'failed'], ['skipped', 14, 'skipped'], ['hook', 17, 'failed']],
  );
  assert.equal(results[0].durationMs, 4);
  assert.deepEqual(results[1].failures, [{ line: 3, message: 'Given step 4: failed\nboom' }]);
  assert.deepEqual(results[4].failures, [{ line: undefined, message: 'Hook: failed' }]);
});

test('report URIs are matched to files by path', () => {
  assert.ok(isSameFeature('/p/src/test/resources/features/login.feature', 'classpath:features/login.feature'));
  assert.ok(isSameFeature('/p/src/test/resources/features/login.feature', 'file:src/test/resources/features/login.feature'));
  assert.ok(isSameFeature('/p x/a.feature', 'file:///p%20x/a.feature'));
  assert.ok(isSameFeature('C:\\p\\a.feature', 'file:///C:/p/a.feature'));
  assert.equal(isSameFeature('/p/features/admin-login.feature', 'classpath:login.feature'), false);
});

test('a breakpoint goes on the first statement after the annotation', () => {
  const java = [
    '@Given("a {string} user (with \\"quotes\\")")', // 0
    '@And("another")', // 1
    'public void user(String name) {', // 2
    '    // comment { ', // 3
    '    log("}");', // 4
    '    if (name != null) { use(name); }', // 5
    '}', // 6
    '@When("empty")', // 7
    'public void empty() {', // 8
    '}', // 9
    '@Then("one line") public void one() { go(); }', // 10
  ].join('\n');
  assert.deepEqual(methodBody(java, 0), { line: 4, endLine: 6 });
  assert.deepEqual(methodBody(java, 1), { line: 4, endLine: 6 });
  assert.deepEqual(methodBody(java, 7), { line: 9, endLine: 9 });
  assert.deepEqual(methodBody(java, 10), { line: 10, endLine: 10 });
  assert.deepEqual(methodBody('@Given("x")\nfun x() =\n  call()\n', 0), { line: 2, endLine: 2 });
  assert.equal(methodBody(java, 99), undefined);
});

test('the running feature URI is read from the debugger value', () => {
  assert.equal(featureUriIn('"file:///p x/a.feature"'), 'file:///p x/a.feature');
  assert.equal(featureUriIn('URI@12 "classpath:features/a.feature"'), 'classpath:features/a.feature');
  assert.equal(featureUriIn('URI@12'), undefined);
});
