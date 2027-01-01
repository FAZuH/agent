#!/usr/bin/env python3
"""Exhaustive policy checks and seeded model tests for gh-agent.

Run:
  python3 scripts/gh-agent-model-test.py
  python3 scripts/gh-agent-model-test.py --runs 100 --steps 30 --seed 1
  python3 scripts/gh-agent-model-test.py --plant-bug old_board
  python3 scripts/gh-agent-model-test.py --plant-bug broken_normalize
  python3 scripts/gh-agent-model-test.py --replay ghm1_...

Stdlib only. The exhaustive checks cover validate exactness, status/claim/
release/normalize/open/create plans over all 3 x 256 issue/label combinations,
transition-table membership and coverage, Board dispatch rules, concurrent
label writes, Board event ordering and fault outcomes. The seeded sequences
drive the real gh-agent wrapper in-process through a stateful fake gh host with
out-of-band edits, Board actions, concurrent interleaves, seeded faults,
repairability checks, greedy shrinking and a replay token.
"""

import argparse
import base64
import importlib.machinery
import importlib.util
import io
import json
import os
import random
import sys
from pathlib import Path

SCRIPT = Path(__file__).with_name("gh-agent")
loader = importlib.machinery.SourceFileLoader("gh_agent_model", str(SCRIPT))
gh_agent = importlib.util.module_from_spec(importlib.util.spec_from_loader("gh_agent_model", loader))
loader.exec_module(gh_agent)

STATUS = list(gh_agent.ALL_STATES)
BIT = {name: 1 << i for i, name in enumerate(STATUS)}
BITS = [1 << i for i in range(len(STATUS))]
ALL_MASK = (1 << len(STATUS)) - 1
CREATE = list(gh_agent.CREATE_STATES)
RELEASE_TARGETS = list(gh_agent.RELEASE_TARGETS)
NONSTATE = ["bug", "scope:x"]
ISSUE_STATES = ("new", "open", "closed")


def popcount(mask):
    return bin(mask).count("1")


def mask_names(mask):
    return [STATUS[i] for i in range(len(STATUS)) if mask & BITS[i]]


def mask_of(labels):
    statuses = set(gh_agent.status_labels_in(labels))
    mask = 0
    for name in statuses:
        mask |= BIT[name]
    return mask


def make_labels(mask, nonstate_present=True):
    labels = mask_names(mask)
    if nonstate_present:
        labels += NONSTATE
    return labels


def plan_names(plan):
    if "labels_after" not in plan:
        return None
    return gh_agent.label_names(plan["labels_after"])


# ---------------------------------------------------------------------------
# Board model and repair (spec invariants I7 / B)
# ---------------------------------------------------------------------------

TASK_ABSENT = 0
TASK_OPEN = 1
TASK_CLAIMED_A = 2
TASK_CLAIMED_B = 3
TASK_COMPLETED = 4
TASK_CANCELLED = 5
TASKS = (TASK_ABSENT, TASK_OPEN, TASK_CLAIMED_A, TASK_CLAIMED_B, TASK_COMPLETED, TASK_CANCELLED)
ACTIVE = (TASK_OPEN, TASK_CLAIMED_A, TASK_CLAIMED_B)
CLAIMED = (TASK_CLAIMED_A, TASK_CLAIMED_B)

ISSUE_NEW = "new"
ISSUE_OPEN = "open"
ISSUE_CLOSED_COMPLETED = "closed_completed"
ISSUE_CLOSED_NOT_PLANNED = "closed_not_planned"
ISSUE_DOMAIN = (ISSUE_NEW, ISSUE_OPEN, ISSUE_CLOSED_COMPLETED, ISSUE_CLOSED_NOT_PLANNED)
CLOSED = (ISSUE_CLOSED_COMPLETED, ISSUE_CLOSED_NOT_PLANNED)
KNOWN_OTHER = tuple(name for name in STATUS if name not in ("ready-for-agent", "in-progress"))


def board_dispatch(state, actor_owner=True, mode="current"):
    issue, mask, ns, task = state
    if issue == ISSUE_NEW:
        return ("noop", None, state)
    new_task = task
    if issue == ISSUE_OPEN:
        if mode == "prechange":
            if mask == BIT["ready-for-agent"]:
                if task not in ACTIVE and actor_owner:
                    new_task = TASK_OPEN
            else:
                if task in ACTIVE:
                    new_task = TASK_CANCELLED
        else:
            if mask == BIT["ready-for-agent"]:
                if task not in ACTIVE and actor_owner:
                    new_task = TASK_OPEN
            elif mask == BIT["in-progress"]:
                pass
            elif popcount(mask) == 1 and mask_names(mask)[0] in KNOWN_OTHER:
                if task in ACTIVE:
                    new_task = TASK_CANCELLED
            else:
                pass
    elif issue == ISSUE_CLOSED_COMPLETED:
        if task == TASK_OPEN:
            new_task = TASK_COMPLETED
    else:
        if task in ACTIVE:
            new_task = TASK_CANCELLED
    if new_task == task:
        return ("noop", None, state)
    return ("ok", None, (issue, mask, ns, new_task))


def board_task_claimable(task):
    return task == TASK_OPEN


def board_claim_task(task, agent):
    if not board_task_claimable(task):
        return ("refuse", "task_not_open", task)
    return ("ok", None, TASK_CLAIMED_A if agent == 0 else TASK_CLAIMED_B)


def canonical_labels(state):
    issue, mask, _, _ = state
    if issue == ISSUE_NEW:
        return mask == 0
    if issue == ISSUE_OPEN:
        return popcount(mask) == 1
    return mask == 0


def board_stable(state):
    issue, mask, _, task = state
    if issue == ISSUE_NEW:
        return True
    if issue == ISSUE_OPEN:
        if popcount(mask) != 1:
            return False
        if mask in (BIT["ready-for-agent"], BIT["in-progress"]):
            return task in ACTIVE
        return task not in ACTIVE
    if issue == ISSUE_CLOSED_COMPLETED:
        return mask == 0 and task != TASK_OPEN
    return mask == 0 and task not in ACTIVE


def repairable(state, mode="current"):
    s = state
    steps = []
    for _ in range(12):
        if board_stable(s):
            return True, steps
        issue, mask, ns, task = s
        if issue == ISSUE_NEW:
            return board_stable(s), steps
        labels = make_labels(mask, bool(ns))
        if issue in CLOSED:
            if mask != 0:
                plan = gh_agent.normalize_plan("closed", labels)
                if plan["outcome"] not in ("ok", "noop"):
                    return False, steps + [("normalize-closed", plan["outcome"], plan.get("code"))]
                after = plan_names(plan)
                if after == labels:
                    return False, steps + [("normalize-closed-stuck", labels)]
                steps.append(("normalize-closed",))
                s = (issue, mask_of(after), 1 if gh_agent.nonstate_labels(after) else 0, task)
                continue
            out, _code, nxt = board_dispatch(s, True, mode)
            if out == "ok":
                steps.append(("board-dispatch", True))
                s = nxt
                continue
            return False, steps + [("stuck-closed", s)]
        if popcount(mask) != 1:
            target = "in-progress" if mask & BIT["in-progress"] else "needs-triage"
            plan = gh_agent.normalize_plan("open", labels, target)
            if plan["outcome"] not in ("ok", "noop"):
                return False, steps + [("normalize-open", target, plan["outcome"], plan.get("code"))]
            after = plan_names(plan)
            if after == labels:
                return False, steps + [("normalize-open-stuck", labels)]
            steps.append(("normalize-open", target))
            s = (ISSUE_OPEN, mask_of(after), 1 if gh_agent.nonstate_labels(after) else 0, task)
            continue
        status = mask_names(mask)[0]
        if status == "in-progress" and task not in ACTIVE:
            plan = gh_agent.release_plan("open", labels, "ready-for-agent")
            if plan["outcome"] != "ok":
                return False, steps + [("release", plan["outcome"], plan.get("code"))]
            steps.append(("release", "ready-for-agent"))
            s = (ISSUE_OPEN, BIT["ready-for-agent"], ns, task)
            continue
        out, _code, nxt = board_dispatch(s, True, mode)
        if out == "ok":
            steps.append(("board-dispatch", True))
            s = nxt
            continue
        return False, steps + [("stuck-open", s)]
    return False, steps + [("repair-depth", s)]


# ---------------------------------------------------------------------------
# Exhaustive checks
# ---------------------------------------------------------------------------

def validate_expected(issue_state, mask):
    if issue_state == "new":
        return []
    if issue_state == "open":
        if popcount(mask) == 0:
            return ["no_state"]
        if popcount(mask) > 1:
            return ["multiple_state"]
        return []
    problems = []
    if mask != 0:
        problems.append("state_on_closed")
        if popcount(mask) > 1:
            problems.append("multiple_state")
    return problems


def check_validate_exactness():
    bad = []
    combos = 0
    for issue_state in ISSUE_STATES:
        for mask in range(256):
            combos += 1
            labels = make_labels(mask, True)
            got = gh_agent.validate_problems(issue_state, labels)
            want = validate_expected(issue_state, mask)
            if got != want:
                bad.append((issue_state, mask, got, want))
    return ("validate exact over 3 x 256 states", not bad, f"{combos} combinations, {len(bad)} wrong: {bad[:3]}")


def check_status_set_plans():
    bad = []
    combos = 0
    for issue_state in ("open", "closed"):
        for mask in range(256):
            labels = make_labels(mask, True)
            for target in STATUS:
                combos += 1
                plan = gh_agent.status_set_plan(issue_state, labels, target)
                outcome = plan["outcome"]
                if target == "in-progress":
                    if outcome != "refuse" or plan.get("code") != "use_claim":
                        bad.append((issue_state, mask, target, plan))
                    continue
                if issue_state == "closed":
                    if outcome != "refuse" or plan.get("code") != "closed_issue":
                        bad.append((issue_state, mask, target, plan))
                    continue
                if mask == BIT["in-progress"]:
                    if outcome != "refuse" or plan.get("code") != "use_release":
                        bad.append((issue_state, mask, target, plan))
                    continue
                if mask == BIT[target]:
                    if outcome != "noop" or plan_names(plan) != labels:
                        bad.append((issue_state, mask, target, plan))
                    continue
                if outcome != "ok":
                    bad.append((issue_state, mask, target, plan))
                    continue
                after = plan_names(plan)
                if mask_of(after) != BIT[target] or gh_agent.nonstate_labels(after) != NONSTATE:
                    bad.append((issue_state, mask, target, after))
                if sorted(after) == sorted(labels):
                    bad.append(("ok-no-change", mask, target, after))
                if outcome == "refuse" and "labels_after" in plan:
                    bad.append(("refuse-labels", plan))
    for state in (None, "new", "bogus"):
        labels = make_labels(BIT["planned"])
        plan = gh_agent.status_set_plan(state, labels, "planned")
        if plan["outcome"] != "refuse" or plan.get("code") != "closed_issue":
            bad.append(("other-state", state, plan))
    return ("status set plans, refusals, noops, nonstate preservation", not bad, f"{combos} combinations, {len(bad)} wrong: {bad[:3]}")


def check_claim_plans():
    bad = []
    combos = 0
    blocker_cases = [
        {"nodes": []},
        {"nodes": [{"number": 9, "state": "CLOSED"}]},
        {"nodes": [{"number": 9, "state": "OPEN"}]},
    ]
    for issue_state in ("open", "closed"):
        for mask in range(256):
            labels = make_labels(mask, True)
            for blockers in blocker_cases:
                combos += 1
                plan = gh_agent.claim_plan(issue_state, labels, blockers)
                outcome = plan["outcome"]
                if issue_state == "closed":
                    if outcome != "refuse" or plan.get("code") != "closed_issue":
                        bad.append((issue_state, mask, blockers, plan))
                    continue
                if mask == BIT["in-progress"]:
                    if outcome != "noop" or plan_names(plan) != labels:
                        bad.append(("noop", mask, blockers, plan))
                    continue
                if mask != BIT["ready-for-agent"]:
                    if outcome != "refuse" or plan.get("code") != "not_ready":
                        bad.append(("not-ready", mask, blockers, plan))
                    continue
                open_blockers = [n for n in blockers["nodes"] if n.get("state") != "CLOSED"]
                if open_blockers:
                    if outcome != "refuse" or plan.get("code") != "blocked":
                        bad.append(("blocked", mask, blockers, plan))
                    continue
                if outcome != "ok":
                    bad.append(("ok", mask, blockers, plan))
                    continue
                after = plan_names(plan)
                if mask_of(after) != BIT["in-progress"] or gh_agent.nonstate_labels(after) != NONSTATE:
                    bad.append(("after", mask, blockers, after))
                checked = [n["number"] for n in blockers["nodes"]]
                if plan.get("blockers_checked") != checked:
                    bad.append(("checked", blockers, plan.get("blockers_checked")))
    return ("claim plans, blocker rules, refusal codes", not bad, f"{combos} combinations, {len(bad)} wrong: {bad[:3]}")


def check_release_plans():
    bad = []
    combos = 0
    for issue_state in ("open", "closed"):
        for mask in range(256):
            labels = make_labels(mask, True)
            for target in STATUS:
                combos += 1
                plan = gh_agent.release_plan(issue_state, labels, target)
                outcome = plan["outcome"]
                if target not in RELEASE_TARGETS:
                    if outcome != "refuse" or plan.get("code") != "bad_release_target":
                        bad.append(("bad-target", issue_state, mask, target, plan))
                    continue
                if issue_state == "closed":
                    if outcome != "refuse" or plan.get("code") != "closed_issue":
                        bad.append(("closed", mask, target, plan))
                    continue
                if mask == BIT[target]:
                    if outcome != "noop" or plan_names(plan) != labels:
                        bad.append(("noop", mask, target, plan))
                    continue
                if mask == BIT["in-progress"]:
                    if outcome != "ok":
                        bad.append(("ok", mask, target, plan))
                        continue
                    after = plan_names(plan)
                    if mask_of(after) != BIT[target] or gh_agent.nonstate_labels(after) != NONSTATE:
                        bad.append(("after", mask, target, after))
                    continue
                if outcome != "refuse" or plan.get("code") != "not_in_progress":
                    bad.append(("not-in-progress", mask, target, plan))
    return ("release plans restricted to two targets and exact in-progress", not bad, f"{combos} combinations, {len(bad)} wrong: {bad[:3]}")


def check_normalize_plans():
    bad = []
    combos = 0
    targets = [None] + STATUS
    for issue_state in ("open", "closed"):
        for mask in range(256):
            for present in (True, False):
                labels = make_labels(mask, present)
                nonstate = gh_agent.nonstate_labels(labels)
                for target in targets:
                    combos += 1
                    plan = gh_agent.normalize_plan(issue_state, labels, target)
                    outcome = plan["outcome"]
                    if outcome == "refuse":
                        allowed = {"state_on_closed", "invalid_state", "ambiguous_multi", "not_invalid_state"}
                        if plan.get("code") not in allowed or "labels_after" in plan:
                            bad.append(("refuse-shape", issue_state, mask, target, plan))
                        if issue_state == "closed" and target is not None and plan.get("code") != "state_on_closed":
                            bad.append(("closed-target", mask, target, plan))
                        if issue_state == "open" and target is None and popcount(mask) <= 1:
                            bad.append(("open-refuse", mask, plan))
                        if issue_state == "open" and target is None and popcount(mask) > 1 and plan.get("code") != "ambiguous_multi":
                            bad.append(("ambiguous", mask, plan))
                        if (
                            issue_state == "open" and target == "in-progress"
                            and (popcount(mask) != 1 or mask == BIT["in-progress"])
                        ):
                            bad.append(("in-progress-refusal", mask, target, plan))
                        if (
                            issue_state == "open" and target == "in-progress"
                            and popcount(mask) == 1 and mask != BIT["in-progress"]
                            and plan.get("code") != "not_invalid_state"
                        ):
                            bad.append(("canonical-in-progress-refusal", mask, target, plan))
                        continue
                    after = plan_names(plan)
                    # non-state preservation
                    if gh_agent.nonstate_labels(after) != nonstate:
                        bad.append(("nonstate", issue_state, mask, target, nonstate, after))
                    if outcome == "noop" and after != labels:
                        bad.append(("noop-labels", issue_state, mask, target, after))
                    if outcome == "ok":
                        # canonical output
                        if issue_state == "closed" and mask_of(after) != 0:
                            bad.append(("closed-after", mask, after))
                        if issue_state == "open":
                            if popcount(mask_of(after)) != 1:
                                bad.append(("open-after", mask, target, after))
                            if target is not None and mask_of(after) != BIT[target]:
                                bad.append(("target-after", mask, target, after))
                            if target is None and mask == 0 and mask_of(after) != BIT["needs-triage"]:
                                bad.append(("zero-default", mask, after))
                        # idempotence / fixed point
                        again = gh_agent.normalize_plan(issue_state, after, target)
                        if again["outcome"] != "noop" or plan_names(again) != after:
                            bad.append(("idempotent", issue_state, mask, target, after, again))
                    # canonical labels must never be broken by normalize
                    if canonical_labels((ISSUE_OPEN if issue_state == "open" else ISSUE_CLOSED_COMPLETED, mask, 1 if present else 0, 0)):
                        if canonical_labels((ISSUE_OPEN if issue_state == "open" else ISSUE_CLOSED_COMPLETED, mask_of(after), 1 if gh_agent.nonstate_labels(after) else 0, 0)) is False:
                            bad.append(("broke-canonical", issue_state, mask, target, after, outcome))
    return ("normalize plans: reachability, idempotence, non-state, canonical fixed point", not bad, f"{combos} combinations, {len(bad)} wrong: {bad[:3]}")


def check_create_open_plans():
    bad = []
    combos = 0
    for target in STATUS:
        for present in (True, False):
            nonstate = NONSTATE if present else []
            combos += 1
            plan = gh_agent.create_plan(target, nonstate)
            if target == "in-progress":
                if plan["outcome"] != "refuse" or plan.get("code") != "use_claim":
                    bad.append(("create-in-progress", plan))
            elif plan["outcome"] != "ok":
                bad.append(("create", target, plan))
            else:
                after = plan_names(plan)
                if after != [target] + nonstate:
                    bad.append(("create-labels", target, after))
    for issue_state in ("open", "closed"):
        for mask in range(256):
            labels = make_labels(mask, True)
            for target in STATUS:
                combos += 1
                plan = gh_agent.open_plan(issue_state, labels, target)
                outcome = plan["outcome"]
                if target == "in-progress":
                    if outcome != "refuse" or plan.get("code") != "use_claim":
                        bad.append(("open-in-progress", issue_state, mask, plan))
                elif issue_state == "open":
                    if outcome != "refuse" or plan.get("code") != "already_open":
                        bad.append(("already-open", mask, target, plan))
                else:
                    if outcome != "ok":
                        bad.append(("open", mask, target, plan))
                    else:
                        after = plan_names(plan)
                        if mask_of(after) != BIT[target] or gh_agent.nonstate_labels(after) != NONSTATE:
                            bad.append(("open-after", mask, target, after))
    return ("create/open plans, target rules, non-state preservation", not bad, f"{combos} combinations, {len(bad)} wrong: {bad[:3]}")


def check_transition_table():
    bad = []
    ids = {row["id"] for row in gh_agent.TRANSITION_TABLE}
    expected_ids = {
        "create", "status_set", "claim", "release", "approvals_release",
        "close_completed", "close_not_planned", "closeout_resolved", "open",
        "normalize_closed", "normalize_open_zero", "normalize_open_state", "cleanup_closed",
    }
    if ids != expected_ids:
        bad.append(("ids", sorted(ids ^ expected_ids)))
    for row in gh_agent.TRANSITION_TABLE:
        for code in row.get("refusals", []):
            if code not in gh_agent.REFUSAL_CODES:
                bad.append(("unknown-refusal", row["id"], code))
    allowed_claim = set(gh_agent.REFUSAL_CODES)
    for code in (
        "use_claim", "use_release", "closed_issue", "bad_release_target",
        "not_ready", "blocked", "not_in_progress", "status_label_forbidden",
        "label_missing", "state_label_missing", "empty_body",
        "unchecked_criteria", "criteria_not_verified", "author_mismatch",
        "state_on_closed", "ambiguous_multi", "already_open", "self_link",
        "readback_mismatch", "validation_failed", "labels_sync_failed", "invalid_state",
        "not_invalid_state", "approvals_sync_failed",
    ):
        if code not in allowed_claim:
            bad.append(("missing-refusal", code))

    create_targets = {target for target in CREATE if gh_agent.transition_allows("create", "(new)", target)}
    if create_targets != set(CREATE):
        bad.append(("create-coverage", sorted(create_targets)))
    for source in CREATE:
        for target in CREATE:
            allowed = gh_agent.transition_allows("status_set", source, target)
            if allowed != (source != target):
                bad.append(("status-pairs", source, target, allowed))
    if {t for t in STATUS if gh_agent.transition_allows("release", "in-progress", t)} != set(RELEASE_TARGETS):
        bad.append(("release-targets",))
    reopen = {target for target in STATUS if gh_agent.transition_allows("open", "closed", target)}
    if reopen != set(CREATE):
        bad.append(("open-coverage", sorted(reopen)))
    if not gh_agent.transition_allows("approvals_release", "needs-triage", "ready-for-agent"):
        bad.append(("approvals-missing",))
    for status in STATUS:
        for row_id in ("close_completed", "close_not_planned", "closeout_resolved"):
            if not gh_agent.transition_allows(row_id, status, "closed"):
                bad.append(("close", row_id, status))
    for target in STATUS:
        if not gh_agent.transition_allows("normalize_open_state", "open:any", target):
            bad.append(("normalize-state", target))
    for source, target in [
        ("open:no_state", "needs-triage"), ("closed:invalid", "closed"),
    ]:
        row_id = "normalize_open_zero" if source.startswith("open") else "normalize_closed"
        if not gh_agent.transition_allows(row_id, source, target):
            bad.append(("normalize-repair", row_id))
    if not gh_agent.transition_allows("cleanup_closed", "closed:invalid", "closed"):
        bad.append(("cleanup",))
    if gh_agent.transition_allows("claim", "planned", "in-progress"):
        bad.append(("claim-from-planned",))
    if gh_agent.transition_allows("release", "in-progress", "planned"):
        bad.append(("release-to-planned",))
    if gh_agent.transition_allows("status_set", "in-progress", "planned"):
        bad.append(("status-from-in-progress",))

    # Every successful command plan maps to a listed transition and every list edge is emitted.
    witnesses = set()
    for target in CREATE:
        plan = gh_agent.create_plan(target, [])
        if plan["outcome"] == "ok" and gh_agent.transition_allows("create", "(new)", target):
            witnesses.add(("create", "(new)", target))
    for source in CREATE:
        for target in CREATE:
            if source == target:
                continue
            plan = gh_agent.status_set_plan("open", [source], target)
            if plan["outcome"] == "ok" and gh_agent.transition_allows("status_set", source, target):
                witnesses.add(("status_set", source, target))
    if gh_agent.claim_plan("open", ["ready-for-agent"], {"nodes": []})["outcome"] == "ok":
        witnesses.add(("claim", "ready-for-agent", "in-progress"))
    for target in RELEASE_TARGETS:
        if gh_agent.release_plan("open", ["in-progress"], target)["outcome"] == "ok":
            witnesses.add(("release", "in-progress", target))
    for target in CREATE:
        if gh_agent.open_plan("closed", [], target)["outcome"] == "ok":
            witnesses.add(("open", "closed", target))
    for target in STATUS:
        if gh_agent.normalize_plan("open", ["planned", "ready-for-agent"], target)["outcome"] == "ok":
            witnesses.add(("normalize_open_state", "open:any", target))
    if gh_agent.normalize_plan("open", [], None)["outcome"] == "ok":
        witnesses.add(("normalize_open_zero", "open:no_state", "needs-triage"))
    if gh_agent.normalize_plan("closed", ["planned"], None)["outcome"] == "ok":
        witnesses.add(("normalize_closed", "closed:invalid", "closed"))
        witnesses.add(("cleanup_closed", "closed:invalid", "closed"))
    if gh_agent.approvals_release_eligible(
        {"state": "OPEN", "labels": [{"name": "needs-triage"}]}, True, False
    ):
        witnesses.add(("approvals_release", "needs-triage", "ready-for-agent"))
    closure_functions = {
        "close_completed": hasattr(gh_agent, "cmd_issue_close"),
        "close_not_planned": hasattr(gh_agent, "cmd_issue_close"),
        "closeout_resolved": hasattr(gh_agent, "cmd_issue_closeout"),
    }
    for status in STATUS:
        for row_id, present in closure_functions.items():
            if present and gh_agent.transition_allows(row_id, status, "closed"):
                witnesses.add((row_id, status, "closed"))
    expected_edges = {
        ("create", "(new)", target) for target in CREATE
    } | {
        ("status_set", source, target) for source in CREATE for target in CREATE if source != target
    } | {
        ("claim", "ready-for-agent", "in-progress"),
    } | {
        ("release", "in-progress", target) for target in RELEASE_TARGETS
    } | {
        ("approvals_release", "needs-triage", "ready-for-agent"),
    } | {
        (row_id, status, "closed")
        for row_id in ("close_completed", "close_not_planned", "closeout_resolved")
        for status in STATUS
    } | {
        ("open", "closed", target) for target in CREATE
    } | {
        ("normalize_closed", "closed:invalid", "closed"),
        ("normalize_open_zero", "open:no_state", "needs-triage"),
        ("cleanup_closed", "closed:invalid", "closed"),
    } | {
        ("normalize_open_state", "open:any", target) for target in STATUS
    }
    if witnesses != expected_edges:
        bad.append(("witness-coverage", sorted(expected_edges - witnesses)[:5]))
    edges = [(e["id"], e["from"], e["to"]) for e in gh_agent.diagram_edges()]
    if set(edges) != expected_edges:
        bad.append(("diagram-edges", len(edges), len(expected_edges)))
    lines = gh_agent.mermaid_edges()
    if len(lines) != len(gh_agent.diagram_edges()):
        bad.append(("mermaid-len", len(lines)))
    for edge in gh_agent.diagram_edges():
        needle = f'  {edge["from"]} -->|"{edge["command"]}"| {edge["to"]}'
        if needle not in lines:
            bad.append(("mermaid-edge", needle))
            break
    return ("transition table membership, coverage, refusal codes, diagram consistency", not bad, f"{len(edges)} edges, {len(bad)} wrong: {bad[:3]}")


def check_board_dispatch_rules():
    bad = []
    pairs = 0
    for issue in ISSUE_DOMAIN:
        for mask in range(256):
            for task in TASKS:
                for actor_owner in (True, False):
                    pairs += 1
                    state = (issue, mask, 1, task)
                    _out, _code, nxt = board_dispatch(state, actor_owner, "current")
                    if nxt[:3] != state[:3]:
                        bad.append(("labels-touched", state, nxt))
                    new_task = nxt[3]
                    if issue == ISSUE_NEW:
                        if new_task != task:
                            bad.append(("new", state, nxt))
                        continue
                    if issue == ISSUE_OPEN:
                        if mask == BIT["ready-for-agent"]:
                            expected = TASK_OPEN if (task not in ACTIVE and actor_owner) else task
                        elif mask == BIT["in-progress"]:
                            expected = task
                        elif popcount(mask) == 1 and mask_names(mask)[0] in KNOWN_OTHER:
                            expected = TASK_CANCELLED if task in ACTIVE else task
                        else:
                            expected = task
                    elif issue == ISSUE_CLOSED_COMPLETED:
                        expected = TASK_COMPLETED if task == TASK_OPEN else task
                    else:
                        expected = TASK_CANCELLED if task in ACTIVE else task
                    if new_task != expected:
                        bad.append((issue, mask, task, actor_owner, nxt[3], expected))
    # Single claimant: claim only from open; a claimed task refuses further claims.
    for task in TASKS:
        for agent in (0, 1):
            out, _code, nxt = board_claim_task(task, agent)
            if task == TASK_OPEN:
                expected = TASK_CLAIMED_A if agent == 0 else TASK_CLAIMED_B
                if out != "ok" or nxt != expected:
                    bad.append(("claim", task, agent, out, nxt))
            elif out != "refuse" or nxt != task:
                bad.append(("double-claim", task, agent, out, nxt))
    # completed close keeps claimed task; not-planned cancels active tasks.
    claimed_state = (ISSUE_CLOSED_COMPLETED, 0, 1, TASK_CLAIMED_A)
    if board_dispatch(claimed_state, True)[2][3] != TASK_CLAIMED_A:
        bad.append(("completed-claimed",))
    for task in ACTIVE:
        not_planned = (ISSUE_CLOSED_NOT_PLANNED, 0, 1, task)
        if board_dispatch(not_planned, True)[2][3] != TASK_CANCELLED:
            bad.append(("not-planned-cancel", task))
    # repair reachability over all states (max depth small)
    max_depth = 0
    unrepairable = []
    for issue in ISSUE_DOMAIN:
        for mask in range(256):
            for task in TASKS:
                ok, steps = repairable((issue, mask, 1, task))
                if not ok:
                    unrepairable.append((issue, mask, task, steps))
                else:
                    max_depth = max(max_depth, len(steps))
                    settled = (issue, mask, 1, task)
                    for _ in range(len(steps)):
                        settled = apply_repair_step(settled, steps.pop(0))
                    if settled is None or not board_stable(settled):
                        unrepairable.append(("not-stable", issue, mask, task))
    if unrepairable:
        bad.append(("repair", len(unrepairable), unrepairable[:2]))
    return ("Board dispatch rules, single claimant, repair reachability", not bad, f"{pairs} state x actor pairs, max repair depth {max_depth}, {len(bad)} wrong: {bad[:3]}")


def apply_repair_step(state, step):
    # repair steps are only used to verify the witness sequence lands stable;
    # recompute the resulting state by running the same repair policy from the
    # current state for the requested step kind.
    issue, mask, ns, task = state
    if step[0] == "normalize-closed":
        plan = gh_agent.normalize_plan("closed", make_labels(mask, bool(ns)))
        after = plan_names(plan)
        return (issue, mask_of(after), 1 if gh_agent.nonstate_labels(after) else 0, task)
    if step[0] == "normalize-open":
        target = step[1]
        plan = gh_agent.normalize_plan("open", make_labels(mask, bool(ns)), target)
        after = plan_names(plan)
        return (ISSUE_OPEN, mask_of(after), 1 if gh_agent.nonstate_labels(after) else 0, task)
    if step[0] == "release":
        return (ISSUE_OPEN, BIT[step[1]], ns, task)
    if step[0] == "board-dispatch":
        return board_dispatch(state, step[1])[2]
    return None


# ---------------------------------------------------------------------------
# Concurrency models (label writes, Board event ordering)
# ---------------------------------------------------------------------------

def label_start(issue, mask, ns, pending, op):
    if pending is not None:
        return None
    labels = make_labels(mask, bool(ns))
    if op[0] == "status_set":
        plan = gh_agent.status_set_plan(issue, labels, op[1])
        if plan["outcome"] != "ok":
            return None
        after = plan_names(plan)
        return (mask_of(after), 1 if gh_agent.nonstate_labels(after) else 0)
    if op[0] == "claim":
        plan = gh_agent.claim_plan(issue, labels, {"nodes": []})
        if plan["outcome"] != "ok":
            return None
        after = plan_names(plan)
        return (mask_of(after), 1 if gh_agent.nonstate_labels(after) else 0)
    if op[0] == "release":
        plan = gh_agent.release_plan(issue, labels, op[1])
        if plan["outcome"] != "ok":
            return None
        after = plan_names(plan)
        return (mask_of(after), 1 if gh_agent.nonstate_labels(after) else 0)
    if op[0] == "edit_ns":
        return (mask, 1 if op[1] else 0)
    raise ValueError(op)


def label_ops():
    ops = [("status_set", t) for t in CREATE if t != "in-progress"]
    ops += [("claim",)] + [("release", t) for t in RELEASE_TARGETS]
    ops += [("edit_ns", True), ("edit_ns", False)]
    return ops


LABEL_ACTIONS = (
    [("start", a, op) for a in (0, 1) for op in label_ops()]
    + [("commit", a, o) for a in (0, 1) for o in ("ok", "applied_error", "fail_before")]
)


def apply_label_action(state, action):
    mask, ns, pa, pb = state
    kind = action[0]
    if kind == "start":
        agent, op = action[1], action[2]
        pending = pa if agent == 0 else pb
        pending_new = label_start(ISSUE_OPEN, mask, ns, pending, op)
        if pending_new is None:
            return ("refuse", "not_applicable", state)
        return ("ok", None, (mask, ns, pending_new, pb) if agent == 0 else (mask, ns, pa, pending_new))
    if kind == "commit":
        agent, outcome = action[1], action[2]
        pending = pa if agent == 0 else pb
        if pending is None:
            return ("refuse", "no_pending", state)
        new_pa, new_pb = (None, pb) if agent == 0 else (pa, None)
        if outcome == "fail_before":
            return ("ok", None, (mask, ns, new_pa, new_pb))
        target_mask, target_ns = pending
        return ("ok", None, (target_mask, target_ns, new_pa, new_pb))
    raise ValueError(action)


def check_concurrent_label_writes():
    from collections import deque
    start = (BIT["ready-for-agent"], 0, None, None)
    seen = {start}
    parent = {start: None}
    queue = deque([start])
    transitions = 0
    while queue:
        state = queue.popleft()
        for action in LABEL_ACTIONS:
            out, _code, nxt = apply_label_action(state, action)
            if out != "ok":
                continue
            transitions += 1
            if nxt not in seen:
                seen.add(nxt)
                parent[nxt] = (state, action)
                queue.append(nxt)
    bad = []
    for state in seen:
        if popcount(state[0]) != 1:
            bad.append(("single-state", state))
        for action in LABEL_ACTIONS:
            out, _code, nxt = apply_label_action(state, action)
            if out == "refuse" and nxt != state:
                bad.append(("refuse", state, action))
            if action[0] == "commit" and action[2] == "fail_before":
                agent = action[1]
                pending = state[2] if agent == 0 else state[3]
                if pending is not None and (out != "ok" or (nxt[0], nxt[1]) != (state[0], state[1])):
                    bad.append(("fail-before", state, action))
        for agent in (0, 1):
            pending = state[2] if agent == 0 else state[3]
            if pending is None:
                continue
            _o1, _c1, n1 = apply_label_action(state, ("commit", agent, "ok"))
            _o2, _c2, n2 = apply_label_action(state, ("commit", agent, "applied_error"))
            if n1 != n2:
                bad.append(("applied-error", state, agent))
    # stale write can drop a concurrent non-state edit while preserving one state
    cur = start
    for action in [
        ("start", 0, ("edit_ns", True)),
        ("start", 1, ("claim",)),
        ("commit", 0, "ok"),
        ("commit", 1, "ok"),
    ]:
        _out, _code, cur = apply_label_action(cur, action)
    if not (cur[0] == BIT["in-progress"] and cur[1] == 0 and popcount(cur[0]) == 1):
        bad.append(("documented-lost-nonstate", cur))
    # non-atomic remove-then-add probe exposes open zero-state; add-then-remove exposes two states
    old_bit, new_bit = BIT["ready-for-agent"], BIT["in-progress"]
    remove_then_add_mid = old_bit & ~old_bit
    add_then_remove_mid = old_bit | new_bit
    if popcount(remove_then_add_mid) != 0 or popcount(add_then_remove_mid) != 2:
        bad.append(("nonatomic-probe",))
    return ("concurrent label writes preserve one state; fail-before/applied-error/refusals safe", not bad,
            f"{len(seen)} states, {transitions} transitions, {len(bad)} wrong: {bad[:3]}")


EVENT_MASKS = (
    0, *BITS,
    BIT["needs-triage"] | BIT["in-progress"],
    BIT["ready-for-agent"] | BIT["ready-for-human"],
)


def dispatch_event(payload_mask, current_mask, task, actor_owner, mode):
    # current-state reconcile re-reads current_mask; buggy snapshot uses payload_mask
    # with the old pre-#10746 wanted rule.
    state = (ISSUE_OPEN, current_mask, 1, task)
    if mode == "snapshot":
        return board_dispatch((ISSUE_OPEN, payload_mask, 1, task), actor_owner, "prechange")[2][3]
    return board_dispatch(state, actor_owner, "current")[2][3]


def check_board_event_ordering():
    bad = []
    pairings = 0
    for current in (BIT["ready-for-agent"], BIT["in-progress"]):
        for payload in EVENT_MASKS:
            for task in TASKS:
                for actor in (True, False):
                    pairings += 1
                    before = (ISSUE_OPEN, current, 1, task)
                    nxt = dispatch_event(payload, current, task, actor, "current")
                    if popcount(current) == 1 and current in (BIT["ready-for-agent"], BIT["in-progress"]):
                        if task in ACTIVE and nxt != task:
                            bad.append(("fixed-cancelled-wanted", current, payload, task, actor, nxt))
                    expected = board_dispatch(before, actor, "current")[2][3]
                    if nxt != expected:
                        bad.append(("fixed-mismatch", current, payload, task, actor, nxt, expected))
    # zero/multi current state under fixed dispatch leaves the task untouched
    for mask in (0, BIT["planned"] | BIT["ready-for-agent"]):
        for task in TASKS:
            for actor in (True, False):
                state = (ISSUE_OPEN, mask, 1, task)
                _out, _code, nxt = board_dispatch(state, actor, "current")
                if nxt[3] != task:
                    bad.append(("invalid-changed", mask, task, actor, nxt[3]))
    # stale snapshot re-delivery counterexample: claimed ready-for-agent task
    stale_payload = 0
    current = BIT["ready-for-agent"]
    task = TASK_CLAIMED_A
    fixed_after = dispatch_event(stale_payload, current, task, True, "current")
    snapshot_after = dispatch_event(stale_payload, current, task, True, "snapshot")
    if fixed_after != TASK_CLAIMED_A:
        bad.append(("fixed-stale-counterexample", fixed_after))
    if snapshot_after != TASK_CANCELLED:
        bad.append(("snapshot-counterexample-missing", snapshot_after))
    # out-of-order delivery: all permutations of two events under fixed dispatch keep task
    event_masks = (BIT["needs-triage"], BIT["ready-for-agent"], 0, BIT["in-progress"] | BIT["planned"])
    for first in event_masks:
        for second in event_masks:
            task = TASK_CLAIMED_A
            for payload in (first, second):
                task = dispatch_event(payload, BIT["ready-for-agent"], task, True, "current")
            if task != TASK_CLAIMED_A:
                bad.append(("order", first, second, task))
    return ("Board current-state reconcile: stale/out-of-order events keep wanted tasks", not bad,
            f"{pairings} pairings; snapshot bug cancelled={snapshot_after}; {len(bad)} wrong: {bad[:3]}")


def check_pr_marker_plans():
    markers = [gh_agent.HOLD_LABEL, gh_agent.ALLOW_LABEL]
    states = ("open", "closed", "merged")
    bad = []
    combos = 0
    for pr_state in states:
        for mask in range(256):
            base = mask_names(mask)
            for ns_present in (True, False):
                nonstate = ["bug", "scope:x"] if ns_present else []
                for hold in (False, True):
                    for allow in (False, True):
                        labels = list(base) + nonstate
                        if hold:
                            labels = labels + [markers[0]]
                        if allow:
                            labels = labels + [markers[1]]
                        for marker in markers:
                            for remove in (False, True):
                                combos += 1
                                plan = gh_agent.pr_marker_plan(pr_state, labels, marker, remove)
                                outcome = plan["outcome"]
                                present = marker in labels
                                if remove:
                                    want = "ok" if present else "noop"
                                    after = [name for name in labels if name != marker]
                                    if outcome != want or plan.get("labels_after") != after:
                                        bad.append(("remove", pr_state, labels, marker, plan))
                                    continue
                                if pr_state != "open":
                                    if outcome != "refuse" or plan.get("code") != "closed_pr" or "labels_after" in plan:
                                        bad.append(("closed", pr_state, labels, marker, plan))
                                    continue
                                if present:
                                    if outcome != "noop" or plan.get("labels_after") != labels:
                                        bad.append(("noop", pr_state, labels, marker, plan))
                                    continue
                                if outcome != "ok" or plan.get("labels_after") != labels + [marker]:
                                    bad.append(("add", pr_state, labels, marker, plan))
    return ("PR marker plans preserve labels and refuse closed changes", not bad,
            f"{combos} combinations, {len(bad)} wrong: {bad[:3]}")


# ---------------------------------------------------------------------------
# Stateful fake gh host for real-wrapper model tests
# ---------------------------------------------------------------------------

REPO = "o/r"
SHA = "a" * 40
WRAPPER_ZUBOT_TOKEN = "ztok-model-sentinel"


class FakeGhHost:
    def __init__(self, plant_bug=None):
        base_labels = [
            {"name": label["name"], "color": label["color"], "description": label["description"]}
            for label in gh_agent.STATUS_LABELS
        ]
        base_labels += [
            {"name": "bug", "color": "ededed", "description": "custom"},
            {"name": "scope:x", "color": "ededed", "description": "custom"},
        ]
        self.repo_labels = base_labels
        self.issues = {
            99: {
                "number": 99,
                "state": "OPEN",
                "stateReason": None,
                "title": "Parent",
                "body": "Approved: #1\n",
                "labels": ["planned"],
                "assignees": [],
                "parent": None,
                "blockedBy": {"nodes": []},
                "blocking": {"nodes": []},
                "comments": [],
            }
        }
        self.board_task = TASK_ABSENT
        self.plant_bug = plant_bug
        self.fault = None
        self.fault_target = None
        self.faults = 0
        self.calls = []
        self.violations = []
        self.invariant_violations = []
        self.rule_violations = []
        self.readback_after_write = None
        self.pending_readback = None
        self.fail_child_write = False
        self.interleave = None
        self.helper_token = WRAPPER_ZUBOT_TOKEN
        self.prs = {}
        self.pr_reviews = {}
        self.pr_suites = []
        self.merge_sha = "c" * 40
        self.merged_by_login = "zubot-jr[bot]"
        self.pr_author_login = "FAZuH"
        self.branch_delete_ok = True
        self.merged_pr = None
        self.merge_env = None
        self.deleted_ref = None
        self.steps = []
        self.active_path = ""
        self.last_rc = 0
        self.last_out = ""
        self.last_err = ""

    # --- model snapshot -------------------------------------------------
    def main_issue(self):
        return self.issues.get(1)

    def model_state(self):
        issue = self.main_issue()
        if issue is None:
            return (ISSUE_NEW, 0, 0, self.board_task)
        labels = list(issue.get("labels", []))
        mask = mask_of(labels)
        nonstate = 1 if gh_agent.nonstate_labels(labels) else 0
        state_name = str(issue.get("state", "OPEN")).upper()
        if state_name == "OPEN":
            issue_state = ISSUE_OPEN
        else:
            reason = str(issue.get("stateReason") or "COMPLETED").upper()
            issue_state = ISSUE_CLOSED_NOT_PLANNED if reason == "NOT_PLANNED" else ISSUE_CLOSED_COMPLETED
        return (issue_state, mask, nonstate, self.board_task)

    def snapshot_labels_state(self):
        issue = self.main_issue()
        if issue is None:
            return None
        return (issue.get("state"), issue.get("stateReason"), list(issue.get("labels", [])))

    # --- gh API surface -------------------------------------------------
    def issue_view(self, repo, number):
        issue = self.issues.get(int(number))
        if issue is None:
            return None, "issue not found"
        out = dict(issue)
        out["number"] = int(number)
        out["url"] = f"https://github.com/{repo}/issues/{number}"
        out["labels"] = [{"name": name} if isinstance(name, str) else name for name in issue.get("labels", [])]
        out.setdefault("stateReason", None)
        out.setdefault("author", {"login": "FAZuH"})
        out["assignees"] = [{"login": name} if isinstance(name, str) else name for name in issue.get("assignees", [])]
        out.setdefault("parent", None)
        out.setdefault("blockedBy", {"nodes": []})
        out.setdefault("blocking", {"nodes": []})
        out.setdefault("subIssues", {"nodes": []})
        out.setdefault("comments", [])
        out.setdefault("createdAt", "2027-01-01T00:00:00Z")
        out.setdefault("updatedAt", "2027-01-01T00:00:00Z")
        for key in ("blockedBy", "blocking", "subIssues"):
            field = out.get(key)
            if isinstance(field, dict) and isinstance(field.get("nodes"), list):
                for node in field["nodes"]:
                    if isinstance(node, dict) and "state" not in node:
                        node["state"] = "OPEN"
        if self.pending_readback is not None:
            override = self.pending_readback
            self.pending_readback = None
            out.update(override)
            if "labels" in override:
                out["labels"] = [{"name": name} for name in override["labels"]]
        return out, None

    def pr_view(self, number):
        stored = dict(self.prs.get(int(number), {}))
        pr = {
            "number": int(number),
            "title": "PR",
            "body": "b",
            "state": "OPEN",
            "isDraft": False,
            "mergeable": "MERGEABLE",
            "headRefOid": SHA,
            "headRefName": "feat/x",
            "baseRefName": "main",
            "isCrossRepository": False,
            "statusCheckRollup": [],
            "labels": [],
            "author": {"login": "FAZuH"},
            "reviews": [],
            "closingIssuesReferences": [],
            "url": f"https://github.com/{REPO}/pull/{number}",
        }
        pr.update(stored)
        pr["labels"] = [{"name": name} if isinstance(name, str) else name for name in pr.get("labels", [])]
        return pr

    def _consume_fault_before(self, kind):
        if self.fault and (self.fault_target is None or self.fault_target == kind):
            mode = self.fault
            self.fault = None
            self.fault_target = None
            self.faults += 1
            if mode == "fail_before":
                return gh_agent.ProcessResult(1, "", "injected failure before write")
            return mode
        return None

    def _validate_issue(self, issue):
        labels = list(issue.get("labels", []))
        statuses = gh_agent.status_labels_in(labels)
        state = str(issue.get("state", "OPEN")).upper()
        if state == "OPEN":
            if len(statuses) != 1:
                self.invariant_violations.append(("I1", issue.get("number"), state, labels))
        elif statuses:
            self.invariant_violations.append(("I2", issue.get("number"), state, labels))
        unknown = [name for name in labels if name in gh_agent.STATUS_LABEL_SET and name not in STATUS]
        if unknown:
            self.invariant_violations.append(("status-domain", issue.get("number"), unknown))

    def _fault_or_result(self, kind, apply):
        if self.fail_child_write and kind == "labels" and self.active_path.endswith("/issues/2/labels"):
            return gh_agent.ProcessResult(1, "", "injected child sweep failure")
        if self.interleave is not None and kind in ("labels", "patch"):
            hook = self.interleave
            self.interleave = None
            hook()
        mode = self._consume_fault_before(kind)
        if isinstance(mode, gh_agent.ProcessResult):
            return mode
        result = apply()
        if isinstance(mode, str) and mode == "applied_error":
            return gh_agent.ProcessResult(1, "", "injected failure after write")
        return result

    def exec_command(self, argv, env=None, input=None, devnull_stdin=False):
        self.calls.append(list(argv))
        if argv[0] != "gh":
            return gh_agent.ProcessResult(0, self.helper_token + "\n", "")
        args = argv[1:]
        env = env or {}
        if args[:3] == ["api", "user", "--jq"]:
            return gh_agent.ProcessResult(0, "FAZuH\n", "")
        if args[:2] == ["repo", "view"]:
            repo = args[2] if len(args) > 2 and not args[2].startswith("-") else REPO
            payload = {
                "nameWithOwner": repo,
                "url": f"https://github.com/{repo}",
                "defaultBranchRef": {"name": "main"},
                "isArchived": False,
            }
            return gh_agent.ProcessResult(0, json.dumps(payload), "")
        if args[:2] == ["label", "list"]:
            return gh_agent.ProcessResult(0, json.dumps(self.repo_labels), "")
        if args[:2] == ["pr", "view"]:
            return gh_agent.ProcessResult(0, json.dumps(self.pr_view(int(args[2]))), "")
        if args[:2] == ["issue", "view"]:
            number = int(args[2])
            view, error = self.issue_view(self._option(args, "-R") or REPO, number)
            if error:
                return gh_agent.ProcessResult(1, "", error)
            return gh_agent.ProcessResult(0, json.dumps(view), "")
        if args[:2] == ["issue", "create"]:
            def apply_create():
                if 1 in self.issues:
                    return gh_agent.ProcessResult(1, "", "issue already exists")
                labels = self._option_all(args, "--label")
                issue = {
                    "number": 1,
                    "state": "OPEN",
                    "stateReason": None,
                    "title": self._option(args, "--title") or "",
                    "body": input if input is not None else (self._option(args, "--body") or ""),
                    "labels": labels,
                    "assignees": self._option_all(args, "--assignee"),
                    "parent": None,
                    "blockedBy": {"nodes": []},
                    "blocking": {"nodes": []},
                    "comments": [],
                }
                parent = self._option(args, "--parent")
                if parent is not None:
                    issue["parent"] = {"number": int(parent), "state": "OPEN"}
                blocked = self._option(args, "--blocked-by")
                if blocked:
                    issue["blockedBy"] = {"nodes": [
                        {"number": int(part), "state": "OPEN"} for part in blocked.split(",") if part
                    ]}
                blocking = self._option(args, "--blocking")
                if blocking:
                    issue["blocking"] = {"nodes": [
                        {"number": int(part), "state": "OPEN"} for part in blocking.split(",") if part
                    ]}
                self.issues[1] = issue
                self._validate_issue(issue)
                return gh_agent.ProcessResult(0, f"https://github.com/{REPO}/issues/1\n", "")
            return self._run_write("create", apply_create)
        if args[:1] == ["api"]:
            method = self._option(args, "--method")
            if method == "GET":
                return gh_agent.ProcessResult(0, json.dumps({"ok": True}), "")
            path = None
            for value in args:
                if value.startswith("repos/"):
                    path = value
                    break
            self.active_path = path or ""
            if path and method is None and "/pulls/" in path and path.endswith("/reviews?per_page=100"):
                number = int(path.split("/pulls/")[1].split("/")[0])
                return gh_agent.ProcessResult(0, json.dumps([self.pr_reviews.get(number, [])]), "")
            if path and method is None and path.endswith("/check-suites?per_page=100"):
                return gh_agent.ProcessResult(0, json.dumps([{"check_suites": self.pr_suites}]), "")
            if path and method is None:
                parts = path.split("/")
                if len(parts) == 5 and parts[0] == "repos" and parts[3] == "pulls" and parts[4].isdigit():
                    user_type = "Bot" if self.merged_by_login.endswith("[bot]") else "User"
                    author_type = "Bot" if self.pr_author_login.endswith("[bot]") else "User"
                    payload = {
                        "number": int(parts[4]),
                        "user": {"login": self.pr_author_login, "type": author_type},
                        "merged_by": {"login": self.merged_by_login, "type": user_type},
                    }
                    return gh_agent.ProcessResult(0, json.dumps(payload), "")
            if method == "PUT" and path and path.endswith("/merge") and "/pulls/" in path:
                number = int(path.split("/pulls/")[1].split("/")[0])
                def apply_merge():
                    self.merged_pr = number
                    self.merge_env = dict(env)
                    return gh_agent.ProcessResult(0, json.dumps({"sha": self.merge_sha, "merged": True, "message": "Pull Request successfully merged"}), "")
                return self._run_write("merge", apply_merge)
            if method == "DELETE" and path and "/git/refs/heads/" in path:
                def apply_delete():
                    if not self.branch_delete_ok:
                        return gh_agent.ProcessResult(1, "", "could not delete ref")
                    self.deleted_ref = path
                    return gh_agent.ProcessResult(0, "{}", "")
                return self._run_write("delete_branch", apply_delete)
            if path and "/comments?per_page=" in path and method is None:
                number = int(path.split("/issues/")[1].split("/")[0])
                view, error = self.issue_view(REPO, number)
                if error:
                    return gh_agent.ProcessResult(1, "", error)
                return gh_agent.ProcessResult(0, json.dumps([view.get("comments", [])]), "")
            if method == "PUT" and path and path.endswith("/labels"):
                number = int(path.split("/issues/")[1].split("/")[0])
                payload = json.loads(input or "{}")
                def apply_labels():
                    issue = self.issues.get(number)
                    if issue is None:
                        return gh_agent.ProcessResult(1, "", "issue not found")
                    issue["labels"] = gh_agent.label_names(payload.get("labels", []))
                    self._validate_issue(issue)
                    if self.readback_after_write is not None:
                        self.pending_readback = dict(self.readback_after_write)
                        self.readback_after_write = None
                    return gh_agent.ProcessResult(0, json.dumps({"labels": issue["labels"]}), "")
                return self._run_write("labels", apply_labels)
            if method == "PATCH" and path:
                number = int(path.split("/issues/")[1])
                payload = json.loads(input or "{}")
                def apply_patch():
                    issue = self.issues.get(number)
                    if issue is None:
                        return gh_agent.ProcessResult(1, "", "issue not found")
                    if "state" in payload:
                        issue["state"] = str(payload["state"]).upper()
                    if "state_reason" in payload:
                        issue["stateReason"] = str(payload["state_reason"]).upper()
                    if "labels" in payload:
                        issue["labels"] = gh_agent.label_names(payload["labels"])
                    if "body" in payload:
                        issue["body"] = payload["body"]
                    if "title" in payload:
                        issue["title"] = payload["title"]
                    if "assignees" in payload:
                        issue["assignees"] = list(payload["assignees"])
                    self._validate_issue(issue)
                    if self.readback_after_write is not None:
                        self.pending_readback = dict(self.readback_after_write)
                        self.readback_after_write = None
                    return gh_agent.ProcessResult(0, json.dumps(self.issue_view(REPO, number)[0]), "")
                return self._run_write("patch", apply_patch)
            if method == "POST" and path and path.endswith("/comments"):
                number = int(path.split("/issues/")[1].split("/")[0])
                payload = json.loads(input or "{}")
                def apply_comment():
                    issue = self.issues.get(number)
                    if issue is None:
                        return gh_agent.ProcessResult(1, "", "issue not found")
                    author = "zubot-jr[bot]" if env.get("GH_TOKEN") else "FAZuH"
                    comment = {
                        "id": 100 + len(issue.setdefault("comments", [])),
                        "body": payload.get("body", ""),
                        "html_url": f"https://github.com/{REPO}/issues/{number}#issuecomment-{100 + len(issue['comments'])}",
                        "user": {"login": author, "type": "Bot" if author.endswith("[bot]") else "User"},
                    }
                    issue["comments"].append(comment)
                    return gh_agent.ProcessResult(0, json.dumps(comment), "")
                return self._run_write("comment", apply_comment)
            return gh_agent.ProcessResult(1, "", f"unexpected gh api call: {' '.join(args)}")
        return gh_agent.ProcessResult(1, "", f"unexpected gh call: {' '.join(args)}")

    def _run_write(self, kind, apply):
        return self._fault_or_result(kind, apply)

    @staticmethod
    def _option(args, name):
        if name in args:
            index = args.index(name)
            if index + 1 < len(args):
                return args[index + 1]
        return None

    @staticmethod
    def _option_all(args, name):
        return [args[i + 1] for i, value in enumerate(args) if value == name and i + 1 < len(args)]

    # --- wrapper invocation -------------------------------------------
    def run_wrapper(self, argv):
        out = io.StringIO()
        err = io.StringIO()
        stdin = io.StringIO("")
        old_exec = gh_agent.exec_command
        old_helper = os.environ.get("ZUBOT_TOKEN_HELPER")
        gh_agent.exec_command = self.exec_command
        os.environ["ZUBOT_TOKEN_HELPER"] = sys.executable
        try:
            rc = gh_agent.run_cli(argv, out=out, err=err, stdin=stdin)
        finally:
            gh_agent.exec_command = old_exec
            if old_helper is None:
                os.environ.pop("ZUBOT_TOKEN_HELPER", None)
            else:
                os.environ["ZUBOT_TOKEN_HELPER"] = old_helper
        self.last_rc = rc
        self.last_out = out.getvalue()
        self.last_err = err.getvalue()
        return rc

    # --- actions -------------------------------------------------------
    def apply(self, action, fault=None):
        action = list(action)
        kind = action[0]
        before = self.model_state()
        before_labels = self.snapshot_labels_state()
        if kind == "noop_fault":
            self.faults += 1
            return
        if kind.startswith("oob_"):
            self._apply_oob(action)
        elif kind.startswith("board_"):
            self._apply_board(action)
            if self.snapshot_labels_state() != before_labels:
                self.rule_violations.append(("board-touched-labels", action))
        else:
            self._apply_wrapper(action, fault)
            if self.last_rc in (1, 2, 3, 5):
                after_labels = self.snapshot_labels_state()
                if after_labels != before_labels or self.model_state()[3] != before[3]:
                    self.violations.append(("refusal-changed-state", action, self.last_rc, before, self.model_state()))
        self.steps.append((action, fault, self.model_state()))

    def _apply_wrapper(self, action, fault):
        kind = action[0]
        target = action[1] if len(action) > 1 else None
        argv = ["--repo", REPO]
        if kind == "create":
            if self.main_issue() is not None:
                self.last_rc = 0
                return
            argv += ["issue", "create", "--title", "T", "--body", "body", "--state", target]
            if len(action) > 2 and action[2]:
                argv += ["--label", "bug"]
        elif kind == "status_set":
            argv += ["issue", "status", "set", "1", target]
        elif kind == "claim":
            argv += ["issue", "claim", "1"]
        elif kind == "release":
            argv += ["issue", "release", "1", "--to", target]
        elif kind == "normalize":
            argv += ["issue", "status", "normalize", "1"]
        elif kind == "normalize_state":
            argv += ["issue", "status", "normalize", "1", "--state", target]
        elif kind == "close":
            argv += ["issue", "close", "1"]
            if target:
                argv += ["--not-planned"]
        elif kind == "closeout_resolved":
            argv += ["issue", "closeout", "1", "--pr", "7", "--merge-commit", SHA, "--resolved"]
        elif kind == "closeout_partial":
            argv += ["issue", "closeout", "1", "--pr", "7", "--merge-commit", SHA, "--partial"]
        elif kind == "open":
            argv += ["issue", "open", "1", "--state", target]
        elif kind == "approvals_release":
            argv += ["issue", "approvals", "sync", "--parent", "99"]
        else:
            raise ValueError(f"unknown action {action}")
        self.fault = fault
        self.fault_target = None
        self.active_path = ""
        try:
            self.run_wrapper(argv)
        finally:
            self.fault = None
            self.fault_target = None

    def _apply_oob(self, action):
        kind = action[0]
        if kind == "oob_template_create":
            if self.main_issue() is None:
                labels = make_labels(action[1], bool(action[2]))
                self.issues[1] = {
                    "number": 1, "state": "OPEN", "stateReason": None, "title": "T", "body": "",
                    "labels": labels, "assignees": [], "parent": None,
                    "blockedBy": {"nodes": []}, "blocking": {"nodes": []}, "comments": [],
                }
            return
        issue = self.main_issue()
        if issue is None:
            return
        ns_present = bool(gh_agent.nonstate_labels(issue.get("labels", [])))
        if kind == "oob_labels":
            issue["labels"] = make_labels(action[1], ns_present)
        elif kind == "oob_ns":
            issue["labels"] = mask_names(mask_of(issue["labels"])) + (["bug"] if action[1] else [])
        elif kind == "oob_close":
            if str(issue.get("state", "OPEN")).upper() == "OPEN":
                issue["state"] = "CLOSED"
                issue["stateReason"] = "NOT_PLANNED" if action[1] else "COMPLETED"
        elif kind == "oob_reopen":
            if str(issue.get("state", "OPEN")).upper() == "CLOSED":
                issue["state"] = "OPEN"
                issue["stateReason"] = None
        elif kind == "oob_edit_nonstate":
            labels = gh_agent.nonstate_labels(issue["labels"])
            issue["labels"] = mask_names(mask_of(issue["labels"])) + ([] if labels else ["bug"])
        else:
            raise ValueError(f"unknown oob action {action}")

    def _apply_board(self, action):
        kind = action[0]
        state = self.model_state()
        issue, mask, ns, task = state
        if kind == "board_dispatch":
            actor_owner = bool(action[1])
            mode = "prechange" if self.plant_bug == "old_board" else "current"
            _out, _code, nxt = board_dispatch(state, actor_owner, mode)
            new_task = nxt[3]
            if issue == ISSUE_OPEN and mask == BIT["in-progress"] and task in ACTIVE and new_task not in ACTIVE:
                self.rule_violations.append(("board-in-progress-cancelled", state, nxt))
            if issue == ISSUE_OPEN and mask == BIT["ready-for-agent"] and task in ACTIVE and new_task != task:
                self.rule_violations.append(("board-ready-active-changed", state, nxt))
            if issue == ISSUE_OPEN and popcount(mask) != 1 and new_task != task:
                self.rule_violations.append(("board-invalid-labels-changed", state, nxt))
            if issue == ISSUE_CLOSED_COMPLETED and task in CLAIMED and new_task != task:
                self.rule_violations.append(("board-completed-claimed-changed", state, nxt))
            if issue == ISSUE_CLOSED_NOT_PLANNED and new_task in ACTIVE:
                self.rule_violations.append(("board-not-planned-active", state, nxt))
            self.board_task = new_task
        elif kind == "board_claim":
            agent = int(action[1])
            if self.board_task == TASK_OPEN:
                self.board_task = TASK_CLAIMED_A if agent == 0 else TASK_CLAIMED_B
        elif kind in ("board_release", "board_timeout"):
            if self.board_task in CLAIMED:
                self.board_task = TASK_OPEN
        elif kind == "board_complete":
            if self.board_task in CLAIMED:
                self.board_task = TASK_COMPLETED
        else:
            raise ValueError(f"unknown board action {action}")

    # --- invariants ----------------------------------------------------
    def check(self, mode="current"):
        failures = []
        if self.invariant_violations:
            failures.append(("I1/I2", self.invariant_violations[0]))
        if self.violations:
            failures.append(("refusal-safety", self.violations[0]))
        if self.rule_violations:
            failures.append(("board-rule", self.rule_violations[0]))
        state = self.model_state()
        # labels domain: only canonical names or declared non-state labels
        issue = self.main_issue()
        if issue is not None:
            allowed = set(STATUS) | {"bug", "scope:x"}
            extra = [name for name in issue.get("labels", []) if name not in allowed]
            if extra:
                failures.append(("labels-domain", extra))
        ok, steps = repairable(state, mode)
        if not ok:
            failures.append(("repair", state, steps))
        return failures


# ---------------------------------------------------------------------------
# Seeded event sequences, shrinking and replay
# ---------------------------------------------------------------------------

WRAPPER_KINDS = (
    "create", "status_set", "claim", "release", "normalize", "normalize_state",
    "close", "closeout_resolved", "closeout_partial", "open", "approvals_release",
)
OOB_KINDS = (
    "oob_labels", "oob_ns", "oob_close", "oob_reopen", "oob_edit_nonstate", "oob_template_create",
)
BOARD_KINDS = ("board_dispatch", "board_claim", "board_release", "board_timeout", "board_complete")


def choose_action(rng, state, focus=None):
    issue_state = state[0]
    if focus == "old_board":
        if issue_state == ISSUE_NEW:
            return ("create", "ready-for-agent", 0)
        if state[3] == TASK_ABSENT:
            return ("board_dispatch", True)
        if state[3] == TASK_OPEN:
            return ("board_claim", 0)
        if state[3] in CLAIMED:
            if state[1] == BIT["ready-for-agent"]:
                return ("claim",)
            return ("board_dispatch", True)
        return ("status_set", "ready-for-agent")
    if focus == "broken_normalize":
        if issue_state == ISSUE_NEW:
            return ("create", "planned", 0)
        if issue_state == ISSUE_OPEN and state[1] != 0:
            return ("oob_close", False)
        if issue_state in CLOSED and state[1] != 0:
            return ("normalize",)
        return rng.choice([("oob_labels", rng.randint(1, 255)), ("normalize",), ("status_set", "planned")])
    if issue_state == ISSUE_NEW:
        r = rng.random()
        if r < 0.7:
            target = "ready-for-agent" if r < 0.35 else rng.choice(CREATE)
            return ("create", target, rng.randint(0, 1))
        return ("oob_template_create", rng.randint(0, 255), rng.randint(0, 1))
    r = rng.random()
    if r < 0.36:
        return rng.choice([
            ("status_set", rng.choice(STATUS)),
            ("claim",),
            ("release", rng.choice(STATUS)),
            ("normalize",),
            ("normalize_state", rng.choice(STATUS)),
            ("close", rng.choice([False, True])),
            ("closeout_resolved",),
            ("closeout_partial",),
            ("open", rng.choice(STATUS)),
            ("approvals_release",),
        ])
    if r < 0.55:
        return ("oob_labels", rng.randint(0, 255))
    if r < 0.65:
        return rng.choice([
            ("oob_ns", 0), ("oob_ns", 1), ("oob_close", False), ("oob_close", True),
            ("oob_reopen",), ("oob_edit_nonstate",),
        ])
    if r < 0.70:
        return rng.choice([
            ("board_claim", 0), ("board_claim", 1), ("board_release",),
            ("board_complete",), ("board_timeout",),
            ("board_dispatch", False), ("board_dispatch", True),
        ])
    if r < 0.92:
        return rng.choice([
            ("claim",), ("status_set", rng.choice(CREATE)),
            ("status_set", "ready-for-agent"), ("status_set", "needs-triage"),
            ("release", rng.choice(RELEASE_TARGETS)),
            ("normalize",), ("normalize_state", rng.choice(STATUS)),
            ("close", rng.choice([False, True])),
            ("open", rng.choice(CREATE)),
            ("board_dispatch", True), ("board_dispatch", True),
            ("board_dispatch", False),
            ("board_claim", 0), ("board_claim", 1),
        ])
    return ("closeout_resolved",)


def _action_is_wrapper(action):
    return action[0] in WRAPPER_KINDS


def _broken_normalize_plan(issue_state, labels, target=None):
    if target is None and issue_state == "closed" and gh_agent.status_labels_in(labels):
        return {"outcome": "noop", "labels_after": gh_agent.label_names(labels), "state_after": "closed"}
    return _ORIGINAL_NORMALIZE_PLAN(issue_state, labels, target)


_ORIGINAL_NORMALIZE_PLAN = gh_agent.normalize_plan


class _PatchContext:
    def __init__(self, plant_bug):
        self.plant_bug = plant_bug

    def __enter__(self):
        gh_agent.normalize_plan = (
            _broken_normalize_plan if self.plant_bug == "broken_normalize" else _ORIGINAL_NORMALIZE_PLAN
        )

    def __exit__(self, *exc):
        gh_agent.normalize_plan = _ORIGINAL_NORMALIZE_PLAN
        return False


def run_sequence(seed, steps, plant_bug=None, actions=None):
    rng = random.Random(seed)
    host = FakeGhHost(plant_bug)
    recorded = []
    with _PatchContext(plant_bug):
        for index in range(steps):
            if actions is not None:
                if index >= len(actions):
                    break
                action, fault = actions[index]
                action = tuple(action)
            else:
                action = choose_action(rng, host.model_state(), focus=plant_bug)
                fault = None
                if _action_is_wrapper(action):
                    r = rng.random()
                    if r < 0.06:
                        fault = "fail_before"
                    elif r < 0.10:
                        fault = "applied_error"
                recorded.append([list(action), fault])
            host.apply(action, fault)
            failures = host.check()
            if failures:
                if actions is not None:
                    recorded.append([list(action), fault])
                return False, recorded, failures, host
    return True, recorded, [], host


def _host_from_trace(plant_bug, actions):
    host = FakeGhHost(plant_bug)
    with _PatchContext(plant_bug):
        for idx, (action, fault) in enumerate(actions):
            host.apply(tuple(action), fault)
            failures = host.check()
            if failures:
                return False, failures, host, idx
    return True, [], host, None


def shrink_failure(trace_bug, actions):
    actions = [[list(action), fault] for action, fault in actions]
    changed = True
    failures = []
    while changed:
        changed = False
        for index in range(len(actions)):
            candidate = actions[:index] + actions[index + 1:]
            ok, candidate_failures, _host, _at = _host_from_trace(trace_bug, candidate)
            if not ok:
                actions = candidate
                failures = candidate_failures
                changed = True
                break
    return actions, failures


def encode_trace(plant_bug, actions):
    payload = {"v": 1, "bug": plant_bug, "actions": actions}
    raw = json.dumps(payload, separators=(",", ":"), sort_keys=True).encode()
    return "ghm1_" + base64.urlsafe_b64encode(raw).decode().rstrip("=")


def decode_trace(token):
    if not token.startswith("ghm1_"):
        raise ValueError("replay token must start with ghm1_")
    raw = token[5:]
    raw += "=" * ((4 - len(raw) % 4) % 4)
    payload = json.loads(base64.urlsafe_b64decode(raw).decode())
    if payload.get("v") != 1:
        raise ValueError("unsupported replay token version")
    return payload.get("bug"), payload.get("actions", [])


def format_failures(failures):
    return "; ".join(str(item) for item in failures[:3])


def check_pr_merge_cleanup():
    bad = []
    merge_sha = "c" * 40

    def new_host(closing=None, issue_labels=("planned", "bug"), child=False, body="", merged_by="zubot-jr[bot]", pr_author="FAZuH"):
        host = FakeGhHost()
        host.prs[7] = {
            "number": 7,
            "state": "OPEN",
            "isDraft": False,
            "mergeable": "MERGEABLE",
            "headRefOid": SHA,
            "headRefName": "feat/x",
            "isCrossRepository": False,
            "statusCheckRollup": [{"name": "Tests", "status": "COMPLETED", "conclusion": "SUCCESS"}],
            "labels": [],
            "closingIssuesReferences": list(closing or []),
        }
        host.pr_reviews[7] = [{
            "state": "APPROVED",
            "commit_id": SHA,
            "user": {"id": gh_agent.REVIEWER_ID},
        }]
        host.pr_suites = []
        host.merge_sha = merge_sha
        host.merged_by_login = merged_by
        host.pr_author_login = pr_author
        if closing:
            host.issues[9] = {
                "number": 9, "state": "CLOSED", "stateReason": "COMPLETED",
                "title": "Linked", "body": body, "labels": list(issue_labels),
                "assignees": [], "parent": None,
                "blockedBy": {"nodes": []},
                "blocking": {"nodes": [{"number": 10}]} if child else {"nodes": []},
                "comments": [],
            }
        if child:
            host.issues[10] = {
                "number": 10, "state": "OPEN", "stateReason": None,
                "title": "Child", "body": "", "labels": ["needs-triage", "bug"],
                "assignees": [], "parent": {"number": 9},
                "blockedBy": {"nodes": []}, "blocking": {"nodes": []}, "comments": [],
            }
        return host

    # Closed linked issue loses its status label; branch deleted; merge token only in env.
    host = new_host(closing=[{"number": 9, "repository": {"nameWithOwner": REPO}}])
    with _PatchContext(None):
        rc = host.run_wrapper(["--repo", REPO, "--json", "pr", "merge", "7"])
    payload = json.loads(host.last_out)
    if (rc != 0
            or host.issues[9]["labels"] != ["bug"]
            or payload.get("data", {}).get("cleaned_issues") != [9]):
        bad.append(("cleanup", rc, host.issues[9]["labels"], payload))
    if host.deleted_ref != "repos/o/r/git/refs/heads/feat/x":
        bad.append(("branch", host.deleted_ref))
    merge_calls = [call for call in host.calls if "repos/o/r/pulls/7/merge" in call]
    if len(merge_calls) != 1 or not host.merge_env or host.merge_env.get("GH_TOKEN") != WRAPPER_ZUBOT_TOKEN:
        bad.append(("merge-token", len(merge_calls), host.merge_env))
    if any(WRAPPER_ZUBOT_TOKEN in " ".join(call) for call in host.calls):
        bad.append(("token-argv", host.calls))
    if host.invariant_violations:
        bad.append(("cleanup-invariants", host.invariant_violations[-1]))

    # Approved unblocked child moves to ready-for-agent with nonstate labels first.
    host = new_host(
        closing=[{"number": 9}],
        child=True,
        body="Approved: #10\n",
    )
    with _PatchContext(None):
        rc = host.run_wrapper(["--repo", REPO, "--json", "pr", "merge", "7"])
    payload = json.loads(host.last_out)
    if (rc != 0
            or host.issues[10]["labels"] != ["bug", "ready-for-agent"]
            or payload.get("data", {}).get("released_subissues") != [10]):
        bad.append(("child", rc, host.issues[10]["labels"], payload))
    if host.invariant_violations:
        bad.append(("child-invariants", host.invariant_violations[-1]))

    # Cleanup label write failure warns, merge still exits 0; normalize repairs.
    host = new_host(closing=[{"number": 9}])
    host.fault = "fail_before"
    host.fault_target = "labels"
    with _PatchContext(None):
        rc = host.run_wrapper(["--repo", REPO, "--json", "pr", "merge", "7"])
    payload = json.loads(host.last_out)
    if (rc != 0
            or host.issues[9]["labels"] != ["planned", "bug"]
            or not any("could not remove status labels" in text for text in payload.get("warnings", []))):
        bad.append(("cleanup-warning", rc, host.issues[9]["labels"], payload))
    host.fault = None
    host.fault_target = None
    with _PatchContext(None):
        rc = host.run_wrapper(["--repo", REPO, "--json", "issue", "status", "normalize", "9"])
    if rc != 0 or host.issues[9]["labels"] != ["bug"]:
        bad.append(("cleanup-normalize", rc, host.issues[9]["labels"]))

    # Merged-by mismatch exits 5, reports merged_sha, and skips cleanup and branch delete.
    host = new_host(closing=[{"number": 9}], merged_by="FAZuH", pr_author="zubot-jr[bot]")
    with _PatchContext(None):
        rc = host.run_wrapper(["--repo", REPO, "--json", "pr", "merge", "7"])
    payload = json.loads(host.last_out)
    if rc != 5 or payload.get("error", {}).get("code") != "author_mismatch":
        bad.append(("author", rc, payload))
    if payload.get("data", {}).get("merged_sha") != merge_sha:
        bad.append(("author-data", payload.get("data")))
    if host.issues[9]["labels"] != ["planned", "bug"] or host.deleted_ref is not None:
        bad.append(("author-side-effects", host.issues[9]["labels"], host.deleted_ref))

    return ("PR merge cleanup, child release, partial failure repair, merged-by check", not bad,
            f"{len(bad)} wrong: {bad[:3]}")


def check_directed_host():
    bad = []

    def new_host():
        host = FakeGhHost()
        host.issues[1] = {
            "number": 1, "state": "OPEN", "stateReason": None, "title": "T", "body": "",
            "labels": ["ready-for-agent", "bug"], "assignees": [], "parent": None,
            "blockedBy": {"nodes": []}, "blocking": {"nodes": []}, "comments": [],
        }
        return host

    # 1. readback mismatch exits 4, one write, observed labels reported, no retry.
    host = new_host()
    host.readback_after_write = {"labels": ["planned"]}
    with _PatchContext(None):
        rc = host.run_wrapper(["--repo", REPO, "--json", "issue", "status", "set", "1", "planned"])
    writes = [call for call in host.calls if "--method" in call and "PUT" in call]
    payload = json.loads(host.last_out)
    if rc != 4 or len(writes) != 1 or payload.get("error", {}).get("code") != "readback_mismatch":
        bad.append(("readback", rc, len(writes), payload))
    if host.check():
        bad.append(("readback-invariant", host.check()))

    # 2. wrong-author closeout marker refuses before close; correct marker partial keeps task.
    host = new_host()
    marker = f"Merged via #7 ({SHA})."
    host.issues[1]["comments"] = [{"id": 1, "body": marker, "user": {"login": "FAZuH", "type": "User"}}]
    with _PatchContext(None):
        rc = host.run_wrapper(["--repo", REPO, "--json", "issue", "closeout", "1", "--pr", "7", "--merge-commit", SHA, "--resolved"])
    if rc != 5 or host.main_issue()["state"] != "OPEN" or len(host.main_issue()["comments"]) != 1:
        bad.append(("wrong-author", rc, host.main_issue()["state"], len(host.main_issue()["comments"])))
    host = new_host()
    host.board_task = TASK_CLAIMED_A
    host.issues[1]["comments"] = [{"id": 1, "body": marker, "user": {"login": "zubot-jr[bot]", "type": "Bot"}}]
    with _PatchContext(None):
        rc = host.run_wrapper(["--repo", REPO, "--json", "issue", "closeout", "1", "--pr", "7", "--merge-commit", SHA, "--partial"])
    if rc != 0 or host.main_issue()["state"] != "OPEN" or host.board_task != TASK_CLAIMED_A:
        bad.append(("partial-closeout", rc, host.main_issue()["state"], host.board_task))
    if host.check():
        bad.append(("partial-invariant", host.check()))

    # 3. closeout comment succeeds, close fails before; retry skips marker and closes.
    host = new_host()
    host.issues[1]["body"] = "- [ ] task"
    host.fault = "fail_before"
    host.fault_target = "patch"
    with _PatchContext(None):
        rc = host.run_wrapper(["--repo", REPO, "--json", "issue", "closeout", "1", "--pr", "7", "--merge-commit", SHA, "--resolved"])
    if rc != 4 or host.main_issue()["state"] != "OPEN" or len(host.main_issue()["comments"]) != 1:
        bad.append(("closeout-partial-fail", rc, host.main_issue()["state"], len(host.main_issue()["comments"])))
    with _PatchContext(None):
        rc = host.run_wrapper(["--repo", REPO, "--json", "issue", "closeout", "1", "--pr", "7", "--merge-commit", SHA, "--resolved"])
    if rc != 0 or host.main_issue()["state"] != "CLOSED" or len(host.main_issue()["comments"]) != 1:
        bad.append(("closeout-retry", rc, host.main_issue()["state"], len(host.main_issue()["comments"])))
    if host.check():
        bad.append(("closeout-invariant", host.check()))

    # 4. close sweep partial failure leaves child needs-triage; approvals sync repairs.
    host = new_host()
    host.issues[1]["labels"] = ["ready-for-agent", "bug"]
    host.issues[1]["body"] = "Approved: #2"
    host.issues[1]["blocking"] = {"nodes": [{"number": 2, "state": "OPEN"}]}
    host.issues[2] = {
        "number": 2, "state": "OPEN", "stateReason": None, "title": "Child", "body": "",
        "labels": ["needs-triage", "bug"], "assignees": [],
        "parent": {"number": 1, "state": "OPEN"}, "blockedBy": {"nodes": []},
        "blocking": {"nodes": []}, "comments": [],
    }
    host.fail_child_write = True
    with _PatchContext(None):
        rc = host.run_wrapper(["--repo", REPO, "--json", "issue", "close", "1"])
    if rc != 0 or host.issues[2]["labels"] != ["needs-triage", "bug"]:
        bad.append(("sweep-fail", rc, host.issues[2]["labels"]))
    host.fail_child_write = False
    with _PatchContext(None):
        rc = host.run_wrapper(["--repo", REPO, "--json", "issue", "approvals", "sync", "--parent", "1"])
    if rc != 0 or "ready-for-agent" not in host.issues[2]["labels"]:
        bad.append(("sweep-repair", rc, host.issues[2]["labels"]))
    if host.invariant_violations:
        bad.append(("sweep-invariants", host.invariant_violations[-1]))

    # 4b. approvals sync requires candidate.parent to match --parent (repo and number).
    host = new_host()
    host.issues[1]["labels"] = ["planned"]
    host.issues[1]["body"] = "Approved: #2, #3, #4, #5"
    host.issues[2] = {
        "number": 2, "state": "OPEN", "stateReason": None, "title": "Child", "body": "",
        "labels": ["needs-triage", "bug"], "assignees": [],
        "parent": {"number": 1, "state": "OPEN"}, "blockedBy": {"nodes": []},
        "blocking": {"nodes": []}, "comments": [],
    }
    host.issues[3] = {
        "number": 3, "state": "OPEN", "stateReason": None, "title": "Stray", "body": "",
        "labels": ["needs-triage"], "assignees": [],
        "parent": None, "blockedBy": {"nodes": []},
        "blocking": {"nodes": []}, "comments": [],
    }
    host.issues[4] = {
        "number": 4, "state": "OPEN", "stateReason": None, "title": "Wrong parent", "body": "",
        "labels": ["needs-triage"], "assignees": [],
        "parent": {"number": 2, "state": "OPEN"}, "blockedBy": {"nodes": []},
        "blocking": {"nodes": []}, "comments": [],
    }
    host.issues[5] = {
        "number": 5, "state": "OPEN", "stateReason": None, "title": "Wrong repo", "body": "",
        "labels": ["needs-triage"], "assignees": [],
        "parent": {"number": 1, "url": "https://github.com/x/y/issues/1"},
        "blockedBy": {"nodes": []}, "blocking": {"nodes": []}, "comments": [],
    }
    with _PatchContext(None):
        rc = host.run_wrapper(["--repo", REPO, "--json", "issue", "approvals", "sync", "--parent", "1"])
    if rc != 0 or host.issues[2]["labels"] != ["ready-for-agent", "bug"]:
        bad.append(("approvals-parent-match", rc, host.issues[2]["labels"]))
    for number in (3, 4, 5):
        if host.issues[number]["labels"] != ["needs-triage"]:
            bad.append(("approvals-parent-skip", number, host.issues[number]["labels"]))
    if host.invariant_violations:
        bad.append(("approvals-parent-invariants", host.invariant_violations[-1]))

    # 5. concurrent rounds over the real wrapper: stale write, claim/claim, claim/release.
    # stale label write: interleaved canonical label change before claim write is last-write-wins.
    host = new_host()
    def interleave_labels():
        host.issues[1]["labels"] = ["planned", "bug"]
    host.interleave = interleave_labels
    with _PatchContext(None):
        rc = host.run_wrapper(["--repo", REPO, "--json", "issue", "claim", "1"])
    if rc != 0 or mask_of(host.issues[1]["labels"]) != BIT["in-progress"] or host.check():
        bad.append(("stale-label", rc, host.issues[1]["labels"], host.check()))
    # two-agent claim/claim: nested claim reads ready-for-agent before outer writes; board has one claimant.
    host = new_host()
    host.board_task = TASK_CLAIMED_A
    host.issues[1]["labels"] = ["ready-for-agent", "bug"]
    nested = {"rc": None}
    def interleave_claim():
        with _PatchContext(None):
            nested["rc"] = host.run_wrapper(["--repo", REPO, "--json", "issue", "claim", "1"])
    host.interleave = interleave_claim
    with _PatchContext(None):
        rc = host.run_wrapper(["--repo", REPO, "--json", "issue", "claim", "1"])
    if rc != 0 or nested["rc"] != 0 or mask_of(host.issues[1]["labels"]) != BIT["in-progress"]:
        bad.append(("claim-claim", rc, nested["rc"], host.issues[1]["labels"]))
    if host.board_task not in CLAIMED or host.check():
        bad.append(("claim-task", host.board_task, host.check()))
    # claim/release race: release reads ready-for-agent and refuses; claim completes.
    host = new_host()
    host.board_task = TASK_CLAIMED_A
    nested2 = {"rc": None}
    def interleave_release():
        with _PatchContext(None):
            nested2["rc"] = host.run_wrapper(["--repo", REPO, "--json", "issue", "release", "1", "--to", "ready-for-human"])
    host.interleave = interleave_release
    with _PatchContext(None):
        rc = host.run_wrapper(["--repo", REPO, "--json", "issue", "claim", "1"])
    if rc != 0 or nested2["rc"] != 1 or mask_of(host.issues[1]["labels"]) != BIT["in-progress"]:
        bad.append(("claim-release", rc, nested2["rc"], host.issues[1]["labels"]))
    if host.check():
        bad.append(("claim-release-invariant", host.check()))
    # release/claim race: nested claim sees in-progress and noops; release writes ready-for-agent; repairable.
    host = new_host()
    host.issues[1]["labels"] = ["in-progress", "bug"]
    host.board_task = TASK_CLAIMED_A
    nested3 = {"rc": None}
    def interleave_nested_claim():
        with _PatchContext(None):
            nested3["rc"] = host.run_wrapper(["--repo", REPO, "--json", "issue", "claim", "1"])
    host.interleave = interleave_nested_claim
    with _PatchContext(None):
        rc = host.run_wrapper(["--repo", REPO, "--json", "issue", "release", "1", "--to", "ready-for-agent"])
    if rc != 0 or nested3["rc"] != 0 or mask_of(host.issues[1]["labels"]) != BIT["ready-for-agent"]:
        bad.append(("release-claim", rc, nested3["rc"], host.issues[1]["labels"]))
    if host.check():
        bad.append(("release-claim-invariant", host.check()))

    return ("directed real-wrapper checks: readback, closeout, sweep, concurrency races", not bad,
            f"{len(bad)} wrong: {bad[:3]}")


def run_checks(runs=200, steps=40, seed=1):
    checks = [
        check_validate_exactness(),
        check_status_set_plans(),
        check_claim_plans(),
        check_release_plans(),
        check_normalize_plans(),
        check_create_open_plans(),
        check_transition_table(),
        check_board_dispatch_rules(),
        check_concurrent_label_writes(),
        check_board_event_ordering(),
        check_pr_marker_plans(),
        check_pr_merge_cleanup(),
        check_directed_host(),
    ]
    failed_runs = 0
    total_steps = 0
    total_faults = 0
    first_failure = None
    for i in range(runs):
        run_seed = seed + i
        ok, actions, failures, host = run_sequence(run_seed, steps)
        total_steps += len(actions)
        total_faults += host.faults
        if not ok:
            failed_runs += 1
            if first_failure is None:
                _shrunk, shrunk_failures = shrink_failure(None, actions)
                first_failure = (run_seed, actions, failures, shrunk_failures)
    checks.append((
        "seeded event-sequence model over real wrapper with faults",
        failed_runs == 0,
        f"{runs - failed_runs}/{runs} runs, {total_steps} steps, {total_faults} seeded faults, seed range {seed}..{seed + runs - 1}"
        + (f"; first failure seed={first_failure[0]}: {format_failures(first_failure[2])}" if first_failure else ""),
    ))
    return checks


def run_plant_bug(bug, seed, steps):
    ok, actions, failures, host = run_sequence(seed, steps, plant_bug=bug)
    if ok:
        print(f"PASS planted bug NOT caught: bug={bug} seed={seed} steps={steps} steps_run={len(actions)} faults={host.faults}")
        return 0
    shrunk, shrunk_failures = shrink_failure(bug, actions)
    token = encode_trace(bug, shrunk)
    print(f"FAIL planted bug caught: bug={bug} seed={seed} shrunk={len(shrunk)} steps: {format_failures(failures)}")
    for action, fault in shrunk:
        print(f"  {action} fault={fault}")
    print(f"replay: {token}")
    return 1


def run_replay(token):
    bug, actions = decode_trace(token)
    ok, failures, host, at = _host_from_trace(bug, actions)
    print(f"replay bug={bug or 'none'} steps={len(actions)} faults={host.faults} ok={ok}")
    if not ok:
        print(f"first failure at step {at}: {format_failures(failures)}")
        print(f"  {actions[at][0]} fault={actions[at][1]}")
        return 1
    return 0


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--runs", type=int, default=200)
    parser.add_argument("--steps", type=int, default=40)
    parser.add_argument("--seed", type=int, default=1)
    parser.add_argument("--plant-bug", choices=("old_board", "broken_normalize"), default=None)
    parser.add_argument("--replay", default=None)
    args = parser.parse_args(argv)
    if args.replay:
        return run_replay(args.replay)
    if args.plant_bug:
        return run_plant_bug(args.plant_bug, args.seed, args.steps)
    checks = run_checks(args.runs, args.steps, args.seed)
    failed = 0
    for name, ok, detail in checks:
        status = "PASS" if ok else "FAIL"
        if not ok:
            failed += 1
        print(f"{status} {name}: {detail}")
    print(f"{len(checks) - failed} passed, {failed} failed, {len(checks)} checks")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
