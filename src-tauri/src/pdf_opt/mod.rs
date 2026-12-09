pub mod font_subset;
pub mod objects;
pub mod optimizer;

#[cfg(test)]
mod tests;

pub use optimizer::{
    optimize_once, optimize_pdf_sync, OptimizeResult, FILE_LIMIT, OPTIMIZE_LEVELS, UPLOAD_LIMIT,
};
