---
name: oop
description: >-
  Standard OOP and architecture vocabulary: principles, smells, patterns,
  metrics. Triggers: OOP terms, SRP, encapsulation, dependency inversion, god
  object, keeping findings free of metaphor.
---

# OOP vocabulary

When loaded, every finding title, benefit, recommendation, and diagram label uses
the terms below. Never use metaphor vocabulary ("deep/shallow module", "seam",
"leverage", "locality", "deletion test"). Silently restate metaphor-speaking
sources in standard terms; never quote them back.

## Rules

- Lead each finding with the most specific term below.
- Never coin metaphors. The lists are closed: no exact fit means plain descriptive language ("this class mixes parsing and persistence"), never a new coinage.
- Language only: change wording, not work.

## Principles

- **Encapsulation / information hiding**: implementation details hidden behind a minimal interface.
- **Single Responsibility Principle (SRP)**: a module has exactly one reason to change.
- **Open/Closed Principle**: behavior extends by adding code, not editing existing code.
- **Liskov Substitution Principle**: subtypes are substitutable for their base types without surprises.
- **Interface Segregation Principle**: clients depend on small, specific interfaces, not one general interface.
- **Dependency Inversion Principle**: high-level policy depends on abstractions, not concretions.
- **Dependency Injection**: collaborators are supplied externally, not constructed internally.
- **High cohesion, low coupling**: related logic lives together; unrelated logic minimally connected.
- **Single source of truth**: each piece of knowledge has exactly one representation.
- **DRY (Don't Repeat Yourself)**: duplicated knowledge amplifies change, so every copy must be edited in sync.
- **Separation of concerns**: distinct responsibilities live in distinct modules.
- **Law of Demeter**: an object talks only to its immediate collaborators, not to strangers reached through them.
- **Composition over inheritance**: assemble behavior from parts, not inherited hierarchies.
- **Tell, Don't Ask**: tell objects what to do instead of pulling their state out to decide for them.
- **Command–Query Separation**: operations either return data or mutate state, not both.
- **YAGNI**: no flexibility built before a concrete need exists.
- **KISS**: prefer the simplest structure that satisfies current requirements.
- **Principle of least surprise**: interfaces behave the way their names and shapes suggest.

## Structural smells

- **God object**: one class accumulates many unrelated responsibilities.
- **Feature envy**: a method reaches into another object's data more than its own.
- **Anemic domain model**: data holders with no behavior; logic lives in external services.
- **Primitive obsession**: domain concepts modeled as bare strings/ints, not types.
- **Data clump**: fields that always travel together but form no named abstraction.
- **Shotgun surgery**: one conceptual change requires edits across many modules.
- **Divergent change**: one module changes for many unrelated reasons.
- **Speculative generality**: hooks and parameters with no current user.
- **Leaky abstraction**: an abstraction exposes details it was supposed to hide.
- **Inappropriate intimacy**: modules know each other's internals.
- **Temporal coupling**: correctness depends on a specific method-call order.
- **Circular dependency**: modules depend on each other in a cycle; none can change or test alone.

## Boundaries & patterns

- **Layer violation**: a dependency points the wrong way across architectural layers.
- **Acyclic Dependencies Principle**: the dependency graph of modules has no cycles.
- **Stable-dependencies principle**: depend toward stable, away from volatile modules.
- **Port** (hexagonal): an interface owned by the core through which the outside world plugs in.
- **Adapter**: translates between incompatible interfaces at a boundary.
- **Facade**: a simplified front over a subsystem's complexity.
- **Repository**: a collection-like interface over persistence.
- **Strategy**: polymorphic dispatch replaces type or mode branches.
- **Decorator**: behavior added by wrapping rather than subclassing.
- **Pub/sub decoupling**: producers and consumers connected through events, not direct calls.

## Testability & metrics

- **Test through the public API**: tests exercise the interface, never internals, so internals may change freely.
- **Injection point**: a replaceable collaborator enabling test doubles.
- **Hidden dependency**: a collaborator obtained internally, impossible to substitute in tests.
- **Test double**: stand-in implementation used to isolate the unit under test.
- **Cyclomatic complexity**: branch count as a size proxy for a unit.
- **Change amplification**: how many edits one concept-change costs, the inverse of DRY payoff.
