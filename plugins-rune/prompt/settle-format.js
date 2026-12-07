// The text the user sends back: answers grouped by axis, the chosen option over the ones it beat.

function answerText(deck, deckID, result) {
    const lines = ["My answers to \u201c" + deck.title + "\u201d (" + deckID + "):"];
    for (const axis of deck.axes) {
        const outcomes = result.outcomes.filter((outcome) => outcome.axis === axis.id);
        if (outcomes.length === 0) {
            continue;
        }
        lines.push("", "**" + axis.title + "**");
        for (const outcome of outcomes) {
            const rejected = outcome.rejected.map((option) => option.title).join("; ");
            const tag = outcome.chosen.tag ? " [" + outcome.chosen.tag + "]" : "";
            lines.push("- " + outcome.question + " **" + outcome.chosen.title + "**" + tag + " (`" + outcome.decision + ": " + outcome.chosen.id + "`), over " + rejected + ".");
            if (outcome.note) {
                lines.push("  Note: " + outcome.note);
            }
        }
    }
    const missing = deck.decisions.filter((decision) => !result.outcomes.some((outcome) => outcome.decision === decision.id));
    if (missing.length > 0) {
        lines.push("", "Skipped: " + missing.map((decision) => decision.question).join("; "));
    }
    return lines.join("\n");
}

// One decision as Markdown, for Copy: the question, its axis, and each option with its blocks.
function decisionMarkdown(deck, decision) {
    const axis = deck.axes.find((item) => item.id === decision.axis);
    const block = (item) => {
        switch (item.type) {
            case "text":
                return item.text;
            case "code":
                return "```" + (item.language || "") + "\n" + item.code + "\n```";
            case "image":
                return "![" + item.alt + "](" + item.src + ")";
            case "html":
                return "```html\n" + item.html + "\n```";
        }
        return "";
    };
    const parts = ["## " + decision.question, "Axis: " + (axis ? axis.title : decision.axis)];
    if (decision.context) {
        parts.push(decision.context);
    }
    for (const option of decision.options) {
        parts.push("### " + option.title + "\n\n" + option.blocks.map(block).join("\n\n"));
    }
    return parts.filter(Boolean).join("\n\n");
}

module.exports = { answerText, decisionMarkdown };
