# newtype: smart constructors and parse, don't validate

Contents:

1. [The pattern](#1-the-pattern)
2. [Parse, don't validate](#2-parse-dont-validate)
3. [Acceptance traits (fold-in)](#3-acceptance-traits-fold-in)
4. [Ecosystem accelerators](#4-ecosystem-accelerators)
5. [When not to apply](#5-when-not-to-apply)
6. [Review quick-checks](#6-review-quick-checks)

## 1. The pattern

Tuple struct, private field, fallible constructor. Privacy prevents invalid instances outside the defining module (Encapsulation):

```rust
pub struct Email(String);

#[derive(Debug, thiserror::Error)]
#[error("invalid email: {0}")]
pub struct EmailError(String);

impl Email {
    /// Validate once, here. Everywhere else, the type is the proof.
    pub fn parse(raw: &str) -> Result<Self, EmailError> {
        if raw.contains('@') && !raw.is_empty() {
            Ok(Email(raw.to_owned()))
        } else {
            Err(EmailError(raw.to_owned()))
        }
    }

    pub fn as_str(&self) -> &str { &self.0 }
}

impl FromStr for Email {
    type Err = EmailError;
    fn from_str(s: &str) -> Result<Self, Self::Err> { Email::parse(s) }
}
// now: "user@example.com".parse::<Email>() works too
```

Rules:

- Name the constructor for its action (`parse`, `new`, `try_from`-style);
  return `Result`, never a silently-lossy `From<String>`.
- Offer explicit accessors (`as_str`), not `Deref`. `Deref` re-exposes the
  inner type's full API and silently voids the invariant (reserved for smart pointers).
- Implement `From<Email> for String` for the *safe* outward direction
  (a valid email is always a string; the reverse is not true).
- `#[repr(transparent)]` when FFI or size guarantees matter. The
  newtype is zero-cost at runtime.

Two-value domain: an enum, never two `bool` parameters. `send(&msg, true, false)`
is unreadable and un-extensible; name the states:

```rust
pub enum Delivery { Sync, Async }
pub fn send(msg: &Msg, via: Delivery) -> Result<Receipt, SendError>
```

## 2. Parse, don't validate

Credit: Alexis King's essay. **Parse at the boundary, never validate on the way through.**

Anti-pattern: validation without a type change discards proof; downstream re-checks or trusts:

```rust
fn send(input: &str) -> Result<Receipt, SendError> {
    let email = validate_email(input)?;   // returns (): proof is lost
    // ... every line below still "knows" only that input is a &str
    let _ = email;
    deliver(input)
}
```

Fix: the check *changes the type*; proof travels with the value, so downstream
needs no checks:

```rust
fn main() -> Result<(), AppError> {
    let email = Email::parse(cli.value_of("email"))?;  // boundary: parse
    send(email)?;                                      // interior: trust
    Ok(())
}

fn send(email: Email) -> Result<Receipt, SendError> { /* no checks */ }
```

Boundary: `main`/CLI parsing, HTTP route handlers, config loading, socket
message decode. Interior receives parsed types. Replace `validate_*` returning
`bool` or `Result<()>` with discarded proof with constructors.

## 3. Acceptance traits (fold-in)

Two symmetric rules:

- **Store the most specific type** (the newtype).
- **Accept the most general type that converts into it**, so callers
  never convert for you:

```rust
pub fn load_config(path: impl AsRef<Path>) -> Result<Config, ConfigError>

pub fn log_in(name: impl Into<UserName>) -> Session   // raw or typed both work
```

Conventions:

- `impl AsRef<str>` / `AsRef<Path>` for borrowed read-only inputs
  (`&str`, `&String`, `&Path`, `PathBuf` all pass).
- `impl Into<T>` when you will own or store the value.
- `impl FromStr` on the newtype so `"x".parse::<T>()` works; `TryFrom`
  for conversions between your own types.
- Do not stack both `T` and `impl Into<T>` overloads: one acceptance
  trait per parameter.

This is the inbound mirror of the newtype's outbound `From`.

## 4. Ecosystem accelerators

- `nutype`: derives smart constructors from declarative sanitizers and
  validators; use when a codebase accumulates many small newtypes
  (verify current API).
- `secrecy`: `SecretString` type that redacts `Debug` output; the
  newtype pattern applied to *sensitivity*: secrets are typed so they
  cannot be logged accidentally.

Both replace boilerplate, not invariant design.

## 5. When not to apply

- Internal one-off helpers and prototypes: a checked `&str`
  is fine until a second caller appears (YAGNI).
- One use site and one construction path already
  (the module *is* the invariant).
- Data crossing no trust boundary, straight into
  serialization (an internal cache key stays `String`).

## 6. Review quick-checks

- Public API parameters of raw `String`/`u64`/`bool` carrying domain
  meaning. Primitive obsession.
- `validate_*` with discarded proof (returns `bool` or
  `Result<(), _>`): replace with constructors (Parse, don't validate).
- One check in several places: parse at the
  boundary instead.
- `Deref` on a newtype: invariant leak. Explicit accessors.
- `bool` parameters at call sites: a two-state enum.
