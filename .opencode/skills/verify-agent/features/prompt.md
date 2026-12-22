# Prompts

The `prompt_user` tool stores a question or procedure for the user.

## Sub-features

- `prompt-ask`: the model records a prompt and carries on.
- `prompt-store`: the record persists per session.

## How to get to it (user POV)

- An agent calls `prompt_user`; the user answers it in the panel.

## Driving it with control-agent

Needs a real model.

```sh
$C launch && $C doctor
S=$($C new)
$C prompt $S 'Call the prompt_user tool once: description "verify run", one question titled "Pick A or B". Do not block. Then reply with exactly: done.'
$C wait $S
$C messages $S
RUN=${VERIFY_AGENT_RUN:-${XDG_RUNTIME_DIR:-/tmp}/verify-agent}
cat "$RUN"/server/state/opencode/prompt/prompts/$S.json   # copy to launch's evidence dir
$C stop
```

Pass: the tool call is `completed` and the JSON file holds "Pick A or B". Copy
the file into the evidence directory printed by `$C launch` before `$C stop`.

## Gotchas

- The model reaches the tool through `execute`, so the message shows `execute`.
- The panel itself cannot be driven; POST its RPC instead
  (`/api/rpc/prompt/answer` with the run's `server/service.json` password).
- Native question cards only open when the plugin can find the host: write
  `{url, password}` to `$RUN/server/state/opencode/service.json` before the
  prompt, then `get /api/session/$S/form --dir <location>`.
- The sandbox has its own state home, so no Discord webhook is configured. Never
  add one.
