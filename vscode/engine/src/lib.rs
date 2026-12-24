//! WebAssembly engine for the Cucumber Java VS Code extension.
//!
//! The parsing, Cucumber Expression matching, Java scanning and formatting code is the
//! repository's own `src/` modules, included below by path so that the OpenIDEA plugin and
//! this engine share one implementation. `features` adapts them to editor requests.
//!
//! ABI (no wasm-bindgen): the host calls `alloc(len)`, writes a UTF-8 JSON request into the
//! buffer, then calls `call(ptr, len)`, which consumes the buffer and returns
//! `(out_ptr << 32) | out_len` for a UTF-8 JSON response. The host frees the response with
//! `dealloc(out_ptr, out_len)`. Every response is a JSON object; errors are `{"error": "..."}`.

#![allow(dead_code)]

#[path = "../../../src/gherkin.rs"]
pub mod gherkin;
#[path = "../../../src/cucumber_expr.rs"]
pub mod cucumber_expr;
#[path = "../../../src/java_steps.rs"]
pub mod java_steps;
#[path = "../../../src/format.rs"]
pub mod format;
#[path = "../../../src/cache.rs"]
pub mod cache;
#[path = "../../../src/panel.rs"]
pub mod panel;

pub mod features;

use cache::CucumberCache;
use features::{ActionStep, Hit};
use serde_json::{Value, json};
use std::cell::RefCell;

thread_local! {
    static STATE: RefCell<CucumberCache> = RefCell::new(CucumberCache::default());
}

// ------------------------------------------------------------------ ABI

/// Reserves `len` bytes of WebAssembly memory for the host to write into.
#[unsafe(no_mangle)]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    let mut buf: Vec<u8> = Vec::with_capacity(len);
    let ptr = buf.as_mut_ptr();
    std::mem::forget(buf);
    ptr
}

/// Frees a buffer returned by `alloc` or `call`.
///
/// # Safety
/// `ptr` and `len` must come from a previous `alloc` or `call` and not be freed twice.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dealloc(ptr: *mut u8, len: usize) {
    if len > 0 {
        drop(unsafe { Vec::from_raw_parts(ptr, 0, len) });
    }
}

/// Runs one request. Consumes the input buffer and returns the packed output pointer and length.
///
/// # Safety
/// `ptr` and `len` must describe a buffer obtained from `alloc` and filled with `len` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn call(ptr: *mut u8, len: usize) -> u64 {
    let input = unsafe { Vec::from_raw_parts(ptr, len, len) };
    let output = match std::str::from_utf8(&input) {
        Ok(text) => handle_json(text),
        Err(_) => json!({ "error": "the request is not valid UTF-8" }).to_string(),
    };
    drop(input);
    let mut bytes = output.into_bytes().into_boxed_slice();
    let out_len = bytes.len();
    let out_ptr = bytes.as_mut_ptr();
    std::mem::forget(bytes);
    ((out_ptr as u64) << 32) | out_len as u64
}

/// Handles one JSON request. Used by `call` and by the native unit tests.
pub fn handle_json(raw: &str) -> String {
    let request: Value = match serde_json::from_str(raw) {
        Ok(v) => v,
        Err(e) => return json!({ "error": format!("bad request: {e}") }).to_string(),
    };
    match STATE.with(|s| handle(&mut s.borrow_mut(), &request)) {
        Ok(v) => v.to_string(),
        Err(e) => json!({ "error": e }).to_string(),
    }
}

// ------------------------------------------------------------------ requests

fn text_of(req: &Value, key: &str) -> String {
    req.get(key).and_then(Value::as_str).unwrap_or("").to_owned()
}

fn root_of(req: &Value) -> Option<String> {
    req.get("root").and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_owned)
}

fn number_of(req: &Value, key: &str) -> u32 {
    req.get(key).and_then(Value::as_u64).unwrap_or(0) as u32
}

fn to_value<T: serde::Serialize>(value: T) -> Result<Value, String> {
    serde_json::to_value(value).map_err(|e| e.to_string())
}

fn handle(cache: &mut CucumberCache, req: &Value) -> Result<Value, String> {
    let op = req.get("op").and_then(Value::as_str).ok_or("the request has no \"op\"")?;
    let path = text_of(req, "path");
    let language = text_of(req, "language");
    let text = text_of(req, "text");
    let root = root_of(req);
    let root_ref = root.as_deref();
    match op {
        "index" => {
            features::index_file(cache, &path, &text);
            Ok(json!({}))
        }
        "forget" => {
            cache.features.remove(&path);
            cache.java.remove(&path);
            Ok(json!({}))
        }
        "remove" => {
            if let Some(r) = root_ref {
                features::remove_root(cache, r);
            }
            Ok(json!({}))
        }
        "complete" => {
            let items = features::complete(cache, &path, &language, &text, number_of(req, "line"), number_of(req, "character"), root_ref);
            Ok(json!({ "items": to_value(items)? }))
        }
        "hover" => {
            let hover = features::hover(cache, &path, &language, &text, number_of(req, "line"), root_ref);
            Ok(json!({ "hover": to_value(hover)? }))
        }
        "definitions" => {
            let hits: Vec<Hit> = features::definitions(cache, &path, &language, &text, number_of(req, "line"), root_ref);
            Ok(json!({ "definitions": to_value(hits)? }))
        }
        "diagnostics" => {
            let report_undefined = req.get("reportUndefined").and_then(Value::as_bool).unwrap_or(false);
            let is_feature = cache::is_feature_path(&path) || language == "gherkin";
            let out = if is_feature {
                let defs = cache.definitions(root_ref);
                features::diagnostics(&text, &defs, root_ref, report_undefined)
            } else {
                Vec::new()
            };
            Ok(json!({ "diagnostics": to_value(out)? }))
        }
        "format" => {
            let tab = req.get("tabSize").and_then(Value::as_u64).unwrap_or(2) as u32;
            let spaces = req.get("insertSpaces").and_then(Value::as_bool).unwrap_or(true);
            Ok(json!({ "text": features::format(&text, tab, spaces) }))
        }
        "highlights" => {
            let out = features::highlights(&text, number_of(req, "line"), number_of(req, "character"));
            Ok(json!({ "highlights": to_value(out)? }))
        }
        "symbols" => Ok(json!({ "symbols": to_value(features::symbols(&text))? })),
        "lenses" => Ok(json!({ "lenses": to_value(features::lenses(&path, &language, &text))? })),
        "undefined" => {
            let start = number_of(req, "startLine");
            let end = req.get("endLine").and_then(Value::as_u64).map_or(u32::MAX, |v| v as u32);
            let steps = features::undefined_steps(&text, start, end, cache, root_ref);
            Ok(json!({ "steps": to_value(steps)? }))
        }
        "target" => {
            let root = root.ok_or("the file is not in a workspace folder")?;
            Ok(json!({ "target": features::step_target(cache, &root, &path) }))
        }
        "create" => {
            let root = root.ok_or("the file is not in a workspace folder")?;
            let steps: Vec<ActionStep> = serde_json::from_value(req.get("steps").cloned().unwrap_or(Value::Null))
                .map_err(|e| format!("bad steps: {e}"))?;
            let target = req.get("target").and_then(Value::as_str).filter(|s| !s.is_empty());
            let target_text = req.get("targetText").and_then(Value::as_str);
            let out = features::create_steps(cache, &root, target, target_text, &steps)?;
            Ok(to_value(out)?)
        }
        "runArgs" => {
            let tool = text_of(req, "tool");
            let line = req.get("line").and_then(Value::as_u64).map(|v| v as u32);
            // An explicit runner class (runner lens) runs that class only.
            if let Some(runner) = req.get("runnerClass").and_then(Value::as_str).filter(|s| !s.is_empty()) {
                return Ok(json!({ "args": features::run_args(&tool, "", None, Some(runner)) }));
            }
            let root = root.ok_or("the file is not in a workspace folder")?;
            let rel = cache::relative_to(&path, &root);
            let runner = cache.runner_class(&root);
            Ok(json!({ "args": features::run_args(&tool, &rel, line, runner.as_deref()) }))
        }
        "tree" => Ok(features::tree(cache, root_ref)),
        "counts" => {
            let (features_n, scenarios, defs) = features::counts(cache, root_ref);
            Ok(json!({ "features": features_n, "scenarios": scenarios, "definitions": defs }))
        }
        other => Err(format!("unknown operation '{other}'")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn call_json(v: Value) -> Value {
        serde_json::from_str(&handle_json(&v.to_string())).unwrap()
    }

    #[test]
    fn unknown_operation_is_an_error() {
        let out = call_json(json!({ "op": "nope" }));
        assert!(out["error"].as_str().unwrap().contains("unknown operation"));
    }

    #[test]
    fn index_then_complete_uses_the_definitions() {
        call_json(json!({ "op": "index", "path": "/p/src/test/java/steps/LoginSteps.java", "root": "/p",
            "text": "package steps;\nimport io.cucumber.java.en.Given;\npublic class LoginSteps {\n  @Given(\"the user opens the login page\")\n  public void open() {}\n}\n" }));
        let out = call_json(json!({ "op": "complete", "path": "/p/features/a.feature", "language": "gherkin", "root": "/p",
            "text": "Feature: X\nScenario: S\n  Given the us\n", "line": 2, "character": 12 }));
        let items = out["items"].as_array().unwrap();
        assert!(items.iter().any(|i| i["label"] == "the user opens the login page"));
    }
}
