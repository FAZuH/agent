# Prompts

The `prompt_user` tool stores a question or procedure for the user.

## Sub-features

- `prompt-ask`: the model records a prompt and carries on.
- `prompt-store`: the record persists per session.

## How to get to it (user POV)

- An agent calls `prompt_user`; the user answers it in the Prompts panel
  (`plugins-rune/prompt/`).

## Driving it with control-agent

The `prompt_user` tool call needs a real model. For the offline plumbing check
(provider map, auth path, prompt flow), use
[Offline provider](offline-provider.md) and its canned fixture reply.

```sh
$C launch && $C doctor
RUN=${VERIFY_AGENT_RUN:-${XDG_RUNTIME_DIR:-/tmp}/verify-agent}
EVID=$(jq -r .evidence "$RUN/run.json")
LOC=$(mktemp -d)
S=$($C new --dir "$LOC")
$C prompt $S 'Call the prompt_user tool once: description "verify run", one question titled "Pick A or B". Do not block. Then reply with exactly: done.'
$C wait $S
$C messages $S
cat "$RUN/server/state/opencode/prompt/prompts/$S.json"   # copy to launch's evidence dir
cp "$RUN/server/state/opencode/prompt/prompts/$S.json" "$EVID/"
$C stop
```

Pass: the tool call is `completed` and the JSON file holds "Pick A or B".
Copy the file into the evidence directory printed by `$C launch` before `$C stop`.

## Gotchas

- The model reaches the tool through `execute`, so the message shows `execute`.
- The panel itself cannot be driven; POST its RPC instead. The route needs the
  location query and Basic auth:
  `POST /api/rpc/prompt/answer?location[directory]=$LOC`, body
  `{"input":{"sessionID":"$S","promptID":"<id>","answers":{"0":"A"}}}`,
  with `-u "opencode:$(jq -r .password "$RUN/server/service.json")"` and port
  from the same file.
- Native question cards only open when the plugin can find the host: write
  `{url, password}` (url `http://127.0.0.1:<port>`, password from
  `$RUN/server/service.json`) to `$RUN/server/state/opencode/service.json`
  before the prompt, then `get /api/session/$S/form --dir "$LOC"`.
- The sandbox has its own state home, so no Discord webhook is configured. Never
  add one.
- Read-modify-write on shared prompt state needs the lock and a fresh re-read;
  snapshot-then-write loses concurrent updates.
- The settle deck tool (`plugins/prompt/settle/`) has no recipe yet; prompt the
  model to call `settle` once, then read the tool message and the stored deck.
  A rejected deck returns the `DeckError` text and stores nothing. Image `src`
  must be `https://` or `data:image/`.
