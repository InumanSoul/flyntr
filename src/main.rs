//! Legacy `pedilac` binary. Same CLI as `flyntr`; see [`pedilac::cli`].

fn main() -> std::process::ExitCode {
    pedilac::cli::main(pedilac::cli::Prog::Pedilac)
}
