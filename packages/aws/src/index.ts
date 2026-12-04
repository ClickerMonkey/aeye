/**
 * @aeye/aws - AWS Bedrock Provider
 *
 * AWS Bedrock integration for the @aeye framework.
 * Supports Claude, Llama, Mistral, Cohere, Stability AI, and Amazon Titan models.
 */

export { AWSBedrockProvider, type AWSBedrockConfig, type BedrockDiscovery, type BedrockRegionModel, type BedrockZDRStatus } from './aws.js';
export * from './region.js';
export * from './common.js'
export * from './models.js'
export * from './embeddings.js'
export {
  AWSError,
  AWSAuthError,
  AWSRateLimitError,
  AWSQuotaError,
  AWSContextWindowError,
  type BedrockModelFamily,
  type ModelFamilyConfig,
} from './types.js';
