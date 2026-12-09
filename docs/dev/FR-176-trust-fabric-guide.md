# FR-176: The trust fabric — a user-facing guide

- **ID:** FR-176
- **Status:** Draft → shipped same day (2026-12-08). Documentation
  FR: no engine changes; the deliverable is `docs/trust-fabric.md`
  (auto-rendered to the docs site) plus an index card in the
  Identity & Security section.
- **Parent:** FR-157 (the endorsement trust fabric — research and
  decision record; this FR surfaces its live state and design as a
  user-facing story)
- **Lineage:** `identity-auth.html` (the auth mechanics — this guide
  links, not duplicates), `access-guide.html` (the operation matrix
  and write gates), FR-141 / FR-171 (agents ride the same dispatcher
  as every session), `club-identity-adversarial-review.md` (known
  findings in this layer), FR-155 (renditions — the forward path's
  first target per FR-157's decision)

## Problem

The trust fabric is live, load-bearing, and illegible as a whole.

- `identity-auth.html` thoroughly documents the **authentication
  mechanics** — clubs as permission units, credentials, the lock
  hierarchy, KeyMaster, sessions, hardening. But it carries **zero**
  mentions of endorsement and two of sponsorship: the *reputation*
  half of the fabric has no user-facing coverage anywhere.
- FR-157 is an internal research and decision record — the right
  document for the endorsement design, the Gold lineage, and the
  live/dormant port audit, but not an introduction.
- The MCP guide's §8 note covers agent scoping in one paragraph.
- The composed story — capability (clubs) + vouching (sponsorship,
  endorsement, machine certification) + attribution (provenance),
  and the stance "reputation is computed, never asserted" — exists
  nowhere user-facing, even though every piece is running.

An operator, agent host, or contributor meeting Xudanu cannot
discover how trust works without reading source.

## What ships

`docs/trust-fabric.md`, structured as:

1. The model in one paragraph — identity is a document, trust is
   spatial, reputation is computed from vouches
2. Clubs — condensed to the identity-as-work idea and the
   three-permission wiring (read/edit/history clubs), with the
   read-check chain; mechanics deferred to `identity-auth.html`
3. Vouching, live today — sponsorship (`WorkSponsor` 0x0310,
   "public reputation, not secret"), link endorsement
   (`LinkEndorse` 0x0710, Author/Vouch/Type, one vouch per club),
   machine certification (wrapper club `WRAPPER_CLUB_ID = 1`),
   endorsement set algebra, federation `min_endorsements = 2`,
   PROV `endorsement_count`
4. Gold's full design and the dormant part — spatial endorsements
   (`CrossRegion`), cross-space vouching, existence ≠ visibility,
   finiteness; dormant: humans endorsing content regions,
   `visibleEndorsements`; forward path: renditions first (FR-155)
5. Why there is no bad-actor score — the design stance (bounded
   consequence + permanent evidence, not intent classification)
6. Agents — the scoping recipe, machine identities as keypairs, and
   whether agents could endorse each other (the spatial primitive
   generalizes; the design work is sybil-resistant trust computation
   and operator-sponsorship bootstrapping, not new ops)

Plus one `hero-card` in `index.html`'s Identity & Security section.

## Verification

Every live/dormant claim cross-checked 2026-12-08 against code
(`src/server/club.rs`, `src/server/server.rs` `check_read_permission`,
`src/server/session.rs` `has_authority`, `src/edition/edition.rs`)
and FR-157's port audit table. Op codes and constants quoted from
that audit. The guide claims nothing running that is not.

## Claims (honest)

- Distinct from FR-157: user-facing guide vs internal decision
  record. Distinct from `identity-auth.html`: the trust story
  (reputation, endorsement, stance) vs auth mechanics. The overlap
  zone (clubs as permission units) is delegated by link, not
  restated.
- The "no bad-actor score" section is design stance, not shipped
  feature: it describes what the fabric *is* (capability + vouching
  + attribution) and deliberately does not add a behavioral
  reputation system.
