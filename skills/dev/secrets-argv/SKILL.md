---
name: secrets-argv
description: >-
  Keep secrets out of process argv, which /proc, ps, shell history, and audit
  logs expose. Stage them in a 0600 file, protected config, or stdin.
  Triggers: password or token passed as a flag. Ansible, shell, curl.
---

# secrets-argv

Never pass secrets in argv: world-readable (`/proc/<pid>/cmdline`, `ps auxfw`);
shell history, sudo/audit logs, agent transcripts capture it.

## The pattern: secret goes in a protected file, argv carries only the path

1. Secret → `mktemp` file; `chmod 600` immediately.
2. Command's "read from file" flag → path.
3. Never echo, `debug:`-print, or log secret/file contents.
4. Always delete file afterwards, including on failure.

### Ansible

```yaml
- name: Stage auth secret
  ansible.builtin.copy:
    content: "{{ secret_value }}"
    dest: "{{ _tmp_auth }}"
    mode: "0600"
  vars:
    _tmp_auth: "/tmp/{{ inventory_hostname }}-auth-{{ 99999999 | random }}"
  no_log: true
  diff: false

- name: Enroll using the file path, not the secret
  ansible.builtin.command:
    cmd: "{{ tool }} --auth-file={{ _tmp_auth }}"
  no_log: true
  diff: false

- name: Remove staged secret
  ansible.builtin.file:
    path: "{{ _tmp_auth }}"
    state: absent
  always: true   # inside a block, or run as its own always-cleanup task
  no_log: true
```

- Every secret-touching task: `no_log: true` **and** `diff: false`; `no_log` alone shows diffs.
- argv: file **path** only (`--auth-file=…`, `--auth-key=file:…`).
- Cleanup in `always` block for failure paths.

### Raw shell

```sh
AUTH=$(mktemp)          # /tmp is 0700 on modern distros; chmod anyway
chmod 600 "$AUTH"
trap 'rm -f "$AUTH"' EXIT
printf '%s' "$SECRET" >"$AUTH"
tool --auth-file="$AUTH"   # not: tool --password="$SECRET"
```

### curl / HTTP

PUT file with `--data-binary @file`; `-K` (config file) for header tokens.
Never `curl -H "Authorization: Bearer $TOKEN"`.

## Preference order

1. Native secret-file/stdin (`--auth-key=file:…`, `--password-stdin`, `-K`): no staging.
2. Protected tempfile + path.
3. Prompt/askpass, interactive only.

## Why not env vars?

`FOO=secret cmd` avoids argv but lands in history/xtrace. Env from guarded file
(`ENV_FILE`) with `set -x` care is acceptable; file/stdin safest.
