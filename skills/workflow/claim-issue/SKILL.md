---
name: claim-issue
description: >-
  Claim or release a GitHub issue's `in-progress` label: add it when work
  takes over an issue, remove it when that issue closes resolved or its
  work pauses, is abandoned, or is handed off. Triggers: taking over or
  resuming a GitHub issue, pausing/abandoning/handing off claimed work,
  closing a resolved issue. Not for other triage labels, or non-GitHub
  trackers.
---

# Claim issue

Owns the `in-progress` label lifecycle for GitHub issues, via `gh` only.

## Claim (takeover)

Idempotent: re-claiming a claimed issue is a no-op success.

Claim OPEN issues only (`gh issue view <N> --json state`); on CLOSED,
release instead of add; on unknown state, report and skip (no label
change). Ensure the label exists — create it only if missing; never
update an existing repo label:

```sh
gh label list --search in-progress --limit 1000 --json name --jq '.[].name' \
  | grep -qx in-progress || \
  gh label create in-progress --color 1d76db --description "Work in progress"
state="$(gh issue view <N> --json state --jq .state)"
if [ "$state" = "OPEN" ]; then
  gh issue edit <N> --add-label in-progress
elif [ "$state" = "CLOSED" ]; then
  gh issue edit <N> --remove-label in-progress
else
  echo "claim-issue: state unknown for #<N> (got '$state'); skipped" >&2
fi
```

Multi-issue takeover: repeat per taken issue.

Done when: each taken OPEN issue carries `in-progress`, each taken
CLOSED one does not; other labels unchanged.

## Release

```sh
gh issue edit <N> --remove-label in-progress
```

Release when:

- The issue is resolved and closed (@issue-closeout).
- Its work is explicitly paused, abandoned, or handed off: run the same
  remove command on that decision (the manual release path).
- A claim attempt on a CLOSED issue: release instead of add (Claim guard).

No release outside these conditions.

Multi-issue closeout: repeat the remove per resolved issue.

Done when: each released issue no longer carries `in-progress`.

## Keep

Leave the label while work is in flight: `stop=local`, `stop=pr` or an
open PR, CI failing, or a natural stop point with no explicit release
decision. A referenced-only issue keeps the label at closeout; its own
resolved closeout releases it.

## Safety rules

- Add/remove `in-progress` only; preserve every other label.
- Never block the takeover or close on a label failure: on `gh` or
  label-create failure, report it and continue.
- Never remove the label outside the release conditions above.
- Never release a referenced-only issue at another issue's closeout.
