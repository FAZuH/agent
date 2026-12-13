## [0.16.19](https://github.com/FAZuH/agent/compare/v0.16.18...v0.16.19) (2026-12-13)


### Features

* **skill:** use current Luke PR body format ([67a8b03](https://github.com/FAZuH/agent/commit/67a8b03967ea7cf6a6f81ec085d5da5d121097e0))

## [0.16.18](https://github.com/FAZuH/agent/compare/v0.16.17...v0.16.18) (2026-12-13)


### Features

* **skill:** use writing-pr format for PR bodies ([3386da7](https://github.com/FAZuH/agent/commit/3386da76783d561ba79344969e7b8c869359ae38))


### Bug Fixes

* **plugin:** use w full instead of string maxW on the prompt session select ([12a1022](https://github.com/FAZuH/agent/commit/12a10221a074828d7bb4fb2433b59f9565d87fd7))

## [0.16.17](https://github.com/FAZuH/agent/compare/v0.16.16...v0.16.17) (2026-12-12)


### ⚠ BREAKING CHANGES

* **plugin:** the TUI prompt sidebar and /tell picker, the Desktop
gui-experimental panels, and the TUI-only /prompts, /prompt-settings, and
/dismiss-prompts commands are removed. Rune panels under `plugins-rune/` are
the only plugin UI.

### Features

* **command:** add /rw [no ci] ([98c038c](https://github.com/FAZuH/agent/commit/98c038c59d7d464acdb4c30c8aaf9753c4a9e293))
* **plugin:** drop TUI and gui-experimental UIs, Rune-only ([4b703dd](https://github.com/FAZuH/agent/commit/4b703dd74790102bca96703730faaadc71af0858))
* **plugin:** move Prompts settings to the native Settings page ([5b8829e](https://github.com/FAZuH/agent/commit/5b8829e1276d826ead87659964dcbeee6dc99631))
* **plugin:** notify agent when a prompt timer expires ([9384a20](https://github.com/FAZuH/agent/commit/9384a207358c1953f9398a5beee5cd63953afd95))
* **plugin:** notify agent when prompts are dismissed ([f7891d1](https://github.com/FAZuH/agent/commit/f7891d1d03e6263afe857272d781ee041623461a))
* **plugin:** open Rune Prompts panel on new prompts behind a setting ([4989c46](https://github.com/FAZuH/agent/commit/4989c464846ed8b5b288aa7a3e67eabfa76ef7d9))
* **plugin:** send Discord webhook on new prompt ([a2acebc](https://github.com/FAZuH/agent/commit/a2acebc937cce147e3b0c861aa2e2410006680da))
* **skill:** add claim-issue skill to own the in-progress label ([48bfc4f](https://github.com/FAZuH/agent/commit/48bfc4fac88740a5177b287de3d15cf25e250a8a))
* **skill:** add ship-issue skill ([df5132e](https://github.com/FAZuH/agent/commit/df5132e43bfcf25dab46f631e29b7169f6e5b9c2))
* **skill:** add verify-change skill ([20271e4](https://github.com/FAZuH/agent/commit/20271e4f6386388f8f4e093a5377394a7246295d))


### Bug Fixes

* **instruction:** point completion checklist at [@verify-change](https://github.com/verify-change) ([269db42](https://github.com/FAZuH/agent/commit/269db42b754a3b68b97839030e7646e6574e2909))
* **skill:** wire [@verify-change](https://github.com/verify-change) into ship-issue and pr-to-close gates ([55065bf](https://github.com/FAZuH/agent/commit/55065bfee89750dcb524791ec29e5a62ca9f5126))

## [0.16.16](https://github.com/FAZuH/agent/compare/v0.16.15...v0.16.16) (2026-12-11)


### Features

* **plugin:** separate question and procedure prompts ([023c0a8](https://github.com/FAZuH/agent/commit/023c0a8c2532b70eaee33bf030e8b101e8c3ca7e))
* **script:** deploy Rune plugins with the normal sync.sh flow ([b4ea5e6](https://github.com/FAZuH/agent/commit/b4ea5e676c786d36771d9e4844c23c067d7fa7af))
* **skill:** add gh-fork-setup ([4d38a3d](https://github.com/FAZuH/agent/commit/4d38a3d7ac8219a2b2323caef3cc244b3768029d))


### Bug Fixes

* retarget stale agent-board references to board ([f64a83a](https://github.com/FAZuH/agent/commit/f64a83ac8cbdf07146ae79dc4a4378916ad919b9))
* **skill:** verify session lane before resuming a subagent ([60cb087](https://github.com/FAZuH/agent/commit/60cb087f84df518a3c5506553950d9f8252aca8f))

## [0.16.15](https://github.com/FAZuH/agent/compare/v0.16.14...v0.16.15) (2026-12-11)


### Features

* **script:** install papercuts pinned and manage its MCP entry ([88ee11d](https://github.com/FAZuH/agent/commit/88ee11d66bd74377549e0cc743ce0e6106d9b6eb))
* **skill:** add best-of-n ([1642d24](https://github.com/FAZuH/agent/commit/1642d2407522493b92625367868075c9c008e530))
* **skill:** add council skill ([fdacc20](https://github.com/FAZuH/agent/commit/fdacc2075bd54e5ac8abfb0ba21967752b0b7f8a))
* **skill:** add review-team skill ([abf6d85](https://github.com/FAZuH/agent/commit/abf6d85c8d99bd933ba9681edab5ff1ff1a74f0c))

