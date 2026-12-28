// The engine may retry one visible gesture with a new call id, including
// while the first OneBot call is in flight. Share only within this event.
// A failed receipt never becomes evidence. Random games are separate plays.
const effects = new WeakMap();

export async function performQqGestureOnce(event, key, perform) {
  const receipts = effects.get(event) || new Map();
  effects.set(event, receipts);
  const previous = receipts.get(key);
  if (previous) {
    const result = await previous;
    return { ...result, reused: true };
  }
  const pending = Promise.resolve().then(perform);
  receipts.set(key, pending);
  let confirmed = false;
  try {
    const result = await pending;
    confirmed = result?.ok === true;
    return result;
  } finally {
    if (!confirmed) receipts.delete(key);
  }
}
