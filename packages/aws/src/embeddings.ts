/**
 * Bedrock embedding models: which take images, and the InvokeModel bodies
 * and responses of each family.
 *
 * - Titan Text Embeddings: one text per call.
 * - Titan Multimodal Embeddings: one text or image per call, one space.
 * - Nova Multimodal Embeddings: one text or image per call, one space.
 * - Cohere Embed v3/v4: texts in batches, an image per call, one space.
 */

import {
  embeddingImageBase64,
  type EmbeddingInput,
  type EmbeddingRequest,
  ImageEmbeddingError,
  isEmbeddingImage,
  type ModelCapability,
  type ModelInfo,
} from '@aeye/ai';
import { awsModelOptions, type AWSEmbeddingFamily } from './models.js';

export type { AWSEmbeddingFamily } from './models.js';

/**
 * Most texts one Cohere Embed call takes.
 */
export const COHERE_EMBED_BATCH = 96;

/**
 * The embedding family of a model, from its data
 * (`providerOptions.aws.embedding`; Titan Text when it has none).
 */
export function awsEmbeddingFamily(model: Pick<ModelInfo, 'providerOptions'> | undefined): AWSEmbeddingFamily {
  return awsModelOptions(model).embedding;
}

/**
 * The embedding capabilities of a family. Every Bedrock family that embeds
 * images puts them in the space of its texts.
 */
export function awsEmbeddingCapabilities(family: AWSEmbeddingFamily): ModelCapability[] {
  return family === 'titan-text' ? ['embedding'] : ['embedding', 'imageEmbedding', 'crossModalEmbedding'];
}

/**
 * One InvokeModel call: its body, and which request inputs its vectors are.
 */
export interface AWSEmbeddingCall {
  body: Record<string, unknown>;
  indices: number[];
}

/**
 * The InvokeModel calls that embed `inputs` with a model, in order. A
 * request's `extra` merges into each body (into `singleEmbeddingParams` for
 * Nova), so it can set e.g. Cohere's `input_type` or Nova's
 * `embeddingPurpose`.
 *
 * @throws {ImageEmbeddingError} When the model embeds text only and an input is an image
 */
export async function awsEmbeddingCalls(
  family: AWSEmbeddingFamily,
  inputs: EmbeddingInput[],
  request: Pick<EmbeddingRequest, 'dimensions' | 'extra'> = {},
  modelId: string = family,
): Promise<AWSEmbeddingCall[]> {
  const { dimensions, extra } = request;

  if (family === 'titan-text' && inputs.some(isEmbeddingImage)) {
    throw new ImageEmbeddingError(modelId);
  }
  if (family === 'cohere') {
    return cohereCalls(inputs, dimensions, extra);
  }

  return Promise.all(inputs.map(async (input, index): Promise<AWSEmbeddingCall> => {
    const image = isEmbeddingImage(input) ? await embeddingImageBase64(input) : undefined;
    switch (family) {
      case 'titan-text':
        return { indices: [index], body: { inputText: input, ...(dimensions ? { dimensions } : {}), ...extra } };
      case 'titan-multimodal':
        return { indices: [index], body: {
          ...(image ? { inputImage: image.base64 } : { inputText: input }),
          ...(dimensions ? { embeddingConfig: { outputEmbeddingLength: dimensions } } : {}),
          ...extra,
        } };
      case 'nova-multimodal':
        return { indices: [index], body: {
          taskType: 'SINGLE_EMBEDDING',
          singleEmbeddingParams: {
            embeddingPurpose: 'GENERIC_INDEX',
            ...(dimensions ? { embeddingDimension: dimensions } : {}),
            ...(image
              ? { image: { format: image.format, source: { bytes: image.base64 } } }
              : { text: { truncationMode: 'END', value: input } }),
            ...extra,
          },
        } };
    }
  }));
}

/**
 * Cohere Embed calls: runs of texts in batches, and one call per image.
 */
async function cohereCalls(inputs: EmbeddingInput[], dimensions: number | undefined, extra: Record<string, any> | undefined): Promise<AWSEmbeddingCall[]> {
  const shared = { ...(dimensions ? { output_dimension: dimensions } : {}) };
  const calls: AWSEmbeddingCall[] = [];
  let texts: { text: string; index: number }[] = [];
  const flush = () => {
    if (texts.length) {
      calls.push({ indices: texts.map(t => t.index), body: { texts: texts.map(t => t.text), input_type: 'search_document', ...shared, ...extra } });
      texts = [];
    }
  };
  for (const [index, input] of inputs.entries()) {
    if (isEmbeddingImage(input)) {
      flush();
      // Bedrock's Cohere takes images as data URLs only, so http(s) URLs are fetched
      const image = await embeddingImageBase64(input);
      calls.push({ indices: [index], body: { ...extra, images: [`data:${image.mimeType};base64,${image.base64}`], input_type: 'image', ...shared } });
    } else {
      texts.push({ text: input, index });
      if (texts.length === COHERE_EMBED_BATCH) flush();
    }
  }
  flush();
  return calls;
}

/**
 * The vectors of an InvokeModel embedding response, in the order of the
 * call's inputs, and the text tokens it reports.
 */
export function parseAWSEmbeddings(family: AWSEmbeddingFamily, body: any): { vectors: number[][]; tokens?: number } {
  switch (family) {
    case 'cohere': {
      const embeddings = Array.isArray(body.embeddings) ? body.embeddings : body.embeddings?.float;
      return { vectors: embeddings ?? [] };
    }
    case 'nova-multimodal':
      return { vectors: (body.embeddings ?? []).slice(0, 1).map((e: { embedding: number[] }) => e.embedding) };
    default:
      return { vectors: [body.embedding], tokens: body.inputTextTokenCount };
  }
}
