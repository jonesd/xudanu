# The trust fabric: permissions, vouching, and computed reputation

Status: guide (canonical) · Date: 2026-12-08

*Identity is a document. Trust is spatial. Reputation is computed from vouches — never asserted.*

---

Most systems bolt a policy engine beside the content. Xudanu weaves
trust into the addressing fabric, inheriting the design Udanax Gold
worked out in the 1990s: identity is itself a document, trust
assertions are anchored to regions of content, and reputation is
something the system *computes* from visible vouches.

Three primitives make up the fabric:

- **Capability** — clubs decide who can read, edit, or see history
- **Vouching** — identities sponsor works and endorse links; machines
  certify structure; federation counts the vouches
- **Attribution** — every action lands in per-span provenance and the
  chained audit log

This guide tells the composed story. The authentication mechanics
(how logins, credentials, sessions, and the lock hierarchy work) are
covered in [Identity &amp; Authentication](identity-auth.html); the
operation matrix for reaching a server is in the
[Access Guide](access-guide.html).

## 1. A club is a work

Your identity — a *club* in the Gold vocabulary — carries an edition,
revisions, and provenance, exactly like any document. It can be
described, linked to, cited. "Everything is content" applied to *who
you are*.

A few properties matter more than the mechanics:

- **Credentials are a password (Argon2id) or an Ed25519 public key.**
  A machine identity can simply *be* a keypair — an agent does not
  need to impersonate a human account.
- **Every work carries three permission clubs**: `read_club`,
  `edit_club`, `history_club`. Even revision history is separately
  scoped — you can let someone read a work's current state without
  its past.
- **A session's authority is the set of clubs it logged into.**
  `has_authority(club)` is the single predicate behind every gate.
  Four system clubs exist at boot (`public`, `admin`, `access`,
  `empty`); the public club is why anonymous reading works on the
  public servers.

The read check is a short, honest chain: the edit-lock holder always
reads; the public club admits everyone; a session with authority in
the work's read club reads; edit permission implies read. Nothing
agent-specific, nothing hidden — which is why
[the MCP guide](mcp-guide.html) can scope an agent by giving its
session a club containing exactly the works it should see,
enforced server-side with no way around it from the client.

## 2. Vouching — live today

The reputation half of the fabric is running, and it is made of
things you can point at:

- **Sponsorship** (`WorkSponsor`): a club vouches for a work —
  public, persisted, queryable. The design in five words: *sponsors
  are public reputation, not secret.*
- **Link endorsement** (`LinkEndorse`): Author / Vouch / Type —
  one vouch per club, durable and replayed on restore. Links carry
  their own standing.
- **Machine certification**: a system wrapper club certifies content
  *structure* — an endorsement meaning "this edition genuinely
  satisfies the Text/Set/Path/HyperLink shape," checked by machine,
  not asserted by a human.
- **Set algebra**: endorsements form sets with union, intersect,
  difference, and subset filters — trust assertions compose.
- **Federation counts vouches**: a peer server only counts as
  trustworthy with `min_endorsements = 2`, and endorsement counts
  surface in provenance output. That is computed reputation,
  already running between servers.

## 3. Gold's full design, and the dormant part

The original design went further, and the details are preserved in
[FR-157](dev/FR-157-endorsement-trust-fabric.md):

1. **Endorsements are spatial** — the unit is a *region of content*,
   not an object. A trust assertion is anchored to a place.
2. **The pair is (who, what)** — the endorser's identity region and
   the endorsed region are two axes of one structure.
3. **Cross-space vouching** — a region in one ID space vouches for a
   region in another: literally "these source spans are faithfully
   rendered by those rendition spans." A transclusion-fidelity
   certificate.
4. **Existence is not visibility** — endorsements have a
   permission-gated view.
5. **Finiteness is enforced** — only bounded, finite content can be
   endorsed.

**Dormant today:** humans endorsing *content regions* — links have
endorsement, content does not, and the visibility layer has no port.
The decided forward path starts with human renditions and
translations (a translation endorsement *is* the cross-space pair)
and generalizes from there.

## 4. Why there is no bad-actor score

Notice what the fabric does not have: anywhere for the server to
opaquely score a client. That is a design stance, not a gap.

A learner and a vandal are often indistinguishable *in behavior* —
trial and error, junk works, things broken then fixed — and the
public sandbox exists precisely to be written to by people learning.
Intent is not observable, and intent classification punishes the
primary intended use. So the system bounds *consequence* and records
*evidence* instead:

- **Clubs and rate limits bound what any session can do** —
  capability, not judgment.
- **Attribution makes every action permanent and attributable** —
  machine-authored writes are stamped as such in the provenance
  chain.
- **Vouches are visible and citable** — "who vouches for this?" is
  always a question with an answer you can link to, not a number a
  black box emitted.

The security findings known in this layer are tracked openly in the
[club &amp; identity adversarial review](club-identity-adversarial-review.md).

## 5. The agent era

This 1990s model turns out to be what agents needed:

- **Least privilege by construction** — an agent's session rides the
  same dispatcher as every human; scoping is giving it a club, and
  enforcement never depends on client cooperation.
- **Machine identities are first-class** — a keypair is a credential,
  no human account to borrow.
- **Every agent write is distinguishable forever** — LLM-authored
  revisions are signed as such, with optional self-declaration whose
  mismatch is recorded.

### Could agents endorse each other?

In Gold, endorsement was spatial — *region vouches for region* — and
since a user's identity occupied a region like any content, one user
endorsing another was the special case where the endorsed region is
that identity's territory. One mechanism; no separate peer-
endorsement op. The same generality answers the agent question:
agents have identities (clubs), so the primitive covers them without
modification — the design work is in the trust *computation*, not the
ops:

- **The LLM-authored stamp extends to vouches.** A vouch cast by an
  agent is permanently distinguishable from a human's — not excluded,
  but countable as its own evidence class.
- **Sybil resistance is the real problem.** Keypairs are free; an
  attacker mints a thousand agent identities and has them vouch for
  each other. Computed reputation must weight by the vouch-*er*'s
  accumulated trust, never count heads — `min_endorsements = 2` is
  this discipline in miniature.
- **The bootstrap is operator-sponsors-agent** — the strongest
  endorsement an agent can receive is sponsorship by an established
  human identity: "this agent is mine, I answer for it." Agent-to-
  agent vouches then accumulate inside that human-anchored web, a
  machine reputation layer whose edges have value only transitively,
  through their anchors.

Trust a human by what they vouch for; trust an agent by what its
club contains and what its writes say about their author. The
system never needs to read minds.
