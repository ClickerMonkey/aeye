/**
 * The browser entry (`@aeye/core` under the `browser` condition) exports
 * everything the main entry does except the Node-only `to.ts` helpers
 * (fs, path, stream): errors, schema delivery and the rest included.
 */
import * as main from '../index.js';
import * as browser from '../browser.js';
import * as nodeOnly from '../to.js';

describe('browser entry', () => {
  it('exports all of the main entry but the Node-only helpers', () => {
    const expected = Object.keys(main).filter((name) => !(name in nodeOnly)).sort();
    expect(Object.keys(browser).sort()).toEqual(expected);
  });

  it('includes the error classes and schema delivery', () => {
    expect(browser.SchemaRejectedError).toBe(main.SchemaRejectedError);
    expect(browser.ToolInputError).toBe(main.ToolInputError);
    expect(browser.SCHEMA_FALLBACKS).toBe(main.SCHEMA_FALLBACKS);
    expect(browser.structuredOutput).toBe(main.structuredOutput);
  });
});
