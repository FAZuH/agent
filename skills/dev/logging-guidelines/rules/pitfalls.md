---
title: Common Pitfalls
impact: MEDIUM
tags: logging, anti-patterns, pitfalls
---

## Common Pitfalls

**Impact: MEDIUM**

### Pitfall 1: Too Many Log Lines Per Request

Multiple lines per request are noise and unqueryable.

**Incorrect**: 6 `console.log` lines per request (Inline Pattern anti-pattern, `references/typescript.md`).

**Correct**: a single wide event:

```json
{
  "method": "POST",
  "path": "/checkout",
  "user": { "id": "user_123", "email": "u@example.com" },
  "cart": { "item_count": 3, "total": 4599 },
  "payment": { "status": "succeeded", "order_id": "ord_123" },
  "status_code": 200,
  "duration_ms": 1247
}
```

### Pitfall 2: Not Designing for Unknown Unknowns

Traditional logging captures "known unknowns"; rich wide events cover
unpredicted production bugs ("unknown unknowns").

**Incorrect**: logging only anticipated issues (Inline Pattern anti-pattern, `references/typescript.md`):

- Bug: "Users on free trial can't see their articles"
- Logs say: "Article created successfully" ✓
- No visibility into affected users (free trial? all?), plans, or start time.

**Correct**: a wide event captures unanticipated fields:

```json
{
  "user": { "id": "user_456", "subscription": "free_trial", "trial_expiration": "2024-09-30" },
  "article": { "id": "article_123", "published": false }
}
```

Query: `WHERE article.published = false GROUP BY user.subscription` → 95% of unpublished articles are from trial users.

### Pitfall 3: Missing Request Correlation

Propagate request IDs across services to trace a request's journey.

**Incorrect:**

```jsonl
{ "message": "Order created", "order_id": "ord_123" }
{ "message": "Inventory reserved", "items": 3 }
```

Events cannot be connected.

**Correct:**

```jsonl
{ "request_id": "req_abc", "message": "Order created", "order_id": "ord_123" }
{ "request_id": "req_abc", "message": "Inventory reserved", "items": 3 }
```

`WHERE request_id = 'req_abc'` shows the full flow.
