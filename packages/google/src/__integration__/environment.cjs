/**
 * Jest's node environment for live tests: the @google/genai SDK sends every
 * request through Node's global Undici dispatcher (to lift Undici's 300s
 * timeouts), which lives on the real global object, not jest's sandbox one.
 * This copies it in so real HTTP works under jest.
 */
const NodeEnvironment = require('jest-environment-node').TestEnvironment;

const DISPATCHER = Symbol.for('undici.globalDispatcher.1');

class LiveEnvironment extends NodeEnvironment {
  async setup() {
    await super.setup();
    // Node creates its dispatcher lazily
    new Headers();
    if (globalThis[DISPATCHER]) {
      this.global[DISPATCHER] = globalThis[DISPATCHER];
    }
  }
}

module.exports = LiveEnvironment;
