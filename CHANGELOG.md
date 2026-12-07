## [0.16.7](https://github.com/FAZuH/agent/compare/v0.16.6...v0.16.7) (2026-12-07)


### Features

* **command:** add compact-n-go ([9547916](https://github.com/FAZuH/agent/commit/954791626e342bb6b6634cff565cd10e3de7199e))
* **command:** rename compact-n-go to before-execution ([1885af5](https://github.com/FAZuH/agent/commit/1885af590906dbe5fec3f5d049d0c6e4dab3ab64))
* **plugin:** add settle deck panel for Rune ([a99a7d4](https://github.com/FAZuH/agent/commit/a99a7d403e81ab65b8228746b9ef1437217cc1ec))
* **plugin:** fade prompt previews and label kinds with icons ([80e9964](https://github.com/FAZuH/agent/commit/80e996440e6c8921240eb8260a43c25735d552ea))
* **plugin:** fold the settle deck into the Rune prompt panel ([7e1b6d9](https://github.com/FAZuH/agent/commit/7e1b6d92208414b1b5d4ad3c4f295d099120d8a6))
* **plugin:** merge the settle deck into the prompt plugin ([c1cefe0](https://github.com/FAZuH/agent/commit/c1cefe01b9e538e043d67335ea5a9141ca4e1894))
* **plugin:** port prompt kinds, filters and outcomes to the Rune panel ([e0eebe8](https://github.com/FAZuH/agent/commit/e0eebe8d0dfe5e6d3d11d88d12a7fe2d118f3b51))
* **plugin:** run JS plugins and manage the inbox as a submodule ([54e9d85](https://github.com/FAZuH/agent/commit/54e9d85bdf387d33069393bcd72eb16b5691ea69))
* **plugin:** separate question and procedure prompts ([dcaa572](https://github.com/FAZuH/agent/commit/dcaa57239a5d09aa5689ac504882a15b7bf00f55))
* **plugin:** simplify prompt tabs and rename awaiting to pending ([0ee86bf](https://github.com/FAZuH/agent/commit/0ee86bf92f6ca993d6f6449bb4df3d2763e7e24f))
* **skill:** add gh-fork-setup ([8bf9f1d](https://github.com/FAZuH/agent/commit/8bf9f1dca3608cbb41528edcd88d036a2c9c7ff8))
* **skill:** reduce orchestrate size ([db87b52](https://github.com/FAZuH/agent/commit/db87b529bf437465787a3999dcff475bd1734c1d))


### Bug Fixes

* **plugin:** capture settle previews instead of drawing live embeds ([570d847](https://github.com/FAZuH/agent/commit/570d847c2ac304e9882fe10c86e297623e9fa34d))
* **plugin:** constrain the prompt detail back button to its label ([a69951d](https://github.com/FAZuH/agent/commit/a69951da3e95066871f91dd2e76acec9c2f2dd01))
* **plugin:** restyle the Rune prompts panel to match OpenCode's UI ([a226aa5](https://github.com/FAZuH/agent/commit/a226aa553d2fa0c316242bf60c3f85bc83d4c64f))
* **script:** prune stale Rune links before planning new ones ([05bc9a1](https://github.com/FAZuH/agent/commit/05bc9a1bfef61ef30fe4aff73adb7ae3f2245178))

## [0.16.6](https://github.com/FAZuH/agent/compare/v0.16.5...v0.16.6) (2026-12-03)


### Features

* add Rune Luau panels for Prompts, Jev, and Watchdog ([ea7fcb8](https://github.com/FAZuH/agent/commit/ea7fcb8b466fe156881cda8342f586ca6837d813))
* group configs and make extra instructions opt-in ([7fbb64e](https://github.com/FAZuH/agent/commit/7fbb64e5933b33ff66d792a14a1a50810fb0a1c3))
* **script:** deploy Rune plugins with the normal sync.sh flow ([835011f](https://github.com/FAZuH/agent/commit/835011f6b95948c52ce706ffa89223ee7e9fda7d))


### Bug Fixes

* **plugin:** arm from bare /desktop-ask and show confirmation ([8e479cf](https://github.com/FAZuH/agent/commit/8e479cf2fec6af0b509abc5a6cde4dd613ae16a1))
* **plugin:** keep a late trigger from restoring an old desktop-ask target ([042aa4c](https://github.com/FAZuH/agent/commit/042aa4cc2db2a472ef7ce723d417c08e09918027))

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

