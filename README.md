# Cucumber Java

Cucumber/Gherkin support for [OpenIDEA](https://github.com/l0ng-ai/openidea) Java test automation projects. It completes and documents steps, checks Scenario Outlines and data tables, generates Java step definitions, formats feature files, and runs features and scenarios through Maven or Gradle.

![The Cucumber panel showing a feature tree with run and open actions](docs/panel.png)

## Features

### Editing `.feature` files

- **Step completion** for `Given`, `When`, `Then`, `And`, `But` and `*`, using the Cucumber Expressions and regular expressions declared in your Java or Kotlin step classes. Parameters such as `{string}`, `{int}` and `{float}` become tab stops.
- **Hover documentation** for each step: the matching annotation, the pattern, the definition's file and line, the method name, and the captured argument values. Ambiguous steps are called out.
- **Formatting** (Reformat Code and format on save): two-space indentation, aligned tables, single blank lines between blocks, aligned doc strings. English and Turkish Gherkin keywords are supported.
- **Structure view** for features, rules, scenarios, Scenario Outlines, backgrounds and Examples tables. Placeholders such as `<param>` are highlighted together with their Examples column.

### Diagnostics

- **Ambiguous steps:** a step that matches more than one definition is reported with the locations of the competing definitions.
- **Scenario Outlines:** missing Examples tables, `<param>` placeholders without a matching Examples column, unused Examples columns, and Examples rows whose cell count does not match the header.
- **Placeholders in plain scenarios:** `<param>` used outside a Scenario Outline.
- **Data tables:** rows whose cell count does not match the header.

Undefined steps are reported by OpenIDEA's built-in Cucumber support. This plugin adds the quick fixes that create the missing Java definitions.

### Creating step definitions

- Press <kbd>Alt</kbd>+<kbd>Enter</kbd> on an undefined step and choose **Cucumber Java: Create step definition for '…'**, or **Create N undefined step definitions** when several steps are missing.
- Step text is converted to a Cucumber Expression: quoted values become `{string}`, numbers become `{int}` or `{float}`.
- The definition goes into the `*Steps.java` class that matches the feature name. If there is none, the class with the most definitions is used. If there are no step classes at all, `src/test/java/steps/StepDefinitions.java` is created.
- The change is inserted before the closing brace of the class, missing `io.cucumber.java.en.*` imports are added, and the whole edit is one undoable action.

### Running tests

- **Feature:** a **Run Feature** code lens and a green gutter button on the `Feature:` line.
- **Scenario:** a **Run Scenario** gutter button on each scenario line.
- **Runner class:** a **Run Cucumber Tests** code lens and gutter button on Cucumber runner classes. Detected runners are JUnit 4 (`@RunWith(Cucumber.class)`), JUnit Platform (`@Suite` with `@IncludeEngines("cucumber")`), and TestNG (`AbstractTestNGCucumberTests` or `@CucumberOptions`).
- Maven: `mvn test -Dcucumber.features=<relative-path>[:<line>] [-Dtest=<Runner>]`
- Gradle: `gradle test [--tests <Runner>] -Dcucumber.features=<relative-path>[:<line>]`

Runs are supported in Maven and Gradle projects, where the build file is at the project root. If no runner class is found, only `-Dcucumber.features` is passed, and the project's test task must filter on that property. For Gradle, the property has to reach the test JVM; add `systemProperties System.properties` to the `test` task if it does not.

### Cucumber panel

The **Cucumber** tool window on the right shows the project as a tree: feature, Background, scenarios and steps.

- Click any step or scenario line to open it in the editor at that line.
- ▶ on a feature runs the whole feature; ▶ on a scenario runs that scenario.
- ↗ opens the feature or scenario in the editor.
- ↻ reindexes the project and redraws the panel.

### Project index

The plugin keeps an index of `.feature`, `.java` and `.kt` files and updates it as documents change or are saved. Run **Cucumber Java: Refresh Project Index** to rebuild it from scratch.

## Requirements

- OpenIDEA v0.1.61 or later (plugin API `^1.24`).
- For running tests: a Maven (`pom.xml`) or Gradle (`build.gradle` / `build.gradle.kts`) project, with `mvn` or `gradle` on the `PATH`.
- For step definitions: a project with Cucumber-JVM (`io.cucumber.java.en.*`). An empty test folder also works.

The plugin requires no account or token, and it does not request network access.

## Installation

### From the OpenIDEA marketplace

Open **Settings › Plugins › Available**, search for **Cucumber Java**, and install it.

### From a package file

Download the `.oiplugin` file from the [Releases](https://github.com/hakanngul/openidea-cucumber-java/releases) page, then choose **Settings › Plugins › ⚙ › Install Plugin from Package File…**.

Packages signed by a publisher that is not in the community index are rejected by OpenIDEA. Unsigned packages built with `openidea-plugin pack` (see [Development](#development)) can be installed the same way for local testing.

### Development link

While developing, link the project folder instead of installing a package:

```sh
openidea-plugin link .
```

Then enable the plugin under **Settings › Plugins** and use **Reload from Disk** after each `openidea-plugin build`.

## Permissions

| Permission | Required | Used for | Without it |
| --- | --- | --- | --- |
| `project.read` | Yes (low risk) | Reading `.feature`, `.java` and `.kt` files, searching project symbols, publishing diagnostics, navigating to locations | The plugin does not work |
| `process:mvn` | Optional (high risk) | Starting `mvn test` for features and scenarios | Maven runs are unavailable |
| `process:gradle` | Optional (high risk) | Starting `gradle test` for features and scenarios | Gradle runs are unavailable |

You can grant or revoke the `process:` permissions later under **Settings › Plugins › Cucumber Java**. Without them, editing, completion, hover, diagnostics, formatting and the panel keep working.

## Commands

Available from **Search Everywhere › Actions** (<kbd>⇧</kbd><kbd>⇧</kbd>) in the **Cucumber Java** category:

| Command | Description |
| --- | --- |
| Cucumber Java: Refresh Project Index | Rescans the project and rebuilds the index |
| Cucumber Java: Open Cucumber Panel | Brings the Cucumber tool window to the front |

**Run Scenario** is used by the code lenses and gutter buttons and is not shown in the command palette.

## Troubleshooting

| Problem | Solution |
| --- | --- |
| Package is rejected as "signed by an unknown publisher" | Install the marketplace version, or use the unsigned package for local testing (see [Installation](#installation)). |
| Completion or hover is empty | Check that the plugin is enabled under **Settings › Plugins**, run **Refresh Project Index**, and wait a moment for indexing in a newly opened project. |
| Running a test reports a permission error | Enable `process:mvn` or `process:gradle` under **Settings › Plugins › Cucumber Java**, and make sure `mvn` or `gradle` is on the `PATH`. |
| Gradle does not filter scenarios | Add `systemProperties System.properties` to the `test` task, or run `gradle test` manually to check the configuration. |
| Plugin shows as failed | Read the error in the plugin details, rebuild with `openidea-plugin build`, and choose **Reload from Disk**. |
| Need logs | Open **Help › Show Log in Finder / Explorer**, and look for lines tagged `hakanngul.cucumber-java`. Set `RUST_LOG=info,ide_plugin=trace` for more detail. |

## Limitations

- Gherkin support covers English and Turkish keywords.
- Regex step patterns are matched with Rust's `regex` engine, so lookaround and backreferences do not match. Cucumber Expressions are fully supported.
- Java and Kotlin analysis is a lightweight scan with a cache. It does not depend on JDT LS.
- Test runs are supported only in Maven and Gradle projects. Custom CI and Allure integrations are not available yet.
- TestNG runners (`AbstractTestNGCucumberTests`) are detected and added to the Maven or Gradle test filters. TestNG suite files (`testng.xml`) are not read.

## Development

```sh
cargo test                       # unit tests, including MockHost-based tests
openidea-plugin build            # wasm32-wasip2 release build and checks
openidea-plugin link .           # link the folder into OpenIDEA for development
openidea-plugin check            # validate the package the way OpenIDEA will install it

# Unsigned package for local testing
openidea-plugin pack . --out dist/hakanngul.cucumber-java-<version>-unsigned.oiplugin

# Release package (keep the signing key outside the repository)
openidea-plugin pack . --key <key-file> --publisher hakanngul --out dist/hakanngul.cucumber-java-<version>.oiplugin
```

### Project layout

| Path | Contents |
| --- | --- |
| `src/lib.rs` | `Plugin` implementation, providers, diagnostics, file actions, views, run commands, tests |
| `src/gherkin.rs` | English and Turkish Gherkin parser |
| `src/cucumber_expr.rs` | Cucumber Expression and regex matching, snippet generation |
| `src/java_steps.rs` | Java and Kotlin annotation scanner, runner detection, editing of Java classes |
| `src/format.rs` | Gherkin formatter |
| `src/panel.rs` | Data model and messages for the Cucumber panel |
| `src/cache.rs` | Project cache and path helpers |
| `web/` | Panel page (HTML, CSS and JavaScript) |

### Continuous integration and releases

- `.github/workflows/ci.yml` runs `cargo test` and `openidea-plugin build` on every pull request and on pushes to `main`.
- `.github/workflows/release.yml` runs when a `v*` tag is pushed. It checks that the tag matches `version` in `plugin.toml`, builds and signs the package with the `OIPLUGIN_KEY` secret, creates the GitHub release, and prints the index entry.
- The community index is maintained in [`l0ng-ai/openidea-plugins`](https://github.com/l0ng-ai/openidea-plugins). Each release is added there with its package URL and SHA-256 hash. The publisher's public key is listed in the index. The private key is never committed to this repository.

## License

Released under the [MIT License](LICENSE).
