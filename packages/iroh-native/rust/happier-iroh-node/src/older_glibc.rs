//! Keeps the Linux addon loadable on glibc older than the build host's.
//!
//! C code compiled against glibc 2.38+ headers calls `__isoc23_strtol` and
//! `__isoc23_sscanf`, which older systems (Debian 12, Ubuntu 22.04) lack, so the
//! whole addon would fail to load there. The bundled C libraries parse only
//! decimal and hexadecimal numbers, where the older functions behave the same.
//! These two names therefore jump to them; the jump also carries `sscanf`'s
//! variable arguments unchanged.

#[cfg(target_arch = "x86_64")]
macro_rules! jump {
    ($name:literal, $target:literal) => {
        core::arch::global_asm!(
            concat!(".globl ", $name),
            concat!(".hidden ", $name),
            concat!(".type ", $name, ", @function"),
            concat!($name, ":"),
            concat!("jmp ", $target, "@PLT"),
        );
    };
}

#[cfg(target_arch = "aarch64")]
macro_rules! jump {
    ($name:literal, $target:literal) => {
        core::arch::global_asm!(
            concat!(".globl ", $name),
            concat!(".hidden ", $name),
            concat!(".type ", $name, ", %function"),
            concat!($name, ":"),
            concat!("b ", $target),
        );
    };
}

jump!("__isoc23_strtol", "strtol");
jump!("__isoc23_sscanf", "sscanf");
