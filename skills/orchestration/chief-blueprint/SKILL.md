---
name: chief-blueprint
description: >-
  Set up the workspace of a `chief` agent: a script creates the skeleton
  (backlog, roster, scratch, OptMem memory), then one round of questions fills
  it in. Triggers: a new chief, a chief session in an empty directory, `TBD:`
  left in its AGENTS.md, moving a hand-made workspace onto the `chief` agent.
---

# Chief blueprint

A workspace is a directory of its own. In the repo of a project, stop and ask the
user for another directory.

## 1. Skeleton

```sh
scripts/blueprint            # in the workspace, or pass its path
```

It creates what is missing and never changes a file that exists, so run it again
any time. In a Git repo it also keeps the files out of commits, through the
local `.git/info/exclude`.

Without `optmem-mcp` on `PATH` it leaves the memory out and says so. Go on
without it, and tell the user where to get it.

## 2. Questions

One `prompt_user` call with all of them. Look first, and offer what you find as
options (`opencode2 api get /api/session` lists the sessions):

- What does this chief look after? Its name is the directory's unless they want
  another.
- Which existing sessions does it manage, and what does each own?
- What may it do without asking, and what always needs the user?
- Facts or rules it must know from the first day.

## 3. Fill in

Replace every `TBD:` with the answers, and delete the ones that do not apply. Give
each managed session a row in the roster.

Done when this prints nothing:

```sh
grep -rn 'TBD:' AGENTS.md docs todo
```

## 4. Connect

1. Join Agent Board (@agent-board) and put your own row in the roster.
2. Tell the managed sessions, in one thread, who you are and what comes to you.
3. Write the first memory with `memory_note` on the `optmem` server: scope, name,
   date. Done when `memory_recall` finds it. Is the server missing?
   `opencode mcp list` in the workspace shows why.

## A workspace that already exists

Copy its `AGENTS.md` to `.scratch/`, then run step 1. Remove from `AGENTS.md`
what the `chief` agent already says, and keep every fact and every rule that is
stricter or only true here. Skip the questions its files answer.
