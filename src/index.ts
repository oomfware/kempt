import { analyse } from './layout.ts';
import { tokenize } from './lexer.ts';
import { type KemptOptions, resolveOptions } from './options.ts';
import { print } from './printer.ts';

export type { KemptOptions } from './options.ts';

/**
 * formats JavaScript/TypeScript source code. only whitespace ever changes, so any input is accepted: code
 * that relies on automatic semicolon insertion keeps its meaning, and code that does not parse is laid out as
 * far as its structure can be made out. JSX is not understood, and may render differently or no longer
 * parse.
 *
 * where the author broke lines affects the result, such as in a statement wrapped by hand or an object
 * literal whose first key is on a line of its own.
 *
 * @param source the source text to format
 * @param options layout options; sensible defaults are used for any omitted
 * @returns the formatted source, ending in a single trailing newline (or empty for blank input)
 */
export const format = (source: string, options?: KemptOptions): string => {
	const tokens = tokenize(source);
	return print(tokens, analyse(tokens), resolveOptions(options));
};
