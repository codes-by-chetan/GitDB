# TASK-099: Write Query Security (NoSQL/ReDoS) & 512 MB Memory-Envelope Tests

- **Status:** Pending
- **User Story:** [US-029](./US-029-mongo-query-and-update-engine.md)
- **Phase:** Phase 9 — MongoDB Query, Update & Client SDK Parity
- **Blocked By:** `TASK-098`
- **Target Files:** `tests/security/query-security.test.ts`, `tests/performance/memory-envelope.test.ts`

---

## Objective
Prove that the Mongo query/update engine is immune to NoSQL operator injection, prototype pollution, catastrophic regex ReDoS, and unbounded heap amplification under the 512 MB profile.

## Detailed Implementation Steps
1. Add security test vectors in `tests/security/query-security.test.ts`:
   - Attempt `$where`, `$function`, `$accumulator`, nested `$ne: null` bypasses via raw HTTP JSON vs normalized inputs, `__proto__` inside `$set`, deep nested filters (> maxDepth), and known evil ReDoS regex patterns (`^(a+)+$`).
2. Add memory benchmark in `tests/performance/memory-envelope.test.ts` streaming filtered `find()` queries over thousands of docs under 512 MB `constrained` profile verifying bounded peak RSS and `Buffer` LRU retention.

## Test Plan
- All security vectors return `400`/`422` with zero eval/crash/hang (<50ms per evil regex test), and memory test stays cleanly inside 512 MB envelope limits.
