# Docs

- [Codebase organisation design](2026-11-28-codebase-organization-design.md): stack, repo layout, module layout, open questions.
- [Infrastructure design](2026-12-05-infrastructure-design.md): persistence, HTTP plumbing, outbound clients, messaging, observability, OpenAPI and ADRs (one PR, four phases; Event service).
- [OpenAPI from Zod design](2026-12-07-openapi-design.md): route definitions in Zod generate the OpenAPI 3.1 document; `openapi/event-service.yaml` is committed and checked in CI.
- [Group 4 local integration walkthrough](integration/group4-local.md): run our subsystem against Group 4's Gateway and broker.
- [Integration blockers](integration/blockers.md): what our integration waits on, who unblocks it, where to apply the change.
- [Cross-group compose proposal](integration/cross-group-compose.md): rules for combining every group's compose block.
- [Group 4 handoff](integration/g4-handoff.md): base URL, endpoints, events and demo accounts for Group 4.
- [Demo script](demo.md): the final demo step by step, in the rubric's order, with `scripts/demo.sh`.
- [Architecture decision records](adr/README.md): decisions worth recording, with alternatives and consequences.
- The course spec (`G2_d1.pdf`) can be added to this folder.
