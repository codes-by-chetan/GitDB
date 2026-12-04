# TASK-095: Write Relations Integration Suite & Upgrade Express Notes Integration

- **Status:** Pending
- **User Story:** [US-028](./US-028-reverse-lookups-and-populate.md)
- **Phase:** Phase 8 — Relations, Referential Integrity & Bounded Hydration
- **Blocked By:** `TASK-093`, `TASK-094`
- **Target Files:** `examples/express/src/models/note.model.ts`, `examples/express/src/services/note.service.ts`, `tests/integration/relations.test.ts`

---

## Objective
Validate complete end-to-end relation constraints and `.populate()` hydration inside a dedicated test suite and `examples/express`.

## Detailed Implementation Steps
1. Create `tests/integration/relations.test.ts` testing:
   - Write-time dangling ref rejection (`422`)
   - `onDelete: 'restrict'` (`409`), `'setNull'`, and `'cascade'` across 3-level hierarchy
   - `findByRef` child listing & bounded `.populate({ path: 'ownerId', select: ['name', 'email'] })`
2. Update `examples/express` `noteSchema` to declare `ownerId: { type: String, required: true, ref: 'app_users', index: true, onDelete: 'cascade' }`, update `NoteService.listNotes` to use `findByRef` / indexed lookup + `.populate('ownerId', { select: ['name', 'email'] })`, and verify deleting a user cascades their notes cleanly in GitDB!

## Test Plan
- Run `tests/integration/relations.test.ts` and `tests/integration/example-express.test.ts` validating zero orphan notes after user deletion.
