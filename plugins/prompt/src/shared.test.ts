/**
 * Self-check for the prompt shapes. No host: these decide what the inline
 * form asks and what the agent reads back.
 *
 *   bun test src/shared.test.ts
 */

import { describe, expect, test } from "bun:test"

import {
  answerText,
  answersOfForm,
  descriptionOf,
  dismissalText,
  dismissalsText,
  expiryText,
  formDescription,
  formFieldsOf,
  formIDOf,
  isEmpty,
  isOutcomeChoice,
  kindLabel,
  kindOf,
  OUTCOME_CHOICES,
  outcomeChoiceLabel,
  outcomeText,
  promptsOf,
  promptIDOfForm,
  reopenFormIDOf,
  statusOf,
  timerOf,
  titleOf,
  type Prompt,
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
})

describe("statusOf", () => {
  test("a sent outcome is reported, apart from an answer", () => {
    expect(statusOf({ ...base })).toBe("pending")
    expect(statusOf({ ...base, answeredAt: 1 })).toBe("answered")
    expect(statusOf({ ...base, dismissedAt: 1 })).toBe("dismissed")
    expect(statusOf({ ...base, deferredAt: 1 })).toBe("deferred")
    expect(statusOf({ ...base, reportedAt: 1 })).toBe("reported")
    // Expiry is a stamp on a still-open prompt, not a settlement.
    expect(statusOf({ ...base, expiredAt: 1 })).toBe("pending")
  })

  test("an in-flight claim outranks deferral but loses to a settled outcome", () => {
    expect(statusOf({ ...base, reportingAt: 1 })).toBe("unconfirmed")
    expect(statusOf({ ...base, reportingAt: 1, deferredAt: 2 })).toBe("unconfirmed")
    expect(statusOf({ ...base, reportingAt: 1, dismissedAt: 2 })).toBe("dismissed")
    expect(statusOf({ ...base, reportingAt: 1, answeredAt: 2 })).toBe("answered")
    expect(statusOf({ ...base, reportingAt: 1, reportedAt: 2 })).toBe("reported")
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

  test("appends a trailing note block when the whole-card note is present", () => {
    const text = answerText(
      {
        ...base,
        description: "Pick",
        prompts: { questions: [{ title: "First?", body: "" }, { title: "Second?", body: "" }] },
      },
      { "0": "one", "1": "two", note: "  keep the header  " },
    )
    expect(text).toBe("# Prompt: Pick\n\nFirst?\none\n\nSecond?\ntwo\n\nNote: keep the header")
  })

  test("a blank or missing note adds no block", () => {
    const prompt = { ...base, prompts: { questions: [{ title: "First?", body: "" }] } }
    expect(answerText(prompt, { "0": "one", note: "   " })).toBe("# Prompt: First?\n\nFirst?\none")
    expect(answerText(prompt, { "0": "one" })).toBe("# Prompt: First?\n\nFirst?\none")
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

describe("timerOf", () => {
  test("a record without a stored timer reads as null, never the creation default", () => {
    expect(timerOf({ ...base })).toBeNull()
    expect(timerOf({ ...base, timer: null })).toBeNull()
  })

  test("keeps a stored duration", () => {
    expect(timerOf({ ...base, timer: 3600 })).toBe(3600)
    expect(timerOf({ ...base, timer: 0 })).toBe(0)
  })

  test("an invalid stored timer reads as null", () => {
    expect(timerOf({ ...base, timer: -1 })).toBeNull()
    expect(timerOf({ ...base, timer: "soon" as any })).toBeNull()
    expect(timerOf({ ...base, timer: Number.NaN })).toBeNull()
  })
})

describe("expiryText", () => {
  test("names the title, id, kind and expiry minute, and denies approval", () => {
    const text = expiryText(
      {
        ...base,
        id: "prompt-9",
        description: "Choose base",
        prompts: { questions: [{ title: "PR base", body: "How?" }] },
      },
      Date.UTC(2026, 11, 12, 22, 5, 9),
    )
    expect(text).toBe(
      "# Prompt expired unanswered: PR base\n\nPrompt prompt-9: PR base\nDescription: Choose base\nKind: Question\nQuestions: PR base\nExpired: 2026-12-12T22:05Z. The timer expired with this prompt still unanswered. Expiry is not an answer and grants no approval: the prompt is still open and can be answered, dismissed, or deferred.",
    )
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

  test("one string field per question, keyed q0, q1, then the optional trailing note", () => {
    const fields = formFieldsOf(prompt)
    expect(fields.map((field) => field.key)).toEqual(["q0", "q1", "note"])
    expect(fields.every((field) => field.type === "string" && field.custom === true)).toBe(true)
  })

  test("the trailing note field is optional with title and description Extra note", () => {
    const fields = formFieldsOf(prompt)
    expect(fields.at(-1)).toEqual({
      key: "note",
      title: "Extra note",
      description: "Extra note",
      type: "string",
      custom: true,
      required: false,
      placeholder: "Extra note (optional)…",
    })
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

  test("passes the trailing note key through trimmed and ignores blank notes", () => {
    expect(answersOfForm({ q0: "one", note: "  extra context  ", key: "x" })).toEqual({
      "0": "one",
      note: "extra context",
    })
    expect(answersOfForm({ q0: "one", note: "   " })).toEqual({ "0": "one" })
  })
})

