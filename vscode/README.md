# Cucumber Java

Cucumber/Gherkin support for Java test automation projects in VS Code, VSCodium and Cursor. It completes and documents steps, checks Scenario Outlines and data tables, creates Java step definitions, formats feature files, and runs features and scenarios through Maven or Gradle.

This is the VS Code version of the [OpenIDEA Cucumber Java plugin](https://github.com/hakanngul/openidea-cucumber-java). Both share the same Rust code for parsing, step matching, Java scanning and formatting; here it runs as WebAssembly inside the extension.

## Features

### Editing `.feature` files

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

- **Feature:** a **▶ Run Feature** code lens above the `Feature:` line.
- **Scenario:** a **▶ Run Scenario** code lens above each scenario.
- **Runner class:** a **▶ Run Cucumber Tests** code lens on Cucumber runner classes (JUnit 4 `@RunWith(Cucumber.class)`, JUnit Platform `@Suite` with `@IncludeEngines("cucumber")`, and TestNG `AbstractTestNGCucumberTests` or `@CucumberOptions`).
- Maven: `mvn test -Dcucumber.features=<relative-path>[:<line>] [-Dtest=<Runner>] -Dcucumber.plugin=pretty`
- Gradle: `gradle test [--tests <Runner>] -Dcucumber.features=<relative-path>[:<line>] -Dcucumber.plugin=pretty`
- Each run opens in its own **Cucumber Java: <name>** terminal. Every scenario and step is listed as Cucumber prints it: passed steps in green, failed steps in red, and skipped steps in cyan. When the build ends, the terminal shows the result in colour and a notification does the same. The terminal stays open so you can read it; close it to stop a run that is still going (Ctrl+C in the terminal does the same, and so does cancelling the progress notification). Stopping ends the build and the test JVM it started.
- `-Dcucumber.plugin=pretty` is added by default so that per-step output is printed. Turn off `cucumberJava.run.prettyOutput` to keep the project's own plugins as they are.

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
| `cucumberJava.run.prettyOutput` | `true` | Pass `-Dcucumber.plugin=pretty` so the run terminal lists every scenario and step, with Cucumber's colours. |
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

- Run lenses are code lenses (the line above the code). VS Code cannot show clickable buttons in the gutter, so the plugin's gutter buttons appear as lenses here.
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
