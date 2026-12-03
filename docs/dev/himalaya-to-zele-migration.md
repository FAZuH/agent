# Himalaya to zele migration

Status: reading path executed 2026-11-11.
Scope: repo mail tooling only. OmaMail, the mail servers, and the IMAP data are unchanged.

## Done

- zele 0.11.0 installed. Five accounts authenticate over IMAP and SMTP:
  two personal mailboxes and three organisation mailboxes.
- One organisation account uses a mailcow app token from a file under
  `~/.secrets/`; its old env password was stale.
- One organisation domain is an alias domain, not a mailbox. Its env file is
  now disabled; use the primary admin address for that organisation.
- Secrets live in `~/.secrets/mail/*.env` (dir 0700, files 0600). The old
  directory and its symlinks are gone.
- `scripts/himalaya-gen-config` and `~/.local/bin/himalaya-gen-config` are
  deleted. `~/.config/himalaya/config.toml` remains as a static fallback.
- `scripts/crates/octask/tests/{unit_text,transfer}.rs` use `~/.secrets/mail`.
- `install.sh` lists `zele` in `required_packages`.
- `fazuh-email` documents zele first and the five accounts; `agent-map` lists
  `zele` and no longer lists the retired generator.

## Command mapping

| Himalaya | zele |
|---|---|
| `himalaya --json account list` | `zele whoami` |
| `himalaya --json -a "<alias>" envelope list -s 50` | `zele mail list --limit 50 --account "<alias>"` |
| `himalaya -a "<alias>" message read <id>` | `zele mail read <thread-id> --account "<alias>"` |
| numeric IDs | `INBOX:<uid>` thread IDs |
| JSON | YAML |

## Open decisions

- Credential isolation. zele cannot read `$CREDENTIALS_DIRECTORY`; it needs
  `~/.zele/sqlite.db`, which holds credentials and cached bodies. Accept the
  0600 DB, or add a wrapper that logs in from `$CREDENTIALS_DIRECTORY/mail`.
- Version pin. zele is 0.x with one maintainer. Pin `0.11.0` and re-test after
  upgrades; output and flags can change.

## Rollback

The reading path can fall back to Himalaya without data changes: restore
`scripts/himalaya-gen-config` from git history, regenerate
`~/.config/himalaya/config.toml`, and re-enable the alias env file if needed.

## Verification

- `zele whoami` lists five non-test accounts, all Authenticated.
- `cargo test -p octask` passes with the new credential path.
- `zele mail list` and `zele mail read` leave the Seen flag unchanged.
