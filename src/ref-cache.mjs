/**
 * The manager's window-reference cache: one reference object per id, held *weakly*. While anything holds a
 * reference, `get(id)` returns that same object (the identity guarantee); once nothing does, the entry is
 * collected, so ids that were only ever referenced transiently do not accumulate for the life of the manager.
 * Internal: not an export of the package.
 */
export const createRefCache = (build) => {
  const entries = new Map();
  const registry = new FinalizationRegistry((id) => {
    if (entries.get(id)?.deref() === undefined) entries.delete(id);
  });
  return {
    get(id) {
      let ref = entries.get(id)?.deref();
      if (ref === undefined) {
        ref = build(id);
        entries.set(id, new WeakRef(ref));
        registry.register(ref, id);
      }
      return ref;
    },
    /** How many ids have an entry (live or not yet swept); for tests. */
    get size() {
      return entries.size;
    },
  };
};
