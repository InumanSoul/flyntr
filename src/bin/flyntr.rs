//! `flyntr` binary: the current name of the compiler CLI. Shares one entry
//! point with the legacy `pedilac` binary; see [`pedilac::cli`].

fn main() -> std::process::ExitCode {
    pedilac::cli::main(pedilac::cli::Prog::Flyntr)
}
