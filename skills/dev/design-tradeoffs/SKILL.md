---
name: design-tradeoffs
description: >-
  Compare 3-5 design options on named dimensions, tabulate them, and recommend
  one with the signal that would flip the answer. Triggers: options,
  tradeoffs, pros/cons, deciding between approaches.
---

# Design Tradeoffs

## 1. Clarify the decision

Narrow broad scope; surface budget/timeline/expertise/stack/scale/maintenance horizon.

**Done when:** agreed question + short constraint list.

## 2. List the options

3–5 distinct approaches; no false dichotomies (two only if user named two). Start with user candidates.

Flag constraint violations explicitly; never include silently.

## 3. Analyse each option

Every option: **What it is** (one or two sentences), **Strengths**,
**Weaknesses**, **Best for**, **Worst for**.

## 4. Cross-cutting comparison

Compare all options side by side; only relevant dimensions:

- Complexity (implementation + operational); flexibility/adaptability; maintenance cost;
  team learning curve; ecosystem maturity/community; migration effort;
  performance; testability; security surface; cost (dollars, compute, time)

### Table presentation

Markdown table:

- Positive dimensions: ✅ always means "good" (e.g., "No nginx" not "Nginx complexity"; "No CORS" not "CORS needed").
- Boolean: ✅ yes/good, ❌ no/bad; non-boolean (image size/effort/risk level): plain text.
- Header: option names or numbers.

## 5. Recommend

Pick + why; one concrete signal that flips it.
