//! wasm32 cdylib wrapper for the xudanu engine.
//!
//! `xudanu` builds as an rlib only: its historical
//! `crate-type = ["cdylib", "rlib"]` produced a native dylib nothing
//! ever loaded, and linking that dylib broke cargo-fuzz builds (see
//! docs/dev/FR-175-detector-layer.md). But wasm-pack and
//! wasm-bindgen need a cdylib to process, so this crate supplies
//! exactly that — for wasm32 only — by re-exporting the engine's
//! wasm-bindgen surface (`xudanu::wasm`) verbatim.
//!
//! `#[wasm_bindgen]` exports are wasm-level exported symbols, so
//! they survive the rlib → cdylib link intact: the generated JS
//! surface is identical to the pre-FR-175 xudanu cdylib. The whole
//! crate is gated to wasm32; on native targets it compiles to
//! nothing (native consumers link the xudanu rlib directly).

#![cfg(target_arch = "wasm32")]

pub use xudanu::wasm::*;
