/** The arrival mark's clock. A work that lands in a column as a
 *  consequence of a click ELSEWHERE — a followed connection, a search
 *  hit — changes a place the reader's eye wasn't. The mark answers
 *  "where did it land" for as long as it takes the eye to get there;
 *  then it must retire, or an old mark lies about being new.
 *
 *  Pure arithmetic, so the timing is a contract: the sweeper wakes at
 *  the earliest expiry and never idles. */

/** When the sweeper must next wake, in ms from `now`: the delay to
 *  the earliest expiry, 0 when something has already expired (a
 *  stale mark cannot wait for fresher ones), null when nothing is
 *  marked at all. */
export function nextSweepDelay(expiries: number[], now: number): number | null {
  if (expiries.length === 0) return null;
  let earliest = Infinity;
  for (const exp of expiries) {
    if (exp <= now) return 0;
    if (exp < earliest) earliest = exp;
  }
  return earliest - now;
}
