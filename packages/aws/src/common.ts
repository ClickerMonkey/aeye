import { FoundationModelSummary } from "@aws-sdk/client-bedrock";
import { detectTier, ModelCapability, ModelInfo } from "@aeye/ai";

/**
 * The capabilities a ListFoundationModels entry states: its input and
 * output modalities and streaming support. Nothing is read from the model
 * id; what the listing doesn't say (tool use, structured output, prices,
 * limits, reasoning) comes from `@aeye/models`, which the registry merges
 * over what the provider lists.
 */
export function detectAWSCapabilities(model: FoundationModelSummary): Set<ModelCapability> {
  const capabilities = new Set<ModelCapability>();
  const inputs = model.inputModalities ?? [];
  const outputs = model.outputModalities ?? [];

  if (inputs.includes('TEXT') && outputs.includes('TEXT')) {
    capabilities.add('chat');
    if (model.responseStreamingSupported) {
      capabilities.add('streaming');
    }
  }
  if (inputs.includes('TEXT') && outputs.includes('IMAGE')) {
    capabilities.add('image');
  }
  if (inputs.includes('IMAGE') && outputs.includes('TEXT')) {
    capabilities.add('vision');
  }
  // Every Bedrock family that embeds images puts them in the space of its texts
  if (outputs.includes('EMBEDDING')) {
    capabilities.add('embedding');
    if (inputs.includes('IMAGE')) {
      capabilities.add('imageEmbedding');
      capabilities.add('crossModalEmbedding');
    }
  }
  return capabilities;
}

/**
 * A ListFoundationModels entry as ModelInfo: what the listing states
 * (name, modalities, streaming, lifecycle), with the rest left for the
 * model data (`@aeye/models`) to fill.
 */
export function convertAWSModel(model: FoundationModelSummary): ModelInfo | null {
  const modelId = model.modelId;
  if (!modelId) return null;

  return {
    provider: 'aws',
    id: modelId,
    name: model.modelName || modelId,
    capabilities: detectAWSCapabilities(model),
    tier: model.modelLifecycle?.status === 'LEGACY' ? 'legacy' : detectTier(model.modelName || modelId),
    contextWindow: 0,
    pricing: {},
    metadata: {
      modelArn: model.modelArn,
      providerName: model.providerName,
      responseStreamingSupported: model.responseStreamingSupported,
      customizationsSupported: model.customizationsSupported,
      inferenceTypesSupported: model.inferenceTypesSupported,
      inputModalities: model.inputModalities,
      outputModalities: model.outputModalities,
    },
  };
}
