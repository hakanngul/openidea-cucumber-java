# Cucumber Java

Cucumber/Gherkin support for Java test automation projects in VS Code, VSCodium and Cursor. It completes and documents steps, checks Scenario Outlines and data tables, creates Java step definitions, formats feature files, and runs features and scenarios through Maven or Gradle.

This is the VS Code version of the [OpenIDEA Cucumber Java plugin](https://github.com/hakanngul/openidea-cucumber-java). Both share the same Rust code for parsing, step matching, Java scanning and formatting; here it runs as WebAssembly inside the extension.

## Features

### Editing `.feature` files

- **Language ids:** everything here also works when `.feature` files use the `cucumber` language id (for example through `files.associations`); highlighting then comes from whichever extension provides that language.
- **Language and highlighting:** Gherkin files (`.feature`) with English and Turkish keywords, tags, doc strings, tables and `<placeholders>`.
- **Step completion** for `Given`, `When`, `Then`, `And`, `But` and `*`, using the Cucumber Expressions and regular expressions declared in your Java or Kotlin step classes. Parameters such as `{string}`, `{int}` and `{float}` become tab stops. Tags already used in the project are offered after `@`.
- **Hover** on a step: the matching annotation, the pattern, the definition's file and line, the method name and the captured arguments. Ambiguous steps are called out.
- **Go to definition** on a step opens its `@Given`, `@When`, `@Then`, `@And`, `@But` or `@Step` annotation.
- **Formatting:** two-space indentation, aligned tables, single blank lines between blocks, aligned doc strings. Use **Format Document**, or turn on `editor.formatOnSave` for Gherkin.
- **Outline:** features, rules, scenarios, Scenario Outlines, Backgrounds and Examples. Placeholders such as `<param>` are highlighted together with their Examples column.

### Diagnostics

- **Ambiguous steps:** a step that matches more than one definition, with the locations of the competing definitions.
- **Scenario Outlines:** missing Examples tables, `<param>` placeholders without a matching Examples column, unused Examples columns, and Examples rows whose cell count does not match the header.
- **Placeholders in plain scenarios:** `<param>` used outside a Scenario Outline.
- **Data tables:** rows whose cell count does not match the header.
- **Undefined steps:** a step no definition matches. Shown once the project has been indexed; turn it off with `cucumberJava.reportUndefinedSteps`.

### Creating step definitions

- Put the cursor on an undefined step and choose **Cucumber Java: Create step definition for '…'** from the lightbulb or with <kbd>Ctrl</kbd>+<kbd>.</kbd> (<kbd>Cmd</kbd>+<kbd>.</kbd> on macOS). When several steps in the selection are undefined, the action creates all of them.
- Quoted values become `{string}`, numbers become `{int}` or `{float}`.
- The definition goes into the `*Steps.java` class that matches the feature name. If there is none, the class with the most definitions is used. If there are no step classes at all, `src/test/java/steps/StepDefinitions.java` is created.
- The change is one workspace edit, so one undo removes it.

### Running tests

- **Feature and scenario:** a green run icon in the editor gutter on every `Feature:`, `Scenario:` and `Scenario Outline:` line. Click it to run; right-click it for **Run Test** and **Debug Test**. After a run it shows passed or failed, with the failing step's error in the editor and in the Test Explorer. This is VS Code's Testing API, so **Test: Run Test at Cursor** and **Debug Test at Cursor** work too.
- **Code lenses** above those lines are off by default; `cucumberJava.codeLens.enabled` turns them on.
- **Runner class:** a **▶ Run Cucumber Tests** code lens on Cucumber runner classes (JUnit 4 `@RunWith(Cucumber.class)`, JUnit Platform `@Suite` with `@IncludeEngines("cucumber")`, and TestNG `AbstractTestNGCucumberTests` or `@CucumberOptions`).
- Maven: `mvn test -Dcucumber.features=<relative-path>[:<line>] [-Dtest=<Runner>] -Dcucumber.plugin=pretty,json:<temporary file>`
- Gradle: `gradle test [--tests <Runner>] -Dcucumber.features=<relative-path>[:<line>] -Dcucumber.plugin=pretty,json:<temporary file>`
- Several selected tests in one folder run in one build, with a comma-separated feature list.
- Each run opens in its own **Cucumber Java: <name>** terminal. Every scenario and step is listed as Cucumber prints it: passed steps in green, failed steps in red, and skipped steps in cyan. When the build ends, the terminal shows the result in colour and a notification does the same. The terminal stays open so you can read it; close it to stop a run that is still going (Ctrl+C in the terminal does the same, and so does cancelling the progress notification). Stopping ends the build and the test JVM it started.
- The `pretty` plugin prints each step; the `json` report, deleted after the run, gives each scenario its own result. Turn off `cucumberJava.run.prettyOutput` to keep the project's own plugins as they are; results then come from the build's exit code only, the same for every test in the run.

Runs need a `pom.xml` or `build.gradle` / `build.gradle.kts` in the workspace folder, and `mvn` or `gradle` on the `PATH` (or set in the settings below). Runs are not started in untrusted workspaces.

For Gradle, Gradle does not pass `-D` options to the test JVM and hides test output by default, so the project's `build.gradle` needs both:

```groovy
test {
    systemProperties System.properties   // carries -Dcucumber.features and -Dcucumber.plugin to the tests
    testLogging {
        showStandardStreams = true       // shows each step line in the run terminal
    }
}
```

Gradle is not verified by the extension's tests (no Gradle build was run to check its colours), so check the colours in your own project.

### Debugging and breakpoints

Debugging needs the **Debugger for Java** extension (`vscjava.vscode-java-debug`) with **Language Support for Java** (`redhat.java`). Without it, Debug says so and does not start a build.

1. Click in the gutter of a `.feature` file to set a breakpoint on a step line. Breakpoints are for step lines only: one set anywhere else (a `Feature:` or `Scenario:` line, a tag, a blank line) is removed at once, so that it does not cover the run icon. Clicking the run icon always runs.
2. Right-click the run icon and choose **Debug Test**.

Maven is started with `-Dmaven.surefire.debug` so that the test JVM waits on a free port; Gradle with `--rerun --debug-jvm` (port 5005, Gradle 7.6 or later). The Java debugger then attaches.

How feature breakpoints work: for each one, the extension sets a temporary breakpoint on the first line of every matching step definition method, and removes it when the run ends. A definition shared by many steps is hit by all of them; the extension reads the running step's line from Cucumber's stack and continues at once unless that line has a breakpoint. Limits:

- Execution pauses **in the Java step definition**, not in the `.feature` file. VS Code may show the feature breakpoint itself as "unverified" during the session.
- Skipped hits flash briefly in the debug toolbar. If the running step cannot be read (an unexpected Cucumber version), the debugger stays stopped.
- A step with no definition, or a definition that the source scan cannot see (Java 8 lambda definitions), cannot be stopped at; the Cucumber Java output channel says so.
- Kotlin step definitions are not verified; the Java debugger may not bind breakpoints in `.kt` files.
- With Surefire `forkCount=0` there is no test JVM to wait for. With more than one fork only the first gets the debugger.
- Stopping the debugger detaches it and lets the build finish; cancel the test run or close the run terminal to stop the build.

### Cucumber view

The **Cucumber** view in the activity bar shows the project as a tree: feature, Background, scenarios and steps.

- Click any row or step to open its line in the editor.
- ▶ on a feature runs the whole feature; ▶ on a scenario runs that scenario.
- ↗ opens the feature or scenario in the editor.
- The refresh button in the view title rescans the project.

### Project index

The extension indexes `.feature`, `.java` and `.kt` files in each workspace folder, follows changes on disk, and uses the text of open editors (including unsaved edits). Run **Cucumber Java: Refresh Project Index** to rebuild it from scratch.

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `cucumberJava.maven.executable` | `mvn` | The Maven executable used for runs. |
| `cucumberJava.gradle.executable` | `gradle` | The Gradle executable used for runs. |
| `cucumberJava.run.prettyOutput` | `true` | Pass `-Dcucumber.plugin=pretty,json:…` for step-by-step output in Cucumber's colours and per-scenario results. |
| `cucumberJava.codeLens.enabled` | `false` | Also show ▶ Run code lenses in feature files. |
| `cucumberJava.reportUndefinedSteps` | `true` | Report steps that no step definition matches. |

## Requirements

- VS Code 1.90 or later (or VSCodium or Cursor with a matching version).
- For running tests: a Maven or Gradle project, a trusted workspace, and `mvn` or `gradle` available.
- For step definitions: a project with Cucumber-JVM (`io.cucumber.java.en.*`). An empty test folder also works.

The extension makes no network requests and needs no account or token.

## Commands

| Command | Description |
| --- | --- |
| Cucumber Java: Refresh Project Index | Rescans the workspace and rebuilds the index |
| Cucumber Java: Open Cucumber Panel | Shows the Cucumber view |

## Limitations

- The gutter icons are VS Code's test icons; their menu and look are VS Code's. `testing.gutterEnabled` must be on (the default). Java runner classes keep a code lens.
- Other extensions can add their own lenses or breakpoint behaviour to `.feature` files; a **▶ Run** lens without a name is not from this extension.
- Gherkin support covers English and Turkish keywords.
- Regex step patterns are matched with Rust's `regex` engine, so lookaround and backreferences do not match. Cucumber Expressions are fully supported.
- Java and Kotlin analysis is a lightweight scan with a cache. It does not depend on the Java language server.
- Runs are supported only in Maven and Gradle projects with the build file at the workspace folder root. Custom CI and Allure integrations are not available.
- TestNG suite files (`testng.xml`) are not read.
- A Java file is indexed only when its text mentions Cucumber (`io.cucumber`, `@Given(`, `@RunWith`, `@Cucumber`, and similar), as in the plugin.

## Development

The extension lives in `vscode/` of the repository. The engine is in `vscode/engine` (Rust, built for `wasm32-unknown-unknown`), and the extension in `vscode/src` (TypeScript, bundled with esbuild).

```sh
npm install
npm run build          # engine (wasm) and extension bundle
npm run test:engine    # Rust tests of the engine
npm run test:unit      # wasm bridge tests (node --test)
npm run test:integration   # VS Code 1.90.2 with the sample Maven project in test/fixtures
npm run package        # cucumber-java-<version>.vsix
```

## License

Released under the [MIT License](LICENSE).
