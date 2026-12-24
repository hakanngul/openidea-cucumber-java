# Changelog

## 0.2.0

- The publisher is now `testfly`, so the extension id is `testfly.cucumber-java`. Uninstall the older `hakanngul.cucumber-java` to avoid two copies; `cucumberJava.*` settings carry over.
- Run icons in the editor gutter on Feature, Scenario and Scenario Outline lines (VS Code Testing API), with Run and Debug on right-click, per-scenario pass and fail, and the Test Explorer.
- Debug: starts the Maven or Gradle test JVM waiting for a debugger and attaches Debugger for Java.
- Breakpoints on step lines of `.feature` files stop in the matching step definition when that step runs. Breakpoints on other lines of a feature file are removed.
- All features also work for `.feature` files with the `cucumber` language id.
- Feature-file code lenses are off by default (`cucumberJava.codeLens.enabled`).

## 0.1.1

- First VS Code release of Cucumber Java, a port of the OpenIDEA plugin of the same name. The parsing, matching, Java scanning and formatting code is the plugin's own Rust code, compiled to WebAssembly and shared with the plugin's sources.
- Gherkin language (`.feature`, English and Turkish keywords) with a TextMate grammar.
- Step completion with Cucumber Expression and regex snippets, tags used in the project, and step texts used in other features.
- Hover documentation for each step, with the matching definition, its file and line, and the captured arguments.
- Go to definition from a step to its Java or Kotlin annotation.
- Diagnostics: ambiguous steps, Scenario Outline checks (missing Examples, placeholders without a column, unused columns, row cell counts), placeholders outside Outlines, data-table cell counts, and undefined steps.
- Quick fixes that create Java step definitions for undefined steps, in the matching `*Steps.java` class (or a new `src/test/java/steps/StepDefinitions.java`), as one undoable edit.
- Formatting, document highlights for Outline placeholders, and document symbols (features, rules, scenarios, Backgrounds and Examples).
- Run lenses on features, scenarios and Cucumber runner classes (JUnit 4, JUnit Platform Suite and TestNG), running through Maven or Gradle with the same arguments as the plugin, plus `-Dcucumber.plugin=pretty` so that every scenario and step is printed.
- Runs open in a **Cucumber Java** terminal that renders colours: passed steps in green, failed steps in red, skipped steps in cyan. The result is shown in the terminal, in a notification, and in the Output channel.
- Stopping a run: closing its terminal, Ctrl+C in it, or cancelling the progress notification ends the build and every process it started.
- Workspace Trust: builds are not started in untrusted workspaces; editor features work there.
- The Cucumber view: a feature tree with Background, scenarios and steps. A click opens the line; the inline Run and Open actions work on features and scenarios; the view's refresh button rescans the project.
- Commands: Refresh Project Index, Open Cucumber Panel, and Run Scenario (used by the lenses).
- Settings: Maven and Gradle executables, `cucumberJava.run.prettyOutput` (on by default; turns off the pretty plugin argument), and whether undefined steps are reported.
