import { describe, expect, it } from "vitest";
import { nextSweepDelay } from "./fresh";

// The arrival mark's honesty depends on the sweeper waking at the
// EARLIEST expiry — never later (a stale mark lies about being new),
// never idly (nothing marked, nothing to wake for).

describe("nextSweepDelay — when the sweeper wakes", () => {
  it("nothing marked: never", () => {
    expect(nextSweepDelay([], 1000)).toBeNull();
  });

  it("one mark ahead: wake at its expiry", () => {
    expect(nextSweepDelay([4000], 1000)).toBe(3000);
  });

  it("several marks ahead: the earliest wins", () => {
    expect(nextSweepDelay([9000, 4000, 6000], 1000)).toBe(3000);
  });

  it("an expired mark demands the sweep now — it cannot wait for fresher ones", () => {
    expect(nextSweepDelay([9000, 1500], 2000)).toBe(0);
    // exactly now counts as expired: [now, later) is the fresh window
    expect(nextSweepDelay([2000], 2000)).toBe(0);
  });
});
