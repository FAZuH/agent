---
name: improve-architecture-oop
description: >-
  Rules for citing code and picking diagrams in architecture findings, in
  standard OOP terms; load @oop first. Triggers:
  improve-codebase-architecture, its HTML report, grilling candidates,
  refactor proposals.
---

# Improve architecture in OOP terms

Load @oop first. This skill adds code citations and diagram selection; do not
restate @oop. For vocabulary only, load @oop instead.

This skill overrides hosting workflow style: use OOP terms and standard-fit
diagrams instead of @improve-codebase-architecture's `HTML-REPORT.md` metaphors.

## Referencing code (mandatory)

Findings must be greppable to the exact item within seconds.

- **Fully qualify the first mention**:
  `pwr_viewgen::model::ParsedMessage`, `pwr_ext::components::SelectKindDe`. Short names after that within the finding.
- **Name declared items, never roles.** Write `webhook::send`,
  `server::parse_message`. Never "the payload twin", "the front door", "one home for
  the rule", "the gate owner". Cannot name the identifier: analysis unfinished.
- **Cite every claim**: `path/file.rs:LINE` beside its statement. Verify lines
  against the working tree before publishing.
- **Quote the problem site.** Each finding carries a ≤10-line verbatim excerpt (signature plus problem lines); prose refers to it.
- **Show the proposed signature**, not a paraphrase: exact before/after in the implementation language.

## Diagrams (standard, fit-for-purpose)

Every finding whose subject has shape gets a standard-notation diagram (UML or equivalent). Pick what fits; this list is illustrative, never a menu:

- Class diagrams for type relationships: fields, enum variants, trait impls,
  ownership between types.
- Sequence diagrams for call flows across time: request handling, retries,
  handshakes.
- State machines for lifecycle-driven behavior.
- Flowcharts / dependency graphs for module dependencies and decision dispatch.
- Component, package, ER, object, timing diagrams, whenever they communicate better.

Constraints:

- Node labels are declared identifiers (`webhook::prepare`), never invented roles.
- An arrow is a real code dependency; never draw edges for symmetry.
- Validate before presenting: render the carrying file with `mmdc` (parse plus full render) and keep the PNG. Unvalidated is unfinished.
- No fitting standard diagram: plain text beats a forced one.
