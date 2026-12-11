/**
 * Self-check for the prompt shapes. No host: these decide what the view lists,
 * how a record reads as Markdown, and what the inline form asks.
 *
 *   bun test src/shared.test.ts
 */

import { describe, expect, test } from "bun:test"

import {
  ago,
  answerText,
  answersOfForm,
  attentionOf,
  descriptionOf,
  dismissalText,
  dismissalsText,
  formDescription,
  formFieldsOf,
  formIDOf,
  groupBySession,
  isEmpty,
  isOutcomeChoice,
  kindLabel,
  kindOf,
  markdownOf,
  matchesKindFilter,
  needsAnswer,
  nextSessionOf,
  OUTCOME_CHOICES,
  outcomeChoiceLabel,
  outcomeText,
  promptMarkdown,
  promptsOf,
  promptIDOfForm,
  reopenFormIDOf,
  statusLabel,
  statusOf,
  titleOf,
  type Prompt,
  type PromptGroup,
} from "./shared.ts"

const base = { id: "p1", sessionID: "ses_1", at: 1000, title: "" }
const question = { title: "pick", body: "" }

describe("promptsOf", () => {
  test("keeps procedures and questions, drops empty rows", () => {
    const prompts = promptsOf({
      procedures: [{ title: "run", description: "one step", steps: ["a", "", "b"] }, { title: "" }],
      questions: [{ title: "pick", body: "why", recommendation: "this" }, {}],
    })
    expect(prompts.procedures).toEqual([{ title: "run", description: "one step", steps: ["a", "b"] }])
    expect(prompts.questions).toEqual([{ title: "pick", body: "why", recommendation: "this" }])
  })

  test("maps question-tool fields onto title, body and recommendation", () => {
    const prompts = promptsOf({
      questions: [
        {
          header: "PR base",
          question: "How should the PR be based?",
          options: [
            { label: "Rebase onto origin/main (Recommended)", description: "clean history" },
            { label: "Stop", description: "halt" },
          ],
        },
      ],
    })
    expect(prompts.questions).toEqual([
      {
        title: "PR base",
        body: "How should the PR be based?\n\nOptions:\n- Rebase onto origin/main (Recommended): clean history\n- Stop: halt",
        recommendation: "Rebase onto origin/main",
      },
    ])
  })
})

describe("isEmpty", () => {
  test("a call with nothing to show is empty", () => {
    expect(isEmpty({})).toBe(true)
    expect(isEmpty({ questions: [{ title: "q", body: "" }] })).toBe(false)
    expect(isEmpty({ procedures: [{ title: "run", steps: ["one"] }] })).toBe(false)
  })
})

describe("kindOf", () => {
  test("infers a single kind and keeps an old mixed record mixed", () => {
    expect(kindOf({ ...base, prompts: { questions: [question] } })).toBe("question")
    expect(kindOf({ ...base, prompts: { procedures: [{ title: "run", steps: ["one"] }] } })).toBe("procedure")
    expect(
      kindOf({
        ...base,
        prompts: {
          questions: [question],
          procedures: [{ title: "run", steps: ["one"] }],
        },
      }),
    ).toBe("mixed")
  })

  test("labels each kind so the type reads without color", () => {
    expect(kindLabel("question")).toBe("Question")
    expect(kindLabel("procedure")).toBe("Procedure")
    expect(kindLabel("mixed")).toBe("Question + procedure (legacy)")
  })

  test("mixed records appear only under All", () => {
    const mixed = {
      ...base,
      prompts: { questions: [question], procedures: [{ title: "run", steps: ["one"] }] },
    }
    const questionPrompt = { ...base, prompts: { questions: [question] } }
    const procedurePrompt = { ...base, prompts: { procedures: [{ title: "run", steps: ["one"] }] } }

    expect(matchesKindFilter(mixed, "all")).toBe(true)
    expect(matchesKindFilter(mixed, "question")).toBe(false)
    expect(matchesKindFilter(mixed, "procedure")).toBe(false)
    expect(matchesKindFilter(questionPrompt, "question")).toBe(true)
    expect(matchesKindFilter(procedurePrompt, "procedure")).toBe(true)
  })
})

describe("statusOf", () => {
  test("a sent outcome is reported, apart from an answer", () => {
    expect(statusOf({ ...base })).toBe("pending")
    expect(statusOf({ ...base, answeredAt: 1 })).toBe("answered")
    expect(statusOf({ ...base, dismissedAt: 1 })).toBe("dismissed")
    expect(statusOf({ ...base, deferredAt: 1 })).toBe("deferred")
    expect(statusOf({ ...base, reportedAt: 1 })).toBe("reported")
  })

  test("an in-flight claim outranks deferral but loses to a settled outcome", () => {
    expect(statusOf({ ...base, reportingAt: 1 })).toBe("unconfirmed")
    expect(statusOf({ ...base, reportingAt: 1, deferredAt: 2 })).toBe("unconfirmed")
    expect(statusOf({ ...base, reportingAt: 1, dismissedAt: 2 })).toBe("dismissed")
    expect(statusOf({ ...base, reportingAt: 1, answeredAt: 2 })).toBe("answered")
    expect(statusOf({ ...base, reportingAt: 1, reportedAt: 2 })).toBe("reported")
  })

  test("labels a status for the list and detail", () => {
    expect(statusLabel("pending")).toBe("Awaiting")
    expect(statusLabel("answered")).toBe("Answered")
    expect(statusLabel("reported")).toBe("Outcome sent")
    expect(statusLabel("unconfirmed")).toBe("Outcome unconfirmed")
    expect(statusLabel("dismissed")).toBe("Dismissed")
    expect(statusLabel("deferred")).toBe("Deferred")
  })
})

describe("titleOf", () => {
  test("the first question wins, then the first procedure, then a default", () => {
    expect(titleOf({ ...base, prompts: { questions: [{ title: "Pick one", body: "" }] } })).toBe("Pick one")
    expect(titleOf({ ...base, prompts: { procedures: [{ title: "Run it", steps: [] }] } })).toBe("Run it")
    expect(titleOf({ ...base })).toBe("Prompts")
  })
})

describe("descriptionOf", () => {
  test("the required description wins over the title", () => {
    expect(descriptionOf({ ...base, description: "Short label" })).toBe("Short label")
    expect(descriptionOf({ ...base, prompts: { questions: [{ title: "Pick", body: "" }] } })).toBe("Pick")
  })
})

describe("promptMarkdown", () => {
  test("questions are prose with a quoted recommendation, not nested bullets", () => {
    const text = promptMarkdown({ questions: [{ title: "Pick", body: "Which one?", recommendation: "this" }] })
    expect(text).toContain("### ❓ Questions")
    expect(text).toContain("**Q1: Pick**")
    expect(text).toContain("Which one?")
    expect(text).toContain("> ➡️ this")
    expect(text).not.toContain("- **Q1")
  })

  test("procedures keep their numbered steps", () => {
    const text = promptMarkdown({ procedures: [{ title: "Run", steps: ["one", "two"] }] })
    expect(text).toContain("**P1: Run**")
    expect(text).toContain("1. one")
    expect(text).toContain("2. two")
  })
})

describe("markdownOf", () => {
  test("a prompt becomes a markdown page with its answer", () => {
    const text = markdownOf({
      ...base,
      prompts: { questions: [{ title: "Pick", body: "" }] },
      answers: { "0": "the first" },
    })
    expect(text).toContain("## Prompts")
    expect(text).toContain("> **Answer:** the first")
  })

  test("an unanswered question keeps its recommendation hint and shows no answer", () => {
    const text = markdownOf({
      ...base,
      prompts: { questions: [{ title: "Pick", body: "", recommendation: "this" }] },
    })
    expect(text).toContain("> ➡️ this")
    expect(text).toContain("> **Answer:** Not answered")
  })

  test("a record with no content is just the heading", () => {
    expect(markdownOf({ ...base })).toBe("## Prompts")
  })

  test("a sent outcome is shown apart from the question answers", () => {
    const text = markdownOf({
      ...base,
      prompts: { procedures: [{ title: "Run", steps: ["one"] }] },
      reportedAt: 3,
      outcome: { comment: "Worked.\nNo issues.", at: 3 },
    })
    expect(text).toContain("### 🏁 Outcome")
    expect(text).toContain("Worked.\nNo issues.")
    expect(text).not.toContain("> **Answer:**")
  })

  test("a quick choice and its notes are both shown", () => {
    const text = markdownOf({
      ...base,
      prompts: { procedures: [{ title: "Run", steps: ["one"] }] },
      reportedAt: 3,
      outcome: { choice: "issue", comment: "Needed a retry.", at: 3 },
    })
    expect(text).toContain("### 🏁 Outcome")
    expect(text).toContain("**Hit an issue**")
    expect(text).toContain("Needed a retry.")
  })

  test("a quick choice with no notes still shows the choice", () => {
    const text = markdownOf({
      ...base,
      prompts: { procedures: [{ title: "Run", steps: ["one"] }] },
      reportedAt: 3,
      outcome: { choice: "worked", comment: "", at: 3 },
    })
    expect(text).toContain("**Worked as expected**")
  })
})

describe("outcome choices", () => {
  test("the three choices have stable values and labels", () => {
    expect(OUTCOME_CHOICES).toEqual([
      { value: "worked", label: "Worked as expected" },
      { value: "issue", label: "Hit an issue" },
      { value: "couldnt-run", label: "Couldn't run it" },
    ])
  })

  test("only a declared choice is accepted", () => {
    expect(isOutcomeChoice("worked")).toBe(true)
    expect(isOutcomeChoice("issue")).toBe(true)
    expect(isOutcomeChoice("couldnt-run")).toBe(true)
    expect(isOutcomeChoice("great")).toBe(false)
    expect(isOutcomeChoice(undefined)).toBe(false)
  })

  test("labels a choice", () => {
    expect(outcomeChoiceLabel("worked")).toBe("Worked as expected")
    expect(outcomeChoiceLabel("issue")).toBe("Hit an issue")
    expect(outcomeChoiceLabel("couldnt-run")).toBe("Couldn't run it")
    expect(outcomeChoiceLabel(undefined)).toBeUndefined()
  })
})

describe("outcomeText", () => {
  test("names the stored title and id and keeps the comment's line breaks", () => {
    const text = outcomeText(
      {
        ...base,
        id: "prompt-7",
        description: "Migration",
        prompts: { procedures: [{ title: "Run the migration", steps: ["one"] }] },
      },
      "  line one\nline two  ",
    )
    expect(text).toBe(
      "# Procedure outcome: Migration\n\nPrompt prompt-7: Run the migration\n\nline one\nline two",
    )
  })

  test("a quick choice is delivered with and without notes", () => {
    const prompt: Prompt = {
      ...base,
      id: "prompt-7",
      description: "Migration",
      prompts: { procedures: [{ title: "Run the migration", steps: ["one"] }] },
    }

    expect(outcomeText(prompt, "", "worked")).toBe(
      "# Procedure outcome: Migration\n\nPrompt prompt-7: Run the migration\n\nOutcome: Worked as expected",
    )
    expect(outcomeText(prompt, "Took 4 minutes.", "issue")).toBe(
      "# Procedure outcome: Migration\n\nPrompt prompt-7: Run the migration\n\nOutcome: Hit an issue\n\nTook 4 minutes.",
    )
  })

  test("names the stored title when it differs from the derived one", () => {
    const text = outcomeText(
      {
        ...base,
        id: "prompt-9",
        title: "Stored label",
        description: "Migration",
        prompts: { procedures: [{ title: "Run the migration", steps: ["one"] }] },
      },
      "done",
    )

    expect(text).toContain("Prompt prompt-9: Stored label")
    expect(text).not.toContain("Run the migration")
  })
})

describe("groupBySession", () => {
  test("one group per session, oldest prompt first", () => {
    const groups = groupBySession([
      { ...base, id: "a2", sessionID: "a", at: 2 },
      { ...base, id: "b1", sessionID: "b", at: 3 },
      { ...base, id: "a1", sessionID: "a", at: 1 },
    ])
    expect(groups.map((group) => group.sessionID)).toEqual(["a", "b"])
    expect(groups[0]?.prompts.map((prompt) => prompt.id)).toEqual(["a1", "a2"])
  })
})

describe("needsAnswer", () => {
  test("a question with no answer and no dismissal is waiting", () => {
    expect(needsAnswer({ ...base, prompts: { questions: [question] } })).toBe(true)
    expect(needsAnswer({ ...base, prompts: { questions: [question] }, answeredAt: 5 })).toBe(false)
    expect(needsAnswer({ ...base, prompts: { questions: [question] }, dismissedAt: 5 })).toBe(false)
    expect(needsAnswer({ ...base })).toBe(false)
  })
})

describe("attentionOf", () => {
  test("keeps only the records still waiting for an answer", () => {
    const waiting = { ...base, id: "p1", prompts: { questions: [question] } }
    const answered = { ...waiting, id: "p2", answeredAt: 5 }
    const dismissed = { ...waiting, id: "p3", dismissedAt: 5 }
    expect(attentionOf([waiting, answered, dismissed]).map((prompt) => prompt.id)).toEqual(["p1"])
  })
})

describe("nextSessionOf", () => {
  const group = (id: string, prompts: Prompt[]): PromptGroup => ({ sessionID: id, prompts })
  const waiting = (id: string): Prompt => ({ ...base, id, sessionID: id, prompts: { questions: [question] } })
  const handled = (id: string): Prompt => ({ ...waiting(id), answeredAt: 5 })
  const sessions = [
    group("a", [waiting("p1")]),
    group("b", [handled("p2")]),
    group("c", [waiting("p3")]),
  ]

  test("down goes to the next group and wraps", () => {
    expect(nextSessionOf(sessions, "a", 1, false)?.sessionID).toBe("b")
    expect(nextSessionOf(sessions, "c", 1, false)?.sessionID).toBe("a")
  })

  test("up goes to the previous group and wraps", () => {
    expect(nextSessionOf(sessions, "a", -1, false)?.sessionID).toBe("c")
    expect(nextSessionOf(sessions, "b", -1, false)?.sessionID).toBe("a")
  })

  test("with attention set, a group with nothing waiting is skipped", () => {
    expect(nextSessionOf(sessions, "a", 1, true)?.sessionID).toBe("c")
    expect(nextSessionOf(sessions, "c", 1, true)?.sessionID).toBe("a")
    expect(nextSessionOf(sessions, "a", -1, true)?.sessionID).toBe("c")
  })

  test("no other group, or an unknown current group, means no move", () => {
    expect(nextSessionOf([sessions[0]!], "a", 1, false)).toBeUndefined()
    expect(nextSessionOf(sessions, "gone", 1, false)).toBeUndefined()
  })
})

describe("answerText", () => {
  test("mirrors the host question card: a titled block, question, answer", () => {
    const text = answerText(
      {
        ...base,
        description: "Pick",
        prompts: { questions: [{ title: "First?", body: "" }, { title: "Second?", body: "" }] },
      },
      { "0": "one", "1": "two" },
    )
    expect(text).toBe("# Prompt: Pick\n\nFirst?\none\n\nSecond?\ntwo")
  })

  test("falls back to the first question when there is no description", () => {
    const text = answerText({ ...base, prompts: { questions: [{ title: "First?", body: "" }] } }, {})
    expect(text).toBe("# Prompt: First?\n\nFirst?\nNot answered")
  })

  test("a skipped question is shown as not answered beside the answered ones", () => {
    const text = answerText(
      { ...base, prompts: { questions: [{ title: "First?", body: "" }, { title: "Second?", body: "" }] } },
      { "0": "one" },
    )
    expect(text).toBe("# Prompt: First?\n\nFirst?\none\n\nSecond?\nNot answered")
  })
})

describe("dismissalText", () => {
  test("names the title, id, kind and dismissal minute, and denies approval", () => {
    const text = dismissalText(
      {
        ...base,
        id: "prompt-7",
        description: "Run the migration",
        prompts: { procedures: [{ title: "Run the migration", steps: ["one"] }] },
      },
      Date.UTC(2026, 11, 11, 9, 41, 37),
    )
    expect(text).toBe(
      "# Prompt dismissed: Run the migration\n\nPrompt prompt-7: Run the migration\nKind: Procedure\nProcedures: Run the migration\nDismissed: 2026-12-11T09:41Z. The user dismissed this prompt without answering it. A dismissal grants no approval and is not an answer.",
    )
  })

  test("includes the description and question titles when they differ from the title", () => {
    const text = dismissalText(
      {
        ...base,
        id: "prompt-8",
        description: "Choose base",
        prompts: {
          questions: [
            { title: "PR base", body: "How?" },
            { title: "Target branch", body: "Which?" },
          ],
        },
      },
      Date.UTC(2026, 11, 11, 9, 41),
    )
    expect(text).toContain("Description: Choose base")
    expect(text).toContain("Kind: Question")
    expect(text).toContain("Questions: PR base; Target branch")
  })
})

describe("dismissalsText", () => {
  const bulk = (index: number): Prompt => ({
    ...base,
    id: `bulk-${index}`,
    at: Date.UTC(2026, 11, 10, 21, index),
    title: `Title ${index}`,
    prompts: { questions: [{ title: `Title ${index}`, body: "" }] },
  })

  test("lists every prompt earliest first with its creation minute and points at prompt_list", () => {
    const text = dismissalsText([bulk(2), bulk(0), bulk(1)])
    expect(text).toBe(
      "# Prompts dismissed: 3\n\nThe user dismissed 3 prompts in this session without answering them. A dismissal grants no approval and is not an answer.\n\n- 2026-12-10T21:00Z Title 0 (bulk-0)\n- 2026-12-10T21:01Z Title 1 (bulk-1)\n- 2026-12-10T21:02Z Title 2 (bulk-2)\nUse prompt_list with status \"dismissed\" to recover every dismissed prompt in this session.",
    )
  })

  test("caps the list at the 10 most recent and names the omitted count and cutoff minute", () => {
    const text = dismissalsText(Array.from({ length: 12 }, (_, index) => bulk(index)))
    const entries = text.split("\n").filter((line) => line.startsWith("- "))
    expect(entries).toHaveLength(10)
    expect(entries[0]).toBe("- 2026-12-10T21:02Z Title 2 (bulk-2)")
    expect(entries[9]).toBe("- 2026-12-10T21:11Z Title 11 (bulk-11)")
    expect(text).toContain("[and 2 more older than 2026-12-10T21:02Z]")
    expect(text).not.toContain("Title 0 (bulk-0)")
    expect(text).not.toContain("Title 1 (bulk-1)")
  })

  test("shows no suffix when exactly 10 prompts were dismissed", () => {
    const text = dismissalsText(Array.from({ length: 10 }, (_, index) => bulk(index)))
    expect(text.split("\n").filter((line) => line.startsWith("- "))).toHaveLength(10)
    expect(text).not.toContain("more older than")
  })
})

describe("form ids", () => {
  test("a form id carries the prompt id back and forth", () => {
    const form = formIDOf("mht2x1-abc123")
    expect(form.startsWith("frm_")).toBe(true)
    expect(promptIDOfForm(form)).toBe("mht2x1-abc123")
  })

  test("a reopened card still points at its prompt", () => {
    expect(promptIDOfForm(reopenFormIDOf("mht2x1-abc123", 1794880000000))).toBe("mht2x1-abc123")
    expect(reopenFormIDOf("p1", 1000)).not.toBe(reopenFormIDOf("p1", 2000))
  })

  test("another plugin's form is not ours", () => {
    expect(promptIDOfForm("frm_abc123")).toBeUndefined()
    expect(promptIDOfForm("frm_prompt_")).toBeUndefined()
    expect(promptIDOfForm("")).toBeUndefined()
  })
})

describe("formFieldsOf", () => {
  const prompt: Prompt = {
    ...base,
    prompts: {
      questions: [
        { title: "Pick one", body: "why", recommendation: "the first" },
        { title: "", body: "" },
      ],
    },
  }

  test("one string field per question, keyed q0, q1", () => {
    const fields = formFieldsOf(prompt)
    expect(fields.map((field) => field.key)).toEqual(["q0", "q1"])
    expect(fields.every((field) => field.type === "string" && field.custom === true)).toBe(true)
  })

  test("the recommendation is the first option and the placeholder", () => {
    const [field] = formFieldsOf(prompt)
    expect(field?.options).toEqual([{ value: "the first", label: "the first (Recommended)" }])
    expect(field?.placeholder).toBe("the first")
    expect(field?.description).toBe("[Pick one]\n\nwhy")
  })

  test("the card text brackets the title so it reads apart from the body", () => {
    const [field] = formFieldsOf(prompt)
    expect(field?.title).toBe("Pick one")
    expect(field?.description).toBe("[Pick one]\n\nwhy")
  })

  test("a question without a body still shows its title", () => {
    const field = formFieldsOf({ ...base, prompts: { questions: [{ title: "Only title" }] } })[0]
    expect(field?.description).toBe("[Only title]")
  })

  test("a question without a recommendation stays free text", () => {
    const fields = formFieldsOf(prompt)
    expect(fields[1]?.options).toBeUndefined()
    expect(fields[1]?.placeholder).toBeUndefined()
    expect(fields[1]?.title).toBe("Question 2")
  })

  test("no questions mean no fields", () => {
    expect(formFieldsOf({ ...base })).toEqual([])
  })

  test("a short body is passed through unchanged", () => {
    expect(formDescription("first line\nsecond line")).toBe("first line\nsecond line")
    expect(formDescription("")).toBeUndefined()
    expect(formDescription(undefined)).toBeUndefined()
  })

  test("a tall body is capped and points at the full record", () => {
    const body = Array.from({ length: 40 }, (_, index) => `item ${index + 1}`).join("\n")
    const description = formDescription(body)!
    expect(description.split("\n")).toHaveLength(13)
    expect(description).toContain("item 12")
    expect(description).not.toContain("item 13")
    expect(description).toEndWith("… full text in the Prompts section")
    expect(
      formFieldsOf({ ...base, prompts: { questions: [{ title: "tall", body }] } })[0]?.description,
    ).toBe(`[tall]\n\n${description}`)
  })
})

describe("answersOfForm", () => {
  test("keys q0, q1 map to the record's question indexes", () => {
    expect(answersOfForm({ q0: " one ", q1: "two" })).toEqual({ "0": "one", "1": "two" })
  })

  test("a multiselect joins its choices", () => {
    expect(answersOfForm({ q0: ["a", "b"] })).toEqual({ "0": "a, b" })
  })

  test("empty answers and foreign keys are left out", () => {
    expect(answersOfForm({ q0: "", q1: "  ", key: "x", q2: null })).toEqual({})
    expect(answersOfForm(undefined)).toEqual({})
  })
})

describe("ago", () => {
  test("coarse buckets", () => {
    expect(ago(1000, 1000 + 20_000)).toBe("now")
    expect(ago(1000, 1000 + 5 * 60_000)).toBe("5m")
    expect(ago(1000, 1000 + 3 * 3_600_000)).toBe("3h")
    expect(ago(1000, 1000 + 2 * 86_400_000)).toBe("2d")
  })
})
