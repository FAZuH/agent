---
name: sync-deploy
description: Deploy this repo with `sync.sh` without breaking the live OpenCode config. Use before any `sync.sh deploy` or `remove`, when promoting `main` into `deploy`, or when skills, agents, or plugins go missing after a deploy.
---

# Sync deploy

A real `deploy` changes the config that every running agent reads, at once.

It has two inputs from two places:

- **Script**: the `sync.sh` in the checkout you run it from, whatever branch that is.
- **Content**: the `ref` argument, local `deploy` by default.

A checkout behind `deploy` runs old logic against new content, so deploy with
`deploy` checked out and `git status` clean. `sync.sh` warns when its own text
differs from the ref's: treat that as **stop** unless you are testing a change.

## Deploy

1. Plan. This writes nothing:

   ```sh
   ./sync.sh deploy -n > /tmp/sync-plan.txt
   grep -vE '^  keep ' /tmp/sync-plan.txt   # includes the "plan:" totals
   ```

   Done when every row that is not `keep` is explained by the commits being
   deployed. Read all of them: a count alone hides which links go.

   - `create`: the ref added the item.
   - `prune`: the ref deleted or renamed the item. Confirm it is gone:
     `git ls-tree -r --name-only deploy | grep '/<name>'` prints nothing.
   - `replace`, `collision`: read the detail column.
   - `mcp/papercuts`, `board/plugin.json`: a row other than `keep` or `skip`
     edits the machine's service config, not a link. `-f` replaces the whole
     MCP entry, so never add it to get past one of these without the user.

   An unexplained row means **stop**, report the plan to the user, and deploy
   nothing. A `prune` of an item that still exists in the ref is a bug in
   `sync.sh`, however plausible a story about old layouts sounds. `sync.sh`
   aborts on one form of this (`refusing to prune`): report it, never work
   around it.

2. `./sync.sh deploy`

3. Verify. Plan again: done when it shows only `keep` (and `skip` under
   `-t`/`-x`/`--no-mcp`), and this prints nothing:

   ```sh
   find ~/.config/opencode/{skills,agents,plugins,commands} -maxdepth 1 -xtype l
   ```

   The second plan is the proof. Checking that a few links resolve misses the
   ones that are gone.

4. Reload updated plugins. When the deploy changed files under `plugins/<name>`
   and the link already existed, OpenCode keeps running the old code. Re-create
   the link:

   ```sh
   l=~/.config/opencode/plugins/<name>; t=$(readlink "$l"); rm "$l" && ln -s "$t" "$l"
   ```

   Done when the new behaviour shows in a tool result. A new link needs nothing.

Under `-t`, `prune` covers only items the tag still selects. An item dropped
from the tag and deleted from the repo in one change leaves a dangling link
that the plan never lists: the `find` above shows it, over ssh on tagged nodes.
`rm` that link.

## Recovery

Links went missing: plan first. A plan of `create` rows with no `prune` is safe
to apply. Any `prune` row goes back to step 1.

`backups/*.tar.gz` under `~/.local/share/fazuh-agent/` is written by the first
deploy only, so it is not a rollback point.

`remove` unlinks everything managed: ask the user first.

## Changing `sync.sh`

Run `bash tests/sync-smoke.sh`, which CI also runs. A new plan or prune path
needs a case there that deploys **twice**: most damage shows on the redeploy.
