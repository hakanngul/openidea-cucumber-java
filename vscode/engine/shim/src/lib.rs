//! Position, range and text-edit types with the same shape as the OpenIDEA plugin SDK.
//! Lines and characters are 0-based; characters are UTF-16 code units, as in LSP.

use serde::{Deserialize, Serialize};

pub mod text {
    use super::Position;

    /// The position of byte offset `byte` in `text`.
    pub fn position(text: &str, byte: usize) -> Position {
        let before = &text[..byte.min(text.len())];
        let line = before.bytes().filter(|b| *b == b'\n').count() as u32;
        let line_start = before.rfind('\n').map_or(0, |i| i + 1);
        let character = before[line_start..].encode_utf16().count() as u32;
        Position { line, character }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct Position {
    pub line: u32,
    pub character: u32,
}

impl Position {
    pub fn new(line: u32, character: u32) -> Self {
        Self { line, character }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Range {
    pub start: Position,
    pub end: Position,
}

impl Range {
    pub fn new(start: Position, end: Position) -> Self {
        Self { start, end }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct TextEdit {
    pub range: Range,
    pub text: String,
}
