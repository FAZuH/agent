## [0.16.25](https://github.com/FAZuH/agent/compare/v0.16.24...v0.16.25) (2026-12-19)


### Features

* **plugin:** add idle auto-compaction master switch ([f3eae4d](https://github.com/FAZuH/agent/commit/f3eae4d913ed5d4198738ef7a92d250652663038))
* **plugin:** add idle compaction settings to context-watch page ([7fcf1e3](https://github.com/FAZuH/agent/commit/7fcf1e3813784c70fc8cfa7d74c29f2f77ecbd67)), closes [#122](https://github.com/FAZuH/agent/issues/122)
* **plugin:** add subagent compaction toggles to context-watch settings ([63e0d32](https://github.com/FAZuH/agent/commit/63e0d3270f42995153b0f5dd7197b33be99c0b30))
* **plugin:** use window-analytics icon for context-watch settings ([ce51314](https://github.com/FAZuH/agent/commit/ce51314a39ffe93d1851929248c4b9e6f9008e8d)), closes [#123](https://github.com/FAZuH/agent/issues/123)
* **skill:** vendor show-me external skill ([1142869](https://github.com/FAZuH/agent/commit/1142869ce2c5bec8db88958538eed4605f1b8675))


### Bug Fixes

* **plugin:** align context-watch settings with built-in fields and pickers ([613ba43](https://github.com/FAZuH/agent/commit/613ba4390dd926d1d18020f7591fcdc3bd6fee86))
* **plugin:** give idle compact by model a full-width settings block ([f4c0d27](https://github.com/FAZuH/agent/commit/f4c0d2784213792ba5ae1ba00bf54b20af145545))
* **script:** source Rune plugin links from the deployed clone ([510514a](https://github.com/FAZuH/agent/commit/510514a5c2363d20eae6005e8af67e09b93cf999))

## [0.16.24](https://github.com/FAZuH/agent/compare/v0.16.23...v0.16.24) (2026-12-18)


### Features

* **agent:** align orchestrator prompt with delegation and parallel work ([2317547](https://github.com/FAZuH/agent/commit/23175470927e3058ba970031259001dea2853a43))
* **command:** add orchestrate reminder command ([8033b7c](https://github.com/FAZuH/agent/commit/8033b7caecfc5fa52283de880cc9ffc0f364cdc1))
* **ocv2:** add isolated Rune settings screenshot tool ([602895b](https://github.com/FAZuH/agent/commit/602895b373c08c306e98c2c8cd7d437dcde5a2be))
* **plugin:** add Announce settings page ([8790378](https://github.com/FAZuH/agent/commit/8790378880c68b8239de06ffb90d2246a72f6bfc))
* **plugin:** add compact model selector to context-watch settings ([e91fb0d](https://github.com/FAZuH/agent/commit/e91fb0dbb57096223edff6b7dbabdc38d4bf2ba5))
* **plugin:** add Context Watch settings page ([37dff3d](https://github.com/FAZuH/agent/commit/37dff3d8f952a51e5bea6b5f941d6882b56d096c))
* **plugin:** add mail-watches command to agent-mail ([2aac542](https://github.com/FAZuH/agent/commit/2aac5421d9c2fec30f5d4413320fb2dd477ac12c))
* **plugin:** add opencode-context-watch submodule ([d561f52](https://github.com/FAZuH/agent/commit/d561f527b25f80928db2d5dc5dde25d7bd2688c2))
* **plugin:** allow pausing Prompts Discord notifications ([4c5d084](https://github.com/FAZuH/agent/commit/4c5d084d90aaaf9805bfb1b154d9cd9df81265f4))
* **plugin:** block zubot-jr issue and PR creation in github-bot MCP bridge ([11c39a5](https://github.com/FAZuH/agent/commit/11c39a5127a20c46489c3b13150ebfcff2b98bf4))
* **plugin:** target recently active and working sessions in global announcements ([acf373c](https://github.com/FAZuH/agent/commit/acf373c84ae64a24dcdcde614f4c0ddc50afa65e))
* **script:** add agents tag to sync tags.conf ([ac4f50a](https://github.com/FAZuH/agent/commit/ac4f50a0a4f1e51564bd2a3523425f329824681d))


### Bug Fixes

* **agent:** allow compact_context in every agent definition ([691cac6](https://github.com/FAZuH/agent/commit/691cac6a2c6f52e26134821eb22a02ce89d1fcbe))
* **plugin:** keep context-watch Message editor inside its settings card ([e6b49ed](https://github.com/FAZuH/agent/commit/e6b49ed76b1efd35d5d9ee70e1de17fc0ccad54e))
* **plugin:** remove name parameter from mail_register ([579d946](https://github.com/FAZuH/agent/commit/579d946d4b0aca12dccb2f60dce4865c47a68784))
* **plugin:** render context-watch Message editor as full-width block ([a11243a](https://github.com/FAZuH/agent/commit/a11243a9d854eedd1940e8a363018c7e6c162a3c)), closes [#116](https://github.com/FAZuH/agent/issues/116) [#116](https://github.com/FAZuH/agent/issues/116)
* **script:** bridge github-bot MCP over shared streamable HTTP container ([a67e92a](https://github.com/FAZuH/agent/commit/a67e92a61b35ff28441e778d53820c6ccfe36040))
* **script:** initialize submodules in the deploy clone ([851c343](https://github.com/FAZuH/agent/commit/851c343c911cc9832e16d0bdc857863e449f0910))
* **script:** refresh changed executables on sync deploy ([389f719](https://github.com/FAZuH/agent/commit/389f7195b3e71665f57b48f0659edd4717ed69f2))
* **scripts:** disable MCP Apps form deferral in github-bot-mcp ([a37ded1](https://github.com/FAZuH/agent/commit/a37ded1177d876f4a1280c5591c5b16b141a2ad5))

## [0.16.23](https://github.com/FAZuH/agent/compare/v0.16.22...v0.16.23) (2026-12-17)


### Features

* **plugin:** register and watch mail identities explicitly ([5bf5fd6](https://github.com/FAZuH/agent/commit/5bf5fd68bb9c419acc98a51dc40655e7e9a21671))
* **scripts:** ship opencode-diagram from the repo ([7b28af8](https://github.com/FAZuH/agent/commit/7b28af82095a490eedc855bf9300ea53840f7406))
* **scripts:** start a bot-authenticated GitHub MCP server ([5e4f20a](https://github.com/FAZuH/agent/commit/5e4f20a75905e5043047cd547e46dab519557502))
* **skill:** add issue-create ([759c414](https://github.com/FAZuH/agent/commit/759c414b408f6c6d55c438ecfa4151bb3d3a3e94))
* **skill:** add nonblocking-task and unattended skills ([5a91440](https://github.com/FAZuH/agent/commit/5a914401156fc0b4115c1e333f48944d4c1ef237))


### Bug Fixes

* **agent:** hand off verify-change from review ([fedafd8](https://github.com/FAZuH/agent/commit/fedafd80959a315a4dc0215989345b806f01cab1))
* **plugin:** address /announce-global to the user and include the invoking session ([30cdc3e](https://github.com/FAZuH/agent/commit/30cdc3ed74290e1551255a783bf5d551655b98c7))
* **plugin:** dedupe id-less mail events by mailbox cursor ([147cef8](https://github.com/FAZuH/agent/commit/147cef84763244880865c81d9630a32bb5915454))
* **plugin:** deliver each mail notice once and keep sessions watched ([07f8a16](https://github.com/FAZuH/agent/commit/07f8a161b6ff8fb9752489bc91eab7199695e894))
* **plugin:** free a pruned session's name and drop watches that keep failing ([d2eeddd](https://github.com/FAZuH/agent/commit/d2eeddd7f847ea31ef6eac3e867f33a75339ca84))
* **plugin:** record a mail injection attempt even when the session rejects it ([c1985ed](https://github.com/FAZuH/agent/commit/c1985ed371650c8c46ba15591bcb69468dcfc78c))
* **plugin:** remove role-name rebinding of agent-mail identities ([e258a17](https://github.com/FAZuH/agent/commit/e258a17ce0828137451c3fa5dc8fd93c1319f214))
* require review before every PR ([351af66](https://github.com/FAZuH/agent/commit/351af668978db1ff148b08928681cf9f1ef682c4))
* **scripts:** keep the bot MCP public and mint review tokens per call ([6151c10](https://github.com/FAZuH/agent/commit/6151c10ce90296eed41c6a04ae5cf87db348a520))
* **script:** stop sync.sh pruning skills and agents on redeploy ([46b5035](https://github.com/FAZuH/agent/commit/46b50353331247d125bc7e83d1f4c31edde2ed38))
* **skill:** say how to address mail across projects ([f75a3bc](https://github.com/FAZuH/agent/commit/f75a3bc5905ca5515adac8bdc1e3623937a4a557))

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

