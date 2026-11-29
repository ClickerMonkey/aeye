/**
 * Mapping between @aeye decisions and the Gemini Decisions API
 * (/docs/decisions-api): yes/no (`noul`), choice and score questions over a
 * shared input, answered with calibrated probabilities and no output tokens.
 */

import type { DecisionAnswer, DecisionQuestion } from '@aeye/ai';
import type { Usage } from '@aeye/core';

/**
 * A Decisions API question.
 */
export type GeminiDecisionQuestion =
  | { type: 'noul'; instructions: string }
  | { type: 'choice'; instructions: string; criteria: Record<string, string> }
  | { type: 'score'; instructions: string; criteria: string[] };

/**
 * A Decisions API input block (the Interactions content shape).
 */
export type GeminiDecisionInput =
  | { type: 'text'; text: string }
  | { type: 'image' | 'audio' | 'video' | 'document'; data?: string; uri?: string; mime_type: string };

/**
 * A Decisions API answer.
 */
export type GeminiDecisionAnswer =
  | { type: 'noul'; noul: number; confidence: number }
  | { type: 'choice'; choice: string; probabilities: Record<string, number>; confidence: number }
  | { type: 'score'; score: number; probabilities: Record<string, number>; legend?: Record<string, string>; confidence: number };

/**
 * The parameters of a decision request.
 */
export interface GeminiDecisionParams {
  model: string;
  input: string | GeminiDecisionInput[];
  questions: Record<string, GeminiDecisionQuestion>;
}

/**
 * A decision response.
 */
export interface GeminiDecision {
  answers?: Record<string, GeminiDecisionAnswer>;
  prompt_feedback?: { block_reason?: string; block_reason_message?: string };
  usage?: {
    total_input_tokens?: number;
    input_tokens_by_modality?: Array<{ modality: string; tokens: number }>;
    total_output_tokens?: number;
  };
}

/**
 * An @aeye question as a Decisions API question: a predicate is yes/no, a
 * choice maps each value to when it applies, a score lists its levels.
 */
export function toDecisionQuestion(question: DecisionQuestion): GeminiDecisionQuestion {
  switch (question.type) {
    case 'predicate':
      return { type: 'noul', instructions: question.instructions };
    case 'choice':
      return { type: 'choice', instructions: question.instructions, criteria: question.choices };
    case 'score':
      return { type: 'score', instructions: question.instructions, criteria: question.levels };
  }
}

/**
 * A Decisions API answer as an @aeye answer. Score probabilities come keyed
 * by level index and go back as an array in level order.
 *
 * @param answer - The answer
 * @param levels - How many levels the score question had
 */
export function toDecisionAnswer(answer: GeminiDecisionAnswer | undefined, levels = 0): DecisionAnswer {
  switch (answer?.type) {
    case 'noul':
      return { type: 'predicate', probability: answer.noul };
    case 'choice':
      return { type: 'choice', choice: answer.choice, probabilities: answer.probabilities, confidence: answer.confidence };
    case 'score': {
      const count = Math.max(levels, ...Object.keys(answer.probabilities).map(k => Number(k) + 1));
      return {
        type: 'score',
        score: answer.score,
        probabilities: Array.from({ length: count }, (_, i) => answer.probabilities[String(i)] ?? 0),
        confidence: answer.confidence,
      };
    }
    default:
      return { type: 'refusal' };
  }
}

/**
 * Decision usage: input tokens by modality, and no output.
 */
export function decisionUsage(usage: GeminiDecision['usage']): Usage | undefined {
  if (!usage) return undefined;
  const by = (name: string) => (usage.input_tokens_by_modality ?? []).filter(m => m.modality === name).reduce((sum, m) => sum + m.tokens, 0);
  const image = by('image');
  const audio = by('audio');
  const text = (usage.total_input_tokens ?? 0) - image - audio;
  return {
    ...(text > 0 ? { text: { input: text } } : {}),
    ...(image ? { image: { input: image } } : {}),
    ...(audio ? { audio: { input: audio } } : {}),
  };
}
