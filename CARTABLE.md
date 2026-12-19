# Cartable

Open **Cartable** from the activity rail. Items live in the existing SQLite database, shared by the renderer and agent. Queue phases are derived from each entity's domain state; FYI stays outside the action queue. Archiving preserves domain state. Updates require the last read revision.

The AI SDK tools `cartable_list`, `cartable_get`, and `cartable_save` are available in chat and agent mode without a project. Scheduled reasoning workflows inherit them. Imports use a stable source URL and external ID; importing an existing source without its current revision fails instead of duplicating or overwriting it. All writes record a user/agent audit event transactionally.

To test browser ingestion, select **Explore demo inbox**. Each record opens as readable raw information. **Simulate status change** changes that record in the current browser session. Ask the agent to read the portal and import it using Cartable tools, then simulate a change and ask it to sync again. The demo is public loopback content containing synthetic data; Cartable APIs require the existing bearer token.

**Connect a portal** saves an hourly task using the selected model and local timezone. Log in through the built-in browser beforehand. Saved jobs and run results are managed in **Scheduled**. The app and services must remain running. Local status changes never submit signatures or approvals to an organizational portal.

Validation: `cargo test --manifest-path backend/Cargo.toml`; `node scripts/cartable-e2e.mjs` (requires built debug backend and Chrome); the existing TypeScript checks. The integration test covers API authentication, duplicate imports, stale revisions, audit actors, UI creation and transitions, and clickable demo records. Real-model extraction and organization-specific login flows require a configured model and portal.
