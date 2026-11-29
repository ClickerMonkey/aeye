
/**
 * The core module contains types and interfaces related to AI components such as agents, tools, and chat interactions.
 * 
 * - `TContext` is a type that you decide is needed for your AI components to operate within a specific context.
 * - `TMetadata` is a type that you decide that is needed during execution/streaming to run that component with the right settings.
 */

export * from './types.js';
export * from './common.js';
export * from './to.js';
export * from './schema.js';
export * from './errors.js';
export * from './delivery.js';
export * from './claims.js';
export * from './tool.js';
export * from './prompt.js';
export * from './agent.js';