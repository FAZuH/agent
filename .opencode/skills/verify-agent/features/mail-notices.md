# Mail notices

A session gets an Agent Mail identity, and new mail appears in it as a notice.

## Sub-features

- `mail-register`: the model calls `mail_register`; the session gets one identity and watches its inbox. Calling it again keeps the identity.
- `mail-notice`: each new mail appears once in each session, fenced in `<agent-mail>`.
- `mail-wake`: the notice starts a model turn in an idle session.
- `mail-busy`: a running session reads the notice without being interrupted.
- `mail-cap`: at most 3 wakes until a turn succeeds or the plugin reloads; failed or interrupted runs do not re-arm.
- `mail-reload`: every session still gets mail after plugins reload.

## How to get to it (user POV)

- Open sessions in one or more directories; the agent calls `mail_register`.
- Another agent sends mail; the notice appears without any user action.

## Driving it with control-agent

Needs a real model: a `--no-model` session never calls `mail_register`, so it
never gets an identity. Three directories give three locations, the case where
duplicates show.

```sh
$C launch && $C doctor
D1=$(mktemp -d); D2=$(mktemp -d); D3=$(mktemp -d)
S1=$($C new --dir $D1); S2=$($C new --dir $D2); S3=$($C new --dir $D3)
for S in $S1 $S2 $S3; do
  $C prompt $S 'Call the mail_register tool once, then reply with exactly: done.'
  $C wait $S
  $C messages $S
done
$C mail-push        # prints the subject, e.g. "verify 101", and 3 identities
sleep 20            # several polls, so a late duplicate has time to land
for S in $S1 $S2 $S3; do $C wait $S; done
for S in $S1 $S2 $S3; do
  $C messages $S | jq -s --arg subj 'verify 101' '
    ([.[] | select(.type=="synthetic" and (.text | contains($subj)))] | first) as $n
    | {
        notices: ([.[] | select(.type=="synthetic" and (.text | contains($subj)))] | length),
        woken: ($n != null and any(.[]; .type=="assistant" and .time.created > $n.time.created))
      }
  '
done
```

Pass: `mail-push` names three identities (the `identities` list), each
`mail_register` call is `completed`, and each session reports `notices: 1`
and `woken: true`. Counting synthetic notices only avoids assistant replies
that quote the subject. `woken: true` requires an assistant message newer than
the synthetic notice; a failed wake still records the notice but has no newer
assistant message. Push again and check the new subject the same way.

### Cap

Source-verified (`MAX_WAKES = 3`; a successful execution or plugin reload
resets the budget; failed and interrupted runs do not), and covered by
`plugins/opencode-agent-mail/test/watcher.tear.ts`.
Live driving needs a registered session whose wakes fail; `--no-model`
cannot register and `control-agent` has no command to set a registered session
to `none/none`, so that is a harness gap.

### Reset and busy

Both need a real model. Five pushes to an idle session, each followed by
`$C wait $S`, must give five turns: the jq check above gives `woken: true`
for each new subject. A push during a long tool step (prompt it to run
`sleep 30`) must be read in the same turn: the notice appears, and
`$C messages $S | jq -s '[.[] | select(.type=="idle")] | length'` rises by one.

### Reload

Use the `D1`/`D2`/`D3` sessions above. After the prompts and first push:
`$C reload; $C get /api/plugin --dir $D1; sleep 8`, then push. Pass: each
session still gets exactly one synthetic notice. Verified live across pushes
101, 102, and 103 after reload. Then `$C stop`.

## Gotchas

- One session is not enough: duplicates need several locations.
- A count of 0 usually means the session never registered or the push came
  before its identity: check the `identities` list `mail-push` printed.
- A notice sent without a wake to an idle session is queued, not in `messages`.
  `$C get /api/session/$S/inbox` shows it.
- A wake that fails does not re-arm the budget; only a successful turn (or a
  reload) does.
