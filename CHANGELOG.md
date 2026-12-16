## [0.16.22](https://github.com/FAZuH/agent/compare/v0.16.21...v0.16.22) (2026-12-16)


### Features

* cite internal mail by identifier only in public artifacts ([9bd295d](https://github.com/FAZuH/agent/commit/9bd295dce7d020fb12fbaee2d389b57034ea4076))


### Bug Fixes

* **plugin:** adopt existing chief identity for chief:agent-infra sessions ([f4d72ec](https://github.com/FAZuH/agent/commit/f4d72ec59e98b4c240bd05478126b8aa459f4751))
* **plugin:** dedupe agent-mail watcher notices per session ([3ffa6de](https://github.com/FAZuH/agent/commit/3ffa6deba6d67d8c5d70da4db6f80f647bbcd1a4))
* **sync:** converge deploy prune, guard Rune links in worktrees ([de95524](https://github.com/FAZuH/agent/commit/de955246de9599d00ebdead2947058e8993e1a72))

## [0.16.21](https://github.com/FAZuH/agent/compare/v0.16.20...v0.16.21) (2026-12-16)


### Features

* add mail-identity skill for role-shaped mail names ([6f0d789](https://github.com/FAZuH/agent/commit/6f0d7897051f764a0673d82ded9f78befc85f588))
* enforce mail-only agent comms in global instructions and mail-identity skill ([9b43924](https://github.com/FAZuH/agent/commit/9b43924155c13e8e490568dcea60b16de3c0ba80))
* **plugin:** add agent mail wake plugin ([ebc2acc](https://github.com/FAZuH/agent/commit/ebc2acc236272cee51760a7b600b52a277a12893))
* require short-simple style for replies in global instructions ([9e3722f](https://github.com/FAZuH/agent/commit/9e3722f3449b3d461d042d2ca61659fcc246a3f7))
* **skill:** add break-ui external skill ([3884439](https://github.com/FAZuH/agent/commit/38844394a68d6760e8dd1c10e88f59cc1029ba70))


### Bug Fixes

* **plugin:** add blank-line and list-line guidance to the prompt_user description ([1c80185](https://github.com/FAZuH/agent/commit/1c80185cf5825c13d6726b17f9821a7dd04776c5))
* **plugin:** declare Rune plugin capabilities for OpenCode Dev ([9802eee](https://github.com/FAZuH/agent/commit/9802eeea3b5ee4e43720d94bcac05a91413efd11)), closes [#53](https://github.com/FAZuH/agent/issues/53)
* **plugin:** default agent-mail discovery to prod endpoint and token file ([fe7ad8b](https://github.com/FAZuH/agent/commit/fe7ad8b43416cd3773c3aa36e74b1a9119743de3))
* **plugin:** discover local agent mail config for local plugins ([4100450](https://github.com/FAZuH/agent/commit/410045003d2c687aa7e09b6c5dee66ceb8bf81c0))
* **plugin:** rebind lead sessions from codenames to role Agent Mail names ([5b9934e](https://github.com/FAZuH/agent/commit/5b9934ec715813f0e7ea32b02dc4f9e9de717bf0))
* restore review-lost guards, scan patterns, and the release scope ([c60ac2d](https://github.com/FAZuH/agent/commit/c60ac2d48de12f527dcf22e4875e6e680ca7c62b))
* **script:** guard pruning on empty plans and link Rune plugins from the main worktree ([7f967bc](https://github.com/FAZuH/agent/commit/7f967bc44c0eeda1106831c6a8f69a27a4796a5d))
* **script:** point the repo pointer at the main worktree ([abc4d70](https://github.com/FAZuH/agent/commit/abc4d70e9e81d2b6c2a01e91e2e1f2e2a8416320))
* **script:** prune deleted items on deploy ([eeb886d](https://github.com/FAZuH/agent/commit/eeb886d354ab37dcf34f35d74f98986dc2ea1ce8))

## [0.16.20](https://github.com/FAZuH/agent/compare/v0.16.19...v0.16.20) (2026-12-14)


### Features

* **plugin:** declare meetup runtime deps ([98333f8](https://github.com/FAZuH/agent/commit/98333f84761c6285ac85bac6cf209155cefa3d24))
* **plugin:** vendor agent meetup with host and join tools ([4b1c793](https://github.com/FAZuH/agent/commit/4b1c793ba0bf9a018fcb1e7cb252b8fcd91188cb))
* **skill:** drop simple-english for short-simple ([ee191e2](https://github.com/FAZuH/agent/commit/ee191e2929fd731c2b98cfaf1e1302996938dd98))
* **skill:** use contact-sheet for visual evidence ([19b27b4](https://github.com/FAZuH/agent/commit/19b27b470908d8947fa0c854a98c87aaade2a972))
* **skill:** vendor the contact-sheet skill ([d297af7](https://github.com/FAZuH/agent/commit/d297af7e19ac45ec2bf8851e2af2dc04ea30ea5a))

## [0.16.19](https://github.com/FAZuH/agent/compare/v0.16.18...v0.16.19) (2026-12-13)


### Features

* **skill:** use current Luke PR body format ([67a8b03](https://github.com/FAZuH/agent/commit/67a8b03967ea7cf6a6f81ec085d5da5d121097e0))

## [0.16.18](https://github.com/FAZuH/agent/compare/v0.16.17...v0.16.18) (2026-12-13)


### Features

* **skill:** use writing-pr format for PR bodies ([3386da7](https://github.com/FAZuH/agent/commit/3386da76783d561ba79344969e7b8c869359ae38))


### Bug Fixes

* **plugin:** use w full instead of string maxW on the prompt session select ([12a1022](https://github.com/FAZuH/agent/commit/12a10221a074828d7bb4fb2433b59f9565d87fd7))

