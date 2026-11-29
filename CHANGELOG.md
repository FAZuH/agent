## [0.16.5](https://github.com/FAZuH/agent/compare/v0.16.4...v0.16.5) (2026-11-29)


### Bug Fixes

* retarget stale agent-board references to board ([4c6d1eb](https://github.com/FAZuH/agent/commit/4c6d1eb7928b996cd278c64e1f1c558bf58c5644))

## [0.16.4](https://github.com/FAZuH/agent/compare/v0.16.3...v0.16.4) (2026-11-29)

## [0.16.3](https://github.com/FAZuH/agent/compare/v0.16.2...v0.16.3) (2026-11-28)


### Features

* give the review chain an operator surface and its own log family ([dbe4c60](https://github.com/FAZuH/agent/commit/dbe4c60a715d48818b974fba75e761477ca0f33c)), closes [#21](https://github.com/FAZuH/agent/issues/21) [#22](https://github.com/FAZuH/agent/issues/22) [#23](https://github.com/FAZuH/agent/issues/23)
* implement nonblocking watchdog verdicts and host-ask routing ([a7df522](https://github.com/FAZuH/agent/commit/a7df52237bbcf2b338f19f279472a190cd6e3df6))
* make config ownership visible with symlink deploy ([4c8ad14](https://github.com/FAZuH/agent/commit/4c8ad1418272eaec4b6ac0f5f36088453524d347))
* **plugin:** show supervisor config on the Watchdog page ([1afbe58](https://github.com/FAZuH/agent/commit/1afbe58ffde4baf9de10b62301d4a5a11a677a3a))
* **script:** add isolated-service for verification servers ([bca7b03](https://github.com/FAZuH/agent/commit/bca7b036220afdf90d701970bf81ce5a51644c02))
* **script:** deploy vendored skills and gate bonus with -x ([642a0dc](https://github.com/FAZuH/agent/commit/642a0dc980dc3b9269d11431859cd0c98173d558))
* **skill:** vendor upstream skills with npx-generated locks ([e8f467d](https://github.com/FAZuH/agent/commit/e8f467dca4e312a9dc282297a2dd316cff01b75c))
* unify watchdog judge mode and independent judge flags ([5ee2c65](https://github.com/FAZuH/agent/commit/5ee2c650e43ea13c29f10dc179fb1b3cdac64a8d))


### Bug Fixes

* judge calls on 2.4.0 and route the host's ask to the human card ([5990de6](https://github.com/FAZuH/agent/commit/5990de647512facc37665045240f577b17fff613))
* **plugin:** keep Save inside the Watchdog settings rows ([d43ac3b](https://github.com/FAZuH/agent/commit/d43ac3b23491f139edfbf48838d438dad45a4a0c))

## [0.16.2](https://github.com/FAZuH/agent/compare/v0.16.1...v0.16.2) (2026-11-22)


### Features

* **plugin:** abort receipts and parent notices ([a805d41](https://github.com/FAZuH/agent/commit/a805d417a33d43fdfd103310d82b37a65975e4b6)), closes [#17](https://github.com/FAZuH/agent/issues/17)
* **plugin:** capability gate, composed race evidence, delivery panel state ([4c2a441](https://github.com/FAZuH/agent/commit/4c2a4412fbd60a81541555f8b7309745b5c67eee)), closes [#19](https://github.com/FAZuH/agent/issues/19)
* **plugin:** dedicated watchdog page and migration ([579df92](https://github.com/FAZuH/agent/commit/579df92c027f7643a5ba72d54e99971c2b68c064)), closes [#18](https://github.com/FAZuH/agent/issues/18)
* **plugin:** expose durable prompt history lookup ([517bff6](https://github.com/FAZuH/agent/commit/517bff61a39b591c4e4f708939812284f1ab73a9))
* **plugin:** harden judge result protocol ([a00588d](https://github.com/FAZuH/agent/commit/a00588d6a63f9359e5d3aaea21c37ac2d6577cee)), closes [#14](https://github.com/FAZuH/agent/issues/14)
* **plugin:** operation-scoped release and overlapping recovery ([3025b02](https://github.com/FAZuH/agent/commit/3025b02e7b7877639e91c0071a33871e2e592ed0)), closes [#16](https://github.com/FAZuH/agent/issues/16)
* **plugin:** parent stage reviews subagent calls with inherited context ([0d752a5](https://github.com/FAZuH/agent/commit/0d752a5f00d9175b5ff8ec5c660ae05072b9ab9d))
* **plugin:** per-session review budget, batching, and admission backpressure ([143b95c](https://github.com/FAZuH/agent/commit/143b95cb386c36f39bc38ed412657634476918c7))
* **plugin:** root-session review chain with capability-gated activation ([aed2412](https://github.com/FAZuH/agent/commit/aed2412baf5fbc11e73fb04e058a2194b89ae4db))
* **plugin:** unified abort operations with honest receipts ([0996bc6](https://github.com/FAZuH/agent/commit/0996bc69ff8edcfa6a900e545b383603732e1901)), closes [#15](https://github.com/FAZuH/agent/issues/15)


### Bug Fixes

* Jev rejection logs carry ids and reason codes only ([483949c](https://github.com/FAZuH/agent/commit/483949c009289ea62657f94eab2b65f31655715f))
* **skill:** heartbeat watches revived children instead of re-firing settled reports ([843bc39](https://github.com/FAZuH/agent/commit/843bc39b9dac5b3a1f01b98b38a681f55a159ac7))
* **skill:** review handoff names the branch_report misdelivery fallback ([067e1bf](https://github.com/FAZuH/agent/commit/067e1bf9410648df6cf675f6dd76b4198c08b3de))

## [0.16.1](https://github.com/FAZuH/agent/compare/v0.16.0...v0.16.1) (2026-11-20)


### Features

* **agent:** add advisor and critique review agents ([d773786](https://github.com/FAZuH/agent/commit/d773786b133cffe31793867cf54f0423bda58bc8))
* **ocv2:** add opencode-plugin-gui skill ([1cc26f1](https://github.com/FAZuH/agent/commit/1cc26f17adfd87694f2c162d5d4f1c3dfa637306))
* **ocv2:** add plugin GUI verification skill ([de882fb](https://github.com/FAZuH/agent/commit/de882fb73144b1a66939436b2149599202ad793d))
* **plugin:** add announce plugin for session broadcasts ([6ec0c01](https://github.com/FAZuH/agent/commit/6ec0c01584d45b18224e3ef666fef686bda05a2a))
* **plugin:** add board bridge for session wakes ([f8081c8](https://github.com/FAZuH/agent/commit/f8081c8ca37028c7d135839ba4acc67fd915061c))
* **plugin:** add OpenCode-style Settings tab to Prompt panel ([dd03533](https://github.com/FAZuH/agent/commit/dd03533b9f8622da352778892b2dec19773e93de))
* **plugin:** add session bans, tool bans, and batch supervisor ([f3156cf](https://github.com/FAZuH/agent/commit/f3156cf6ee28f428720b098a252e53d0769b76c2))
* **plugin:** dismiss prompts from cards and default calls to non-blocking ([88101bb](https://github.com/FAZuH/agent/commit/88101bbd0c8ff89bf704bed4d2f82b630675bc0c))
* **plugin:** expose octask scheduling as agent tools ([928a707](https://github.com/FAZuH/agent/commit/928a707fbdbfc0943b37c27ae069c354d0b355d9))
* **plugin:** persist board cursor across restarts ([972ee03](https://github.com/FAZuH/agent/commit/972ee031700fd7dd1d43a9d8f62942b7c800e84e))
* **plugin:** revamp Jev Desktop panel with tabs and bulk actions ([e553eae](https://github.com/FAZuH/agent/commit/e553eae192f6af2d98a9a81198285f9d58b14815))
* **plugin:** revamp Prompts panel with tabs and full-prompt view ([99d7018](https://github.com/FAZuH/agent/commit/99d7018d3fea69e98e4f06fdf87d2bdf0ea46983))
* **script:** add octask TUI, bulk toggles and JSON output ([3d28513](https://github.com/FAZuH/agent/commit/3d28513bd037837d7f603ee295108b5f792c9275))
* **script:** install board skill with external skills ([4a68405](https://github.com/FAZuH/agent/commit/4a684051bce26961c8a93ad6ebce1ea387a98dd6))
* **skill:** publish plan and progress as a state diagram ([1f5f7b9](https://github.com/FAZuH/agent/commit/1f5f7b9b69f97a72318a5b9af1baddfaeea5c2f0))
* **skill:** render plan diagrams top down ([270e03a](https://github.com/FAZuH/agent/commit/270e03a00ab930592d16551bc7d5d030c09b735f))
* **skill:** wire issue closeout into the merge flow ([cd53ac5](https://github.com/FAZuH/agent/commit/cd53ac58fdf1d27f0fa6426e9660af24de99c945))
* stage new mail for the digest gate and post idempotently ([614184c](https://github.com/FAZuH/agent/commit/614184c4fe40e28c886c17075e94ab0fd544f070))


### Bug Fixes

* **plugin:** show "Not answered" instead of taking the recommendation ([2f620cb](https://github.com/FAZuH/agent/commit/2f620cb024014b5fb7847817eb508ad6c8384fba))
* **plugin:** show the question title on the native question card ([5776133](https://github.com/FAZuH/agent/commit/577613349407bd3210ecfde424145ca5289485c4))

