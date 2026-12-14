/**
 * Command handlers are plain functions keyed by command type. `defineHandlers` is the identity at runtime (it only
 * checks the shape); it exists so a group of handlers can be written once, typed against the commands it handles
 * (`defineHandlers<Ping>({ "my/ping": ... })`), and composed with object spread. Nothing here knows about any
 * constraint solver: Constrain, or anything else, registers through the same maps.
 */

/**
 * @template T
 * @param {T} handlers an object whose own values are handler functions `(state, command) => ({ state, events?, effects? })`
 * @returns {T} the same object
 */
export const defineHandlers = (handlers) => {
  if (handlers === null || typeof handlers !== "object" || Array.isArray(handlers)) {
    throw new TypeError("defineHandlers(handlers) takes an object keyed by command type.");
  }
  for (const [type, handler] of Object.entries(handlers)) {
    if (typeof handler !== "function") throw new TypeError(`defineHandlers: the handler for "${type}" must be a function.`);
  }
  return handlers;
};
