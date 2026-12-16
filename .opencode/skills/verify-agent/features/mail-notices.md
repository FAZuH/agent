# Mail notices

A session gets an Agent Mail identity, and new mail appears in it as a notice.

## Sub-features

- `mail-bind`: a prompted session gets one identity.
- `mail-notice`: each new mail appears once in each session, fenced in `<agent-mail>`.
- `mail-wake`: the notice starts a model turn in an idle session.
- `mail-busy`: a running session reads the notice without being interrupted.
- `mail-cap`: at most 3 wakes until the session next reaches idle.
- `mail-reload`: every session still gets mail after plugins reload.

## How to get to it (user POV)

- Open sessions in one or more directories and send each a message.
- Another agent sends mail; the notice appears without any user action.

## Driving it with control-agent

Three directories give three plugin instances, the case where duplicates show.

```sh
S1=$($C new --no-model); S2=$($C new --no-model); S3=$($C new --no-model)
for S in $S1 $S2 $S3; do $C prompt $S 'mail drive' --no-resume; done
sleep 12            # two polls: identities exist before the mail does
$C mail-push        # prints the subject, e.g. "verify 101", and 3 identities
sleep 20            # several polls, so a late duplicate has time to land
for S in $S1 $S2 $S3; do $C messages $S | grep -c 'Subject: verify 101'; done
```

Pass: `mail-push` names three identities and each count is exactly `1`. Push
again and check the new subject the same way.

The `synthetic` message is the notice. The `idle` message with
`Model unavailable: none/none` is the wake, which proves `mail-wake`.

### Cap

On one `--no-model` session, run `$C mail-push; sleep 11` five times. Pass:
`messages` holds 3 notices and 3 failed `idle` messages, and the inbox holds 2.

### Reset and busy

Both need a real model. Five pushes to an idle session, each followed by
`$C wait $S`, must give five turns. A push during a long tool step (prompt it
to run `sleep 30`) must be read in the same turn: one `idle` message.

### Reload

Create each session with `new --dir` so one directory is known. After the
prompts above: `$C reload; $C get /api/plugin --dir $D1; sleep 8`, then push.
Pass: each session still gets exactly one notice.

## Gotchas

- `doctor` shows `Failed to drain Session` errors after a push: the expected
  `none/none` wake.
- One session is not enough: duplicates need several locations.
- A count of 0 usually means the push came before the identity: check the
  `identities` list `mail-push` printed.
- A notice sent without a wake to an idle session is queued, not in `messages`.
  `$C get /api/session/$S/inbox` shows it.
- A wake that fails does not re-arm the budget, so with `--no-model` mails 4
  and 5 stay queued.
