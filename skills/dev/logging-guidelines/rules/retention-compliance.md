---
title: Retention and Compliance
impact: MEDIUM
tags: logging, retention, compliance, gdpr, audit
---

## Retention and Compliance

**Impact: MEDIUM**

Operational wide events and security/audit logs differ; never share a retention policy by default.

| | Operational wide events | Security/audit logs |
|---|---|---|
| Purpose | Debugging, performance | Compliance, security investigation |
| Typical retention | 14-30 days | 1-7 years, depending on framework |
| Sampling | Eligible (`rules/sampling.md`) | Not eligible: 100% retention |
| Storage | Standard object storage | Immutable/WORM storage |
| Sensitive fields | Hash/mask (`rules/security.md`) | Access-controlled, not stripped |

Auth attempts, privilege escalation, access-control changes → audit logs even
inside operational events. SOC 2 Type II and PCI DSS expect separate, longer
retention, partly (often 90 days) immediately queryable in "hot" storage.

### The GDPR Tension

GDPR minimization (Article 5(1)(c))/right to be forgotten vs
`rules/security.md` salted HMAC: regulators may consider hashes personal when
organization holds salt/key, as correlation requires.

Compliance policy, never unilateral code call. EU user data in logs → explicit
privacy-owner answer on hashed identifiers/deletion requests before treating
hashing as complete solution.
