import { describe, expect, test } from "bun:test"
import { parseDeck } from "../plugin/src/deck.ts"
import { answerText } from "../plugin/src/format.ts"
import * as run from "../plugin/src/run.ts"
import type { State } from "../plugin/src/run.ts"

const deck = parseDeck({
  id: "test",
  title: "Test",
  axes: [{ id: "look", title: "Look" }],
  decisions: [
    { id: "three", axis: "look", question: "Three?", options: ["a", "b", "c"].map((id) => ({ id, title: id.toUpperCase() })) },
    { id: "two", axis: "look", question: "Two?", options: ["x", "y"].map((id) => ({ id, title: id.toUpperCase() })) },
  ],
})

describe("run", () => {
  test("keeps the chosen option on its side and brings in the next one", () => {
    let state = run.start(deck)
    state = run.pick(deck, state, "right")
    expect(state.runs.three).toMatchObject({ left: 2, right: 1, next: 3 })
    state = run.pick(deck, state, "left")
    expect(state.runs.three!.chosen).toBe(2)
    expect(state.queue).toEqual(["two"])
  })

  test("snoozing moves the decision to the end and counts it", () => {
    const state = run.snooze(run.start(deck))
    expect(state.queue).toEqual(["two", "three"])
    expect(state.runs.three!.skips).toBe(1)
  })

  test("the last decision can't be snoozed", () => {
    const last = { ...run.start(deck), queue: ["two"] }
    expect(run.snooze(last)).toBe(last)
  })

  test("discarding drops a decision without an answer, even the last one", () => {
    let state = run.discard(run.start(deck))
    expect(state.queue).toEqual(["two"])
    expect(state.runs.three!.skipped).toBe(true)
    expect(run.handled(deck, state)).toBe(1)
    state = run.discard(state)
    expect(state.queue).toEqual([])
    expect(run.result(deck, state).outcomes).toEqual([])
  })

  test("progress moves with every pick", () => {
    let state = run.start(deck)
    expect(run.steps(deck, state)).toEqual({ done: 0, total: 3 })
    state = run.pick(deck, state, "left")
    expect(run.steps(deck, state)).toEqual({ done: 1, total: 3 })
    state = run.pick(deck, state, "left")
    expect(run.steps(deck, state)).toEqual({ done: 2, total: 3 })
  })

  test("a discarded decision counts as done", () => {
    let state = run.snooze(run.start(deck))
    state = run.pick(deck, state, "left")
    expect(run.steps(deck, state)).toEqual({ done: 1, total: 3 })
    state = run.discard(state)
    expect(state.queue).toEqual([])
    expect(run.steps(deck, state)).toEqual({ done: 3, total: 3 })
  })

  test("the result lists the chosen and passed-over options", () => {
    let state = run.start(deck)
    state = run.pick(deck, state, "left")
    state = run.pick(deck, state, "left")
    state = run.pick(deck, state, "right")
    const result = run.result(deck, state, new Date(0))
    expect(result.outcomes.map((outcome) => outcome.chosen.id)).toEqual(["a", "y"])
    expect(result.outcomes[0]!.rejected.map((option) => option.id)).toEqual(["b", "c"])
  })
})

describe("notes", () => {
  test("a note is kept apart from picks, trimmed in the result, and shown in the answer text", () => {
    let state = run.note(run.start(deck), "three", "  keep this  ")
    expect(state.notes.three).toBe("  keep this  ")
    state = run.pick(deck, state, "left")
    state = run.pick(deck, state, "left")
    const result = run.result(deck, state, new Date(0))
    expect(result.outcomes[0]!.note).toBe("keep this")
    expect(answerText(deck, "test", result)).toContain("  Note: keep this")
  })

  test("an old deck state without notes does not throw and accepts a note", () => {
    const old = { queue: ["two"], runs: { two: { left: 0, right: 1, next: 2, picks: [], skips: 0 } } } as Partial<State> & Record<string, unknown>
    const picked = run.pick(deck, old as State, "left")
    expect(() => run.result(deck, picked)).not.toThrow()
    expect(run.result(deck, picked).outcomes[0]!.note).toBeUndefined()
    expect(run.note(old as State, "two", "after").notes).toEqual({ two: "after" })
  })
})

describe("tags", () => {
  const tagged = parseDeck({
    id: "t",
    title: "T",
    axes: [{ id: "a", title: "A" }],
    decisions: [
      {
        id: "d",
        axis: "a",
        question: "?",
        options: [
          { id: "o", title: "O", tag: "Recommended" },
          { id: "p", title: "P" },
        ],
      },
    ],
  })

  test("an option keeps its tag, and the answer carries it", () => {
    expect(tagged.decisions[0]!.options[0]!.tag).toBe("Recommended")
    const state = run.pick(tagged, run.start(tagged), "left")
    expect(run.result(tagged, state).outcomes[0]!.chosen).toEqual({ id: "o", title: "O", tag: "Recommended" })
  })

  test("a tag is one short word", () => {
    const deck = (tag: string) => ({
      id: "t",
      title: "T",
      axes: [{ id: "a", title: "A" }],
      decisions: [{ id: "d", axis: "a", question: "?", options: [{ id: "o", title: "O", tag }, { id: "p", title: "P" }] }],
    })
    expect(() => parseDeck(deck("Current behavior"))).toThrow("one word")
    expect(() => parseDeck(deck("Recommendedbutlonger"))).toThrow("one word")
  })
})

describe("parseDeck", () => {
  test("rejects a decision with one option", () => {
    expect(() =>
      parseDeck({
        id: "x",
        title: "X",
        axes: [{ id: "a", title: "A" }],
        decisions: [{ id: "d", axis: "a", question: "?", options: [{ id: "o", title: "O" }] }],
      }),
    ).toThrow("decisions[0].options: needs at least 2")
  })

  const withImage = (src: string) => ({
    id: "t",
    title: "T",
    axes: [{ id: "a", title: "A" }],
    decisions: [
      {
        id: "d",
        axis: "a",
        question: "?",
        options: [
          { id: "o", title: "O", blocks: [{ type: "image", src, alt: "Picture" }] },
          { id: "p", title: "P" },
        ],
      },
    ],
  })

  test("rejects image src that is not an https URL or a data:image/ URL", () => {
    for (const src of [
      "http://127.0.0.1:8765/x.png",
      "http://example.com/x.png",
      "/tmp/x.png",
      "file:///tmp/x.png",
      "data:text/html,hi",
    ]) {
      expect(() => parseDeck(withImage(src))).toThrow(
        "decisions[0].options[0].blocks[0].src: must be an https:// URL or a data:image/ URL",
      )
    }
    expect(() => parseDeck(withImage("http://127.0.0.1:8765/x.png"))).toThrow(
      "local, loopback and http URLs are not shown in the panel",
    )
  })

  test("accepts https and data:image image srcs", () => {
    for (const src of [
      "https://example.com/x.png",
      "data:image/png;base64,AAAA",
      "data:image/svg+xml,%3Csvg%3E",
    ]) {
      const parsed = parseDeck(withImage(src))
      expect(parsed.decisions[0]!.options[0]!.blocks[0]).toMatchObject({ type: "image", src, alt: "Picture" })
    }
  })

  test("rejects an unknown axis", () => {
    expect(() =>
      parseDeck({
        id: "x",
        title: "X",
        axes: [{ id: "a", title: "A" }],
        decisions: [
          {
            id: "d",
            axis: "b",
            question: "?",
            options: [
              { id: "o", title: "O" },
              { id: "p", title: "P" },
            ],
          },
        ],
      }),
    ).toThrow("isn't in axes")
  })
})

describe("id normalization", () => {
  const deckWith = (axisID: string, decisionAxis: string, decisionID = "main", optionIDs = ["a", "b"]) => ({
    id: "t",
    title: "T",
    axes: [{ id: axisID, title: "Look" }],
    decisions: [
      {
        id: decisionID,
        axis: decisionAxis,
        question: "?",
        options: optionIDs.map((id) => ({ id, title: id })),
      },
    ],
  })

  test("normalizes uppercase ids and spaces in axes, decisions and options", () => {
    const parsed = parseDeck(deckWith("Look And Feel", "Look And Feel", "Main Decision", ["Opt A", "Opt B"]))
    expect(parsed.axes[0]!.id).toBe("look-and-feel")
    expect(parsed.decisions[0]!.id).toBe("main-decision")
    expect(parsed.decisions[0]!.axis).toBe("look-and-feel")
    expect(parsed.decisions[0]!.options.map((option) => option.id)).toEqual(["opt-a", "opt-b"])
  })

  test("collapses underscores and punctuation to single dashes and strips edge dashes", () => {
    const parsed = parseDeck(deckWith("_look_and_feel!", "look_and_feel", "main layout", ["opt_a", "opt:b"]))
    expect(parsed.axes[0]!.id).toBe("look-and-feel")
    expect(parsed.decisions[0]!.id).toBe("main-layout")
    expect(parsed.decisions[0]!.options.map((option) => option.id)).toEqual(["opt-a", "opt-b"])
  })

  test("normalizes a decision axis reference before checking it against the axes", () => {
    const parsed = parseDeck(deckWith("look", "Look "))
    expect(parsed.decisions[0]!.axis).toBe("look")
  })

  test("a collision after normalization names both raw ids", () => {
    expect(() =>
      parseDeck({
        id: "t",
        title: "T",
        axes: [
          { id: "Look", title: "A" },
          { id: "look", title: "B" },
        ],
        decisions: [
          {
            id: "d",
            axis: "look",
            question: "?",
            options: [
              { id: "o", title: "O" },
              { id: "p", title: "P" },
            ],
          },
        ],
      }),
    ).toThrow("“Look” and “look” both normalize to “look”")
  })

  test("an id with nothing left after normalization fails at its field", () => {
    expect(() => parseDeck(deckWith("!!!", "a"))).toThrow("axes[0].id: must contain at least one letter or digit")
  })
})
