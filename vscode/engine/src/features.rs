//! Editor features on top of the shared modules: completion, hover, definitions,
//! diagnostics, formatting, highlights, symbols, run lenses, step-definition
//! creation and run arguments. The logic mirrors `src/lib.rs` (the OpenIDEA
//! plugin); only the types differ, because this crate returns plain JSON-shaped
//! structs to the VS Code extension instead of host types.

use crate::cache::{CucumberCache, is_feature_path, is_java_path, relative_to};
use crate::cucumber_expr::{match_step, snippet_for_pattern};
use crate::format::{FormatSettings, format_feature};
use crate::gherkin::{
    Dialect, ParsedFeature, ScenarioKind, detect_dialect, matched_step_text, parse_feature, placeholders,
    step_at_line, step_line_info, utf16_len,
};
use crate::java_steps::{
    GeneratedStep, StepDefinition, append_steps_to_java, cucumber_runner_info, existing_method_names,
    generate_step_with_annotation, new_step_file,
};
use crate::panel;
use openidea_plugin::{Position, Range, TextEdit};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

pub const SOURCE: &str = "Cucumber Java";

// ------------------------------------------------------------------ helpers

fn byte_of_utf16_col(line: &str, col: u32) -> usize {
    let mut units = 0u32;
    for (i, ch) in line.char_indices() {
        if units >= col {
            return i;
        }
        units += ch.len_utf16() as u32;
    }
    line.len()
}

/// The line `n` of `text` without its trailing carriage return.
fn line_at(text: &str, n: u32) -> &str {
    text.split('\n').nth(n as usize).unwrap_or("").trim_end_matches('\r')
}

fn line_range(line: u32, text: &str) -> Range {
    Range::new(Position::new(line, 0), Position::new(line, utf16_len(text)))
}

fn join_root(root: &str, rel: &str) -> String {
    let r = root.trim_end_matches(['/', '\\']);
    if r.is_empty() { rel.to_owned() } else { format!("{r}/{rel}") }
}

fn truncate_label(text: &str, max: usize) -> String {
    let chars: Vec<char> = text.chars().collect();
    if chars.len() <= max {
        text.to_owned()
    } else {
        let mut s: String = chars[..max].iter().collect();
        s.push('…');
        s
    }
}

fn range_on(line: &str, line_no: u32, start: u32, end: u32) -> Range {
    let len = utf16_len(line);
    let s = start.min(len);
    let e = end.max(s).min(len);
    Range::new(Position::new(line_no, s), Position::new(line_no, e))
}

/// Whether a Java or Kotlin source mentions Cucumber (the indexer's pre-filter).
pub fn is_cucumber_source_text(text: &str) -> bool {
    text.contains("io.cucumber")
        || text.contains("@Given(")
        || text.contains("@When(")
        || text.contains("@Then(")
        || text.contains("@And(")
        || text.contains("@But(")
        || text.contains("@Step(")
        || text.contains("@RunWith")
        || text.contains("@Cucumber")
}

/// Whether `path` is a feature file, or a Java/Kotlin file that Cucumber code could live in.
fn is_feature_document(path: &str, language: &str) -> bool {
    is_feature_path(path) || language == "gherkin"
}

// ------------------------------------------------------------------ indexing

/// Updates the index for one file. Feature files are always indexed; Java and
/// Kotlin files only when they mention Cucumber (otherwise any stale entry is dropped).
pub fn index_file(cache: &mut CucumberCache, path: &str, text: &str) {
    if is_feature_path(path) {
        cache.update(path, text);
    } else if is_java_path(path) {
        if is_cucumber_source_text(text) {
            cache.update(path, text);
        } else {
            cache.java.remove(path);
        }
    }
}

/// Drops every indexed file under `root`, before the workspace is rescanned.
pub fn remove_root(cache: &mut CucumberCache, root: &str) {
    cache.features.retain(|p, _| !crate::cache::is_under(p, root));
    cache.java.retain(|p, _| !crate::cache::is_under(p, root));
}

// ------------------------------------------------------------------ completion

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CompletionOut {
    pub label: String,
    /// "method" (step definition), "text" (step used in a feature) or "value" (tag).
    pub kind: &'static str,
    pub detail: Option<String>,
    pub documentation: Option<String>,
    pub insert_text: String,
    pub snippet: bool,
    pub filter_text: String,
    pub sort_text: Option<String>,
    pub range: Range,
}

fn collect_used_steps(cache: &CucumberCache, root: Option<&str>, current_path: &str) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    for (path, feature) in cache.features(root) {
        if path == current_path {
            continue;
        }
        for sc in &feature.scenarios {
            for step in &sc.steps {
                if !step.text.is_empty() && !step.text.contains('<') {
                    out.insert(step.text.clone());
                }
            }
        }
    }
    out
}

fn collect_tags(cache: &CucumberCache, root: Option<&str>) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    for (_, feature) in cache.features(root) {
        if let Some(head) = &feature.feature {
            out.extend(head.tags.iter().map(|t| t.name.clone()));
        }
        for r in &feature.rules {
            out.extend(r.tags.iter().map(|t| t.name.clone()));
        }
        for sc in &feature.scenarios {
            out.extend(sc.tags.iter().map(|t| t.name.clone()));
            for ex in &sc.examples {
                out.extend(ex.tags.iter().map(|t| t.name.clone()));
            }
        }
    }
    out
}

fn tag_completion_items(line: &str, line_no: u32, at_col: u32, tags: &BTreeSet<String>) -> Option<Vec<CompletionOut>> {
    let caret = byte_of_utf16_col(line, at_col);
    let before = line.get(..caret)?;
    let first_non_space = before.len() - before.trim_start().len();
    if !before[first_non_space..].starts_with('@') {
        return None;
    }
    let token_start = before
        .char_indices()
        .rev()
        .find(|(_, c)| c.is_whitespace())
        .map(|(i, c)| i + c.len_utf8())
        .unwrap_or(0);
    let token = &before[token_start..];
    if !token.starts_with('@') || !token.chars().skip(1).all(|c| c.is_alphanumeric() || matches!(c, '_' | '-' | '.')) {
        return None;
    }
    let end = line[caret..].find(char::is_whitespace).map_or(line.len(), |i| caret + i);
    let range = Range::new(
        Position::new(line_no, utf16_len(&line[..token_start])),
        Position::new(line_no, utf16_len(&line[..end])),
    );
    Some(
        tags.iter()
            .filter(|tag| tag.starts_with(token))
            .map(|tag| CompletionOut {
                label: tag.clone(),
                kind: "value",
                detail: Some("Tag used in this project".into()),
                documentation: None,
                insert_text: tag.clone(),
                snippet: false,
                filter_text: tag.clone(),
                sort_text: None,
                range,
            })
            .collect(),
    )
}

#[allow(clippy::too_many_arguments)]
fn step_completion_items(
    feature_path: &str,
    line: &str,
    line_no: u32,
    at_col: u32,
    dialect: Dialect,
    defs: &[&StepDefinition],
    root: Option<&str>,
    used_steps: &BTreeSet<String>,
) -> Vec<CompletionOut> {
    let Some(info) = step_line_info(line, dialect) else { return Vec::new() };
    if at_col < info.text_start_col {
        return Vec::new();
    }
    let caret = byte_of_utf16_col(line, at_col);
    if caret < info.text_start_byte || caret > line.len() {
        return Vec::new();
    }
    let typed = line[info.text_start_byte..caret].trim_start().to_lowercase();
    let replace = Range::new(Position::new(line_no, info.text_start_col), Position::new(line_no, utf16_len(line)));
    let root_str = root.unwrap_or("");
    let mut scored: Vec<(u8, u8, String, CompletionOut)> = Vec::new();
    let mut seen_patterns: BTreeSet<String> = BTreeSet::new();
    for d in defs {
        if !seen_patterns.insert(d.pattern.clone()) {
            continue;
        }
        let snippet = snippet_for_pattern(&d.pattern);
        let display_lower = snippet.display.to_lowercase();
        let prefix = if typed.is_empty() || display_lower.starts_with(&typed) {
            0
        } else if display_lower.contains(&typed) {
            1
        } else {
            2
        };
        let weight = u8::from(d.annotation != info.kind.annotation());
        let rel = relative_to(&d.path, root_str);
        let mut doc = format!("**@{}** `{}`\n\n`{}:{}`", d.annotation, d.pattern, rel, d.line + 1);
        if let Some(m) = &d.method_name {
            doc.push_str(&format!(" · `{m}()`"));
        }
        let sort = format!("{prefix}{weight}{}", snippet.display.to_lowercase());
        let item = CompletionOut {
            label: snippet.display.clone(),
            kind: "method",
            detail: Some(format!("Cucumber step @{} — {}:{}", d.annotation, rel, d.line + 1)),
            documentation: Some(doc),
            insert_text: snippet.insert.clone(),
            snippet: snippet.placeholders > 0,
            filter_text: snippet.display.clone(),
            sort_text: Some(sort.clone()),
            range: replace,
        };
        scored.push((prefix, weight, sort, item));
    }
    scored.sort_by(|a, b| (a.0, a.1, &a.2).cmp(&(b.0, b.1, &b.2)));
    let mut items: Vec<CompletionOut> = scored.into_iter().map(|(_, _, _, i)| i).collect();
    let mut used_count = 0usize;
    for step_text in used_steps {
        if used_count >= 80 {
            break;
        }
        let lower = step_text.to_lowercase();
        if !typed.is_empty() && !lower.starts_with(&typed) && !lower.contains(&typed) {
            continue;
        }
        if step_text == &info.text && feature_path.is_empty() {
            continue;
        }
        items.push(CompletionOut {
            label: step_text.clone(),
            kind: "text",
            detail: Some("Step text used in project features".into()),
            documentation: None,
            insert_text: step_text.clone(),
            snippet: false,
            filter_text: step_text.clone(),
            sort_text: Some(format!("1{lower}")),
            range: replace,
        });
        used_count += 1;
        if items.len() >= 200 {
            break;
        }
    }
    items.truncate(200);
    items
}

pub fn complete(cache: &CucumberCache, path: &str, language: &str, text: &str, line: u32, character: u32, root: Option<&str>) -> Vec<CompletionOut> {
    if !is_feature_document(path, language) {
        return Vec::new();
    }
    let text_line = line_at(text, line);
    let tags = collect_tags(cache, root);
    if let Some(items) = tag_completion_items(text_line, line, character, &tags) {
        if !items.is_empty() {
            return items;
        }
    }
    let dialect = detect_dialect(text);
    let defs = cache.definitions(root);
    let used = collect_used_steps(cache, root, path);
    step_completion_items(path, text_line, line, character, dialect, &defs, root, &used)
}

// ------------------------------------------------------------------ hover and definitions

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Hit {
    pub path: String,
    /// 0-based line of the annotation.
    pub line: u32,
    pub annotation: String,
    pub pattern: String,
    pub arguments: Vec<String>,
}

/// The step under the caret and the definitions that match it.
pub fn step_hits(cache: &CucumberCache, text: &str, line: u32, root: Option<&str>) -> Option<(Range, Vec<Hit>, String, bool)> {
    let parsed = parse_feature(text);
    let (scenario, step) = step_at_line(&parsed, line)?;
    let matched = matched_step_text(scenario, step);
    let defs = cache.definitions(root);
    let mut hits = Vec::new();
    for d in defs {
        if let Some(caps) = match_step(&d.pattern, &matched) {
            hits.push(Hit {
                path: d.path.clone(),
                line: d.line,
                annotation: d.annotation.clone(),
                pattern: d.pattern.clone(),
                arguments: caps,
            });
        }
    }
    let range = Range::new(Position::new(step.line, step.start_col), Position::new(step.line, step.end_col));
    let ambiguous = hits.len() > 1;
    Some((range, hits, matched, ambiguous))
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HoverOut {
    pub markdown: String,
    pub range: Range,
}

pub fn hover(cache: &CucumberCache, path: &str, language: &str, text: &str, line: u32, root: Option<&str>) -> Option<HoverOut> {
    if !is_feature_document(path, language) {
        return None;
    }
    let (range, hits, _, ambiguous) = step_hits(cache, text, line, root)?;
    if hits.is_empty() {
        return None;
    }
    let root_str = root.unwrap_or("");
    let mut md = String::from("**Cucumber step definition**\n\n");
    for h in &hits {
        let rel = relative_to(&h.path, root_str);
        md.push_str(&format!("- `@{}` `{}` — `{}:{}`", h.annotation, h.pattern, rel, h.line + 1));
        md.push('\n');
        if !h.arguments.is_empty() {
            let args: Vec<String> = h.arguments.iter().enumerate().map(|(i, c)| format!("`#{}` = `{}`", i + 1, c)).collect();
            md.push_str(&format!("  - arguments: {}\n", args.join(", ")));
        }
    }
    if ambiguous {
        md.push_str("\n_Ambiguous step: more than one definition matches._\n");
    }
    Some(HoverOut { markdown: md, range })
}

/// Definitions of the step under the caret (go to definition). Empty when there is none.
pub fn definitions(cache: &CucumberCache, path: &str, language: &str, text: &str, line: u32, root: Option<&str>) -> Vec<Hit> {
    if !is_feature_document(path, language) {
        return Vec::new();
    }
    step_hits(cache, text, line, root).map(|(_, hits, _, _)| hits).unwrap_or_default()
}

// ------------------------------------------------------------------ diagnostics

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Related {
    pub path: String,
    pub line: u32,
    pub message: String,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticOut {
    pub range: Range,
    /// "error" or "warning".
    pub severity: &'static str,
    pub message: String,
    pub code: &'static str,
    pub related: Vec<Related>,
}

fn diag(range: Range, severity: &'static str, message: String, code: &'static str) -> DiagnosticOut {
    DiagnosticOut { range, severity, message, code, related: Vec::new() }
}

/// Feature diagnostics. `report_undefined` adds a warning for steps no definition matches;
/// the caller enables it only once the project has been indexed.
pub fn diagnostics(text: &str, defs: &[&StepDefinition], root: Option<&str>, report_undefined: bool) -> Vec<DiagnosticOut> {
    let parsed = parse_feature(text);
    let lines: Vec<&str> = text.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l)).collect();
    let line_of = |line: u32| lines.get(line as usize).copied().unwrap_or("");
    let root_str = root.unwrap_or("");
    let mut out: Vec<DiagnosticOut> = Vec::new();

    for sc in &parsed.scenarios {
        let is_outline = sc.kind == ScenarioKind::Outline;
        let mut outline_placeholder_names: BTreeSet<String> = BTreeSet::new();
        for step in &sc.steps {
            let phs = placeholders(&step.text);
            if is_outline {
                for p in &phs {
                    outline_placeholder_names.insert(p.name.clone());
                }
            } else {
                for p in &phs {
                    let line = line_of(step.line);
                    let range = range_on(line, step.line, step.start_col + p.start, step.start_col + p.end);
                    out.push(diag(
                        range,
                        "warning",
                        format!("Placeholder <{}> is only allowed in Scenario Outlines", p.name),
                        "outline-placeholder",
                    ));
                }
            }

            if let Some(header) = step.table.first() {
                let expected = header.cells.len();
                for row in step.table.iter().skip(1) {
                    if row.cells.len() != expected {
                        let line = line_of(row.line);
                        let start = row.cells.first().map(|c| c.start).unwrap_or(0);
                        let end = row.cells.last().map(|c| c.end).unwrap_or(utf16_len(line));
                        out.push(diag(
                            range_on(line, row.line, start, end),
                            "warning",
                            format!("Data table row has {} cell(s); the header has {expected}", row.cells.len()),
                            "data-table-columns",
                        ));
                    }
                }
            }

            if !defs.is_empty() || report_undefined {
                let matched = matched_step_text(sc, step);
                let hits: Vec<&&StepDefinition> =
                    defs.iter().filter(|d| match_step(&d.pattern, &matched).is_some()).collect();
                if hits.len() > 1 {
                    let line = line_of(step.line);
                    let related: Vec<Related> = hits
                        .iter()
                        .map(|d| Related {
                            path: d.path.clone(),
                            line: d.line,
                            message: format!("@{} \"{}\" ({})", d.annotation, d.pattern, relative_to(&d.path, root_str)),
                        })
                        .collect();
                    let mut d = diag(
                        range_on(line, step.line, step.start_col, step.end_col),
                        "error",
                        format!("Ambiguous step: {} step definitions match '{}'", hits.len(), truncate_label(&matched, 60)),
                        "ambiguous-step",
                    );
                    d.related = related;
                    out.push(d);
                } else if hits.is_empty() && report_undefined && !matched.is_empty() {
                    let line = line_of(step.line);
                    out.push(diag(
                        range_on(line, step.line, step.start_col, step.end_col),
                        "warning",
                        format!("Undefined step: no step definition matches '{}'", truncate_label(&matched, 60)),
                        "undefined-step",
                    ));
                }
            }
        }

        if is_outline {
            let line = line_of(sc.line);
            let name_range = range_on(line, sc.line, sc.name_start, sc.name_end.max(sc.name_start + 1));
            if sc.examples.is_empty() {
                out.push(diag(name_range, "warning", "Scenario Outline has no Examples table".into(), "outline-no-examples"));
            }
            let headers: BTreeSet<String> = sc
                .examples
                .iter()
                .filter_map(|e| e.header.as_ref())
                .flat_map(|h| h.cells.iter().map(|c| c.text.clone()))
                .collect();
            for step in &sc.steps {
                let line = line_of(step.line);
                for p in placeholders(&step.text) {
                    if !headers.contains(&p.name) {
                        out.push(diag(
                            range_on(line, step.line, step.start_col + p.start, step.start_col + p.end),
                            "warning",
                            format!("No Examples column '{}' for placeholder <{}> in this Scenario Outline", p.name, p.name),
                            "outline-parameter",
                        ));
                    }
                }
            }
            for ex in &sc.examples {
                if let Some(header) = &ex.header {
                    let expected = header.cells.len();
                    for cell in &header.cells {
                        if !outline_placeholder_names.contains(&cell.text) {
                            let line = line_of(header.line);
                            out.push(diag(
                                range_on(line, header.line, cell.start, cell.end),
                                "warning",
                                format!("Examples column '{}' is not used by any step of this Scenario Outline", cell.text),
                                "unused-example-column",
                            ));
                        }
                    }
                    for row in &ex.rows {
                        if row.cells.len() != expected {
                            let line = line_of(row.line);
                            let start = row.cells.first().map(|c| c.start).unwrap_or(0);
                            let end = row.cells.last().map(|c| c.end).unwrap_or(utf16_len(line));
                            out.push(diag(
                                range_on(line, row.line, start, end),
                                "warning",
                                format!("Examples row has {} cell(s); the header has {expected}", row.cells.len()),
                                "examples-columns",
                            ));
                        }
                    }
                }
            }
        }
    }
    out.truncate(5000);
    out
}

// ------------------------------------------------------------------ formatting, highlights, symbols

pub fn format(text: &str, tab_size: u32, insert_spaces: bool) -> String {
    format_feature(text, FormatSettings { tab_size, insert_spaces })
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HighlightOut {
    pub range: Range,
    /// "text" for reads, "write" for the Examples header.
    pub kind: &'static str,
}

pub fn highlights(text: &str, line: u32, character: u32) -> Vec<HighlightOut> {
    let parsed = parse_feature(text);
    let mut target: Option<(usize, String)> = None;
    for (si, sc) in parsed.scenarios.iter().enumerate() {
        for step in &sc.steps {
            if step.line != line {
                continue;
            }
            for p in placeholders(&step.text) {
                let start = step.start_col + p.start;
                let end = step.start_col + p.end;
                if character >= start && character <= end {
                    target = Some((si, p.name.clone()));
                    break;
                }
            }
        }
    }
    let Some((si, name)) = target else { return Vec::new() };
    let mut out = Vec::new();
    let sc = &parsed.scenarios[si];
    for step in &sc.steps {
        for p in placeholders(&step.text) {
            if p.name == name {
                out.push(HighlightOut {
                    range: Range::new(
                        Position::new(step.line, step.start_col + p.start),
                        Position::new(step.line, step.start_col + p.end),
                    ),
                    kind: "text",
                });
            }
        }
    }
    for ex in &sc.examples {
        if let Some(h) = &ex.header {
            for cell in &h.cells {
                if cell.text == name {
                    out.push(HighlightOut {
                        range: Range::new(Position::new(h.line, cell.start), Position::new(h.line, cell.end)),
                        kind: "write",
                    });
                }
            }
        }
    }
    out
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SymbolOut {
    pub name: String,
    pub detail: String,
    /// LSP-style kind name: "module", "namespace", "class", "method" or "enum".
    pub kind: &'static str,
    pub range: Range,
    pub selection_range: Range,
    /// Index of the parent symbol in this list; parents always come first.
    pub parent: Option<u32>,
}

/// An editor requires the selection range to lie inside the symbol's full range.
fn containing(range: Range, selection: Range) -> Range {
    let mut out = range;
    if selection.end > out.end {
        out.end = selection.end;
    }
    if selection.start < out.start {
        out.start = selection.start;
    }
    out
}

pub fn symbols(text: &str) -> Vec<SymbolOut> {
    let parsed: ParsedFeature = parse_feature(text);
    let mut out: Vec<SymbolOut> = Vec::new();
    let total_lines = parsed.line_count.max(1);
    let feature_idx = parsed.feature.as_ref().map(|f| {
        let idx = out.len() as u32;
        let sel = Range::new(Position::new(f.line, f.name_start), Position::new(f.line, f.name_end.max(f.name_start + 1)));
        out.push(SymbolOut {
            name: f.name.clone(),
            detail: "Feature".into(),
            kind: "module",
            range: containing(Range::new(Position::new(f.line, 0), Position::new(total_lines.saturating_sub(1), 0)), sel),
            selection_range: sel,
            parent: None,
        });
        idx
    });
    let mut rule_indices: BTreeMap<String, u32> = BTreeMap::new();
    for rule in &parsed.rules {
        let idx = out.len() as u32;
        let at = Range::new(Position::new(rule.line, 0), Position::new(rule.line, 0));
        let sel = Range::new(Position::new(rule.line, 0), Position::new(rule.line, 0));
        out.push(SymbolOut {
            name: rule.name.clone(),
            detail: "Rule".into(),
            kind: "namespace",
            range: containing(at, sel),
            selection_range: sel,
            parent: feature_idx,
        });
        rule_indices.insert(rule.name.clone(), idx);
    }
    for sc in &parsed.scenarios {
        let parent = sc.rule.as_ref().and_then(|r| rule_indices.get(r).copied()).or(feature_idx);
        let idx = out.len() as u32;
        let (kind, detail) = match sc.kind {
            ScenarioKind::Background => ("method", "Background"),
            ScenarioKind::Scenario => ("class", "Scenario"),
            ScenarioKind::Outline => ("class", "Scenario Outline"),
        };
        let sel = Range::new(
            Position::new(sc.line, sc.name_start),
            Position::new(sc.line, sc.name_end.max(sc.name_start + 1)),
        );
        out.push(SymbolOut {
            name: if sc.name.is_empty() { sc.keyword.clone() } else { sc.name.clone() },
            detail: detail.into(),
            kind,
            range: containing(Range::new(Position::new(sc.line, 0), Position::new(sc.end_line.max(sc.line), 0)), sel),
            selection_range: sel,
            parent,
        });
        for ex in &sc.examples {
            let sel = Range::new(
                Position::new(ex.line, ex.name_start),
                Position::new(ex.line, ex.name_end.max(ex.name_start + 1)),
            );
            let at = Range::new(Position::new(ex.line, 0), Position::new(ex.line, 0));
            out.push(SymbolOut {
                name: if ex.name.is_empty() { ex.keyword.clone() } else { ex.name.clone() },
                detail: "Examples".into(),
                kind: "enum",
                range: containing(at, sel),
                selection_range: sel,
                parent: Some(idx),
            });
        }
    }
    out
}

// ------------------------------------------------------------------ run lenses

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RunTarget {
    /// "feature", "scenario" or "runner".
    pub kind: &'static str,
    pub path: String,
    /// 0-based line of the scenario (scenario targets only).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line: Option<u32>,
    /// Fully qualified runner class (runner targets only).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub runner_class: Option<String>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LensOut {
    pub range: Range,
    pub title: String,
    pub target: RunTarget,
}

/// Run lenses: a feature line, each scenario line (not the Background), or a runner class.
pub fn lenses(path: &str, language: &str, text: &str) -> Vec<LensOut> {
    if is_java_path(path) || matches!(language, "java" | "kotlin") {
        let Some(info) = cucumber_runner_info(text) else { return Vec::new() };
        let line = line_at(text, info.line);
        return vec![LensOut {
            range: line_range(info.line, line),
            title: "Run Cucumber Tests".into(),
            target: RunTarget { kind: "runner", path: path.to_owned(), line: None, runner_class: Some(info.class) },
        }];
    }
    if !is_feature_document(path, language) {
        return Vec::new();
    }
    let parsed = parse_feature(text);
    let mut out = Vec::new();
    if let Some(feature) = &parsed.feature {
        out.push(LensOut {
            range: Range::new(
                Position::new(feature.line, feature.name_start),
                Position::new(feature.line, feature.name_end.max(feature.name_start + 1)),
            ),
            title: "Run Feature".into(),
            target: RunTarget { kind: "feature", path: path.to_owned(), line: None, runner_class: None },
        });
    }
    for sc in &parsed.scenarios {
        if sc.kind == ScenarioKind::Background {
            continue;
        }
        let at = Range::new(Position::new(sc.line, 0), Position::new(sc.line, 0));
        out.push(LensOut {
            range: at,
            title: format!("Run Scenario '{}'", sc.name),
            target: RunTarget { kind: "scenario", path: path.to_owned(), line: Some(sc.line), runner_class: None },
        });
    }
    out
}

// ------------------------------------------------------------------ undefined steps and step creation

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct ActionStep {
    pub line: u32,
    pub annotation: String,
    pub text: String,
}

/// Steps in the selected lines that no definition matches.
pub fn undefined_steps(text: &str, start_line: u32, end_line: u32, cache: &CucumberCache, root: Option<&str>) -> Vec<ActionStep> {
    let defs = cache.definitions(root);
    let parsed = parse_feature(text);
    let mut out = Vec::new();
    for sc in &parsed.scenarios {
        for step in &sc.steps {
            if step.line < start_line || step.line > end_line {
                continue;
            }
            let matched = matched_step_text(sc, step);
            if defs.iter().any(|d| match_step(&d.pattern, &matched).is_some()) {
                continue;
            }
            out.push(ActionStep { line: step.line, annotation: step.kind.annotation().to_owned(), text: matched });
        }
    }
    out
}

/// The Java/Kotlin file new step definitions go into, or `None` when there is no step class.
pub fn step_target(cache: &CucumberCache, root: &str, feature_path: &str) -> Option<String> {
    cache.best_step_file(root, Some(feature_path)).map(|(p, _)| p.to_owned())
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NewFileOut {
    pub path: String,
    pub text: String,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CreateOut {
    /// Edits to `target_path`, in the coordinates of the text that was passed in.
    pub edits: Vec<TextEdit>,
    /// A new `StepDefinitions.java` when there was no step class to extend.
    pub new_file: Option<NewFileOut>,
    pub open: String,
}

/// Builds the edits that add the given steps as Java methods. `target_path` and `target_text`
/// describe the existing step class (both absent when a new file is needed).
pub fn create_steps(
    cache: &CucumberCache,
    root: &str,
    target_path: Option<&str>,
    target_text: Option<&str>,
    steps: &[ActionStep],
) -> Result<CreateOut, String> {
    let mut existing: BTreeSet<String> = match target_path {
        Some(path) => {
            let mut set = cache.existing_methods(root, path);
            if let Some(text) = target_text {
                set.extend(existing_method_names(text));
            }
            set
        }
        None => cache.existing_methods(root, ""),
    };
    let mut generated: Vec<GeneratedStep> = Vec::new();
    for step in steps {
        let g = generate_step_with_annotation(&step.text, &step.annotation, &existing);
        existing.insert(g.method.clone());
        generated.push(g);
    }
    if let Some(path) = target_path {
        let original = target_text.ok_or_else(|| format!("{path}: the file text is needed to add steps"))?;
        let (edits, _) = append_steps_to_java(original, &generated).map_err(|e| format!("{path}: {e}"))?;
        return Ok(CreateOut { edits, new_file: None, open: path.to_owned() });
    }
    let path = join_root(root, "src/test/java/steps/StepDefinitions.java");
    let text = new_step_file(None, "StepDefinitions", &generated);
    Ok(CreateOut { edits: Vec::new(), new_file: Some(NewFileOut { path: path.clone(), text }), open: path })
}

// ------------------------------------------------------------------ runs

/// The build-tool arguments for one feature, scenario or runner class.
pub fn run_args(tool: &str, feature_rel: &str, line: Option<u32>, runner: Option<&str>) -> Vec<String> {
    let maven = tool == "maven";
    if let Some(r) = runner {
        if !feature_rel.is_empty() {
            // Scenario or feature run within a runner: the runner filter and the feature filter.
            let spec = feature_spec(feature_rel, line);
            let mut args = if maven { vec![format!("-Dtest={r}")] } else { vec!["--tests".to_owned(), r.to_owned()] };
            args.push(format!("-Dcucumber.features={spec}"));
            return args;
        }
        return if maven { vec![format!("-Dtest={r}")] } else { vec!["--tests".to_owned(), r.to_owned()] };
    }
    vec![format!("-Dcucumber.features={}", feature_spec(feature_rel, line))]
}

fn feature_spec(feature_rel: &str, line: Option<u32>) -> String {
    match line {
        // IDE lines are 0-based; Cucumber's `file.feature:line` filter is 1-based.
        Some(l) => format!("{feature_rel}:{}", l + 1),
        None => feature_rel.to_owned(),
    }
}

// ------------------------------------------------------------------ panel tree

pub fn tree(cache: &CucumberCache, root: Option<&str>) -> Value {
    let features = cache.features(root);
    if features.is_empty() {
        return serde_json::from_str(&panel::notice_message(
            "No .feature files found in this project. Create one with File › New, then press Refresh.",
        ))
        .unwrap_or(Value::Null);
    }
    let scenario_count: usize = features
        .iter()
        .map(|(_, parsed)| parsed.scenarios.iter().filter(|s| s.kind != ScenarioKind::Background).count())
        .sum();
    let (feature_count, _, def_count) = cache.counts(root);
    let status = format!("{feature_count} features · {scenario_count} scenarios · {def_count} step definitions");
    serde_json::from_str(&panel::tree_message(&features, root.unwrap_or(""), &status)).unwrap_or(Value::Null)
}

pub fn counts(cache: &CucumberCache, root: Option<&str>) -> (usize, usize, usize) {
    cache.counts(root)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn run_args_match_the_plugin() {
        assert_eq!(
            run_args("maven", "src/test/resources/login.feature", Some(4), Some("com.acme.RunCucumberTest")),
            vec!["-Dtest=com.acme.RunCucumberTest".to_owned(), "-Dcucumber.features=src/test/resources/login.feature:5".to_owned()]
        );
        assert_eq!(
            run_args("gradle", "features/login.feature", None, None),
            vec!["-Dcucumber.features=features/login.feature".to_owned()]
        );
        assert_eq!(
            run_args("gradle", "", None, Some("com.acme.R")),
            vec!["--tests".to_owned(), "com.acme.R".to_owned()]
        );
    }
}
