---
title: Testing Log Output
impact: MEDIUM
tags: logging, testing, ci, snapshot-testing
---

## Testing Log Output

**Impact: MEDIUM**

Unchecked wide-event schemas drift silently until alerts stop: dashboards/alerts/
correlation depend on exact names/types.

### Capture Logs in Memory During Tests

Never assert stdout; test via in-memory sink, assert structure. Node/pino:
`references/typescript.md` Testing.

```python
# Python/structlog: structlog.testing.LogCapture
import structlog
from structlog.testing import LogCapture

def test_checkout_logs_expected_fields():
    cap = LogCapture()
    structlog.configure(processors=[cap])
    run_checkout(...)
    assert cap.entries[0]["status_code"] == 200
    assert "user" in cap.entries[0]
```

```rust
// Rust/tracing: in-memory MakeWriter + per-test scoped subscriber
// See references/rust.md ("Testing") for the full recipe.
```

### Two Things Worth Testing

1. **Schema/snapshot:** compare captured shape to approved snapshot; dropped/renamed fields (e.g. `user.id` → `userId`) silently break dashboards. Treat as breaking API shape change.
2. **Redaction:** CI-scan captured output for patterns never unredacted (`Bearer `, `sk_live_`, secret prefixes, email regex). `rules/security.md` backstop catches only tested violations.

### When This Is Overkill

Churning fields without downstream consumer (dashboard/alert/service needing exact shape): snapshots generate noise, not regression catches. Start with redaction test; add snapshots once stable enough that breaks matter.
