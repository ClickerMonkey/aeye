/**
 * Stand-in for `ink` and its widgets (`ink-text-input`, `ink-select-input`,
 * `ink-gradient`, `ink-big-text`) in Jest. They're pure ESM, which Jest's
 * CommonJS runtime can't load, and the unit tests only reach them through
 * imports (operation renderers, the chat UI): nothing here renders to a
 * terminal. Components render nothing; hooks do nothing.
 */
import type { ReactNode } from 'react';

type Props = { children?: ReactNode; [prop: string]: unknown };
const Empty = (_props: Props): null => null;

export const Box = Empty;
export const Text = Empty;
export const Static = Empty;
export const Newline = Empty;
export const Spacer = Empty;
export const Transform = Empty;

export function useInput(): void {}
export function useApp() {
  return { exit: () => {} };
}
export function useStdout() {
  return { stdout: process.stdout, write: () => {} };
}
export function useFocus() {
  return { isFocused: false };
}

export function render(): never {
  throw new Error('ink is mocked in Jest: nothing renders to a terminal in unit tests.');
}

// The widgets' default exports (TextInput, SelectInput, Gradient, BigText).
export default Empty;
