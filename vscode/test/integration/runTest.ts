// Downloads VS Code (into .vscode-test/, never into an installed editor), copies the sample
// project to a temporary folder, and runs the extension tests inside that VS Code instance.

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { runTests } from '@vscode/test-electron';

async function main(): Promise<void> {
  const extensionDevelopmentPath = path.resolve(__dirname, '..', '..', '..');
  const extensionTestsPath = path.resolve(__dirname, 'suite', 'index');
  const fixtureSource = path.join(extensionDevelopmentPath, 'test', 'fixtures', 'sample-maven');

  // Tests edit files (code actions write Java), so they work on a copy of the sample project.
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cucumber-java-it-'));
  const fixture = path.join(workDir, 'sample-maven');
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'cjud-'));
  fs.cpSync(fixtureSource, fixture, { recursive: true });

  try {
    const exitCode = await runTests({
      // 1.90.x is the oldest VS Code the extension supports (engines.vscode); it is also the newest
      // build whose macOS app bundle matches the executable name that @vscode/test-electron expects.
      version: process.env.VSCODE_TEST_VERSION ?? '1.90.2',
      extensionDevelopmentPath: [extensionDevelopmentPath, path.join(extensionDevelopmentPath, 'test', 'fixtures', 'cucumber-language')],
      extensionTestsPath,
      // A short user-data folder keeps the IPC socket path under the macOS length limit.
      launchArgs: [
        fixture,
        '--disable-extensions',
        '--disable-workspace-trust',
        '--skip-release-notes',
        '--skip-welcome',
        `--user-data-dir=${userData}`,
      ],
      extensionTestsEnv: { CUCUMBER_JAVA_FIXTURE: fixture, CUCUMBER_JAVA_WORKDIR: workDir },
    });
    void exitCode;
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
    fs.rmSync(userData, { recursive: true, force: true });
  }
}

main().catch(err => {
  console.error(err);
  console.error('Extension integration tests failed.');
  process.exit(1);
});
