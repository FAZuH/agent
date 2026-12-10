## [0.16.10](https://github.com/FAZuH/agent/compare/v0.16.9...v0.16.10) (2026-12-10)


### Features

* **plugin:** dismiss settle decks with Dismiss all in Rune Pending ([5bdbbff](https://github.com/FAZuH/agent/commit/5bdbbffbc3695d583ac2d43ac250156256dbe93a))
* **plugin:** fold settle decks into the Rune Pending tab ([fc5f695](https://github.com/FAZuH/agent/commit/fc5f695e3f11ec319222d41cf16c692bb5fa76c5))


### Bug Fixes

* **plugin:** hide dismissed decks from the desktop settle panel ([41d3f98](https://github.com/FAZuH/agent/commit/41d3f98b3fc838c99d10dccf57f6a43a3136b241))
* **plugin:** keep own settle decks visible over sub-session groups ([04b2243](https://github.com/FAZuH/agent/commit/04b2243a58252a369d491fa68b4d4b2c3bb66f82))
* **plugin:** keep Rune settle deck footer above the panel bottom ([db3011b](https://github.com/FAZuH/agent/commit/db3011bb95266b689d555f3c6fdb41975b977ec6))
* **plugin:** normalize settle deck ids instead of rejecting them ([2f753e9](https://github.com/FAZuH/agent/commit/2f753e96bd92630c3af4fa59808376c5f5b3dbd8))
* **plugin:** restore settle deck panel width 624 ([b19cab5](https://github.com/FAZuH/agent/commit/b19cab57a419cc1014d83d06a7d56368c5e188ae))
* **plugin:** retry Rune settle deck loads on reopen ([584384c](https://github.com/FAZuH/agent/commit/584384cb23c79975704dd5f2076560328fe47518))
* **plugin:** route settle GUI through the session server ([facbfdc](https://github.com/FAZuH/agent/commit/facbfdc7d17aba89365d699e6c034829c10c5041))
* **plugin:** tighten Rune settle footer bottom gap ([c6d221f](https://github.com/FAZuH/agent/commit/c6d221f78976ce113c015fd41155c274ab0cb367))

## [0.16.9](https://github.com/FAZuH/agent/compare/v0.16.8...v0.16.9) (2026-12-10)


### Features

* **plugin:** add diagram-copy plugin rendering PNGs with mermaid-snap ([61c6e2b](https://github.com/FAZuH/agent/commit/61c6e2b38bb8e9468028110a79d8ce8a50930aae))


### Bug Fixes

* **skill:** verify session lane before resuming a subagent ([216f03b](https://github.com/FAZuH/agent/commit/216f03b7f9a961a18297c07082219731f90a2819))

## [0.16.8](https://github.com/FAZuH/agent/compare/v0.16.7...v0.16.8) (2026-12-09)


### Features

* **agent:** point implement and review at pstack skills ([7f503b5](https://github.com/FAZuH/agent/commit/7f503b591c67e5c03f6f0da533f6dcf595d01d1c))
* **skill:** add pstack-opencode wrapper skill ([ab1bf82](https://github.com/FAZuH/agent/commit/ab1bf82cef2c8b7c732d90a0f16f92d9da88c833))
* **skill:** route workflows through poteto-mode playbooks ([7066261](https://github.com/FAZuH/agent/commit/70662615a9ec1382cc6951e82aea97f4e0387bee))
* **skill:** vendor pstack and prune unused external skills ([7052052](https://github.com/FAZuH/agent/commit/70520528e907f0de2709e361010c970dbef09c72))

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

