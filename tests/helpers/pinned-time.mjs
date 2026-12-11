// Only used by isolated tests. Keep the real production TOTP verifier unchanged.
export async function withPinnedTime(timestamp, work) {
  const original = Date.now;
  Date.now = () => timestamp;
  try { return await work(); }
  finally { Date.now = original; }
}
