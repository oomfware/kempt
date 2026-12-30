import { parseSync } from 'oxc-parser';
import { expect } from 'vitest';

import { format, type KemptOptions } from './index.ts';
import { isComment, tokenize } from './lexer.ts';

/**
 * lists the code tokens of a source, which formatting has to preserve exactly.
 *
 * @param source the source text
 * @returns the text of every token that is not a comment
 */
export const codeTokens = (source: string): string[] =>
	tokenize(source)
		.filter((token) => !isComment(token))
		.map((token) => token.text);

/**
 * strips a source of everything formatting may change.
 *
 * @param source the source text
 * @returns the source without its whitespace
 */
export const withoutWhitespace = (source: string): string => source.replace(/\s+/g, '');

/**
 * parses a source with an independent parser, to compare what it means before and after formatting.
 *
 * @param source the TypeScript source text
 * @returns the serialized syntax tree without positions, or undefined if the source does not parse
 */
export const syntaxTree = (source: string): string | undefined => {
	const { errors, program } = parseSync('source.ts', source, { preserveParens: true });
	if (errors.length > 0) {
		return undefined;
	}
	return JSON.stringify(program, (key, value: unknown) => {
		if (key === 'start' || key === 'end') {
			return undefined;
		}
		return typeof value === 'bigint' ? String(value) : value;
	});
};

/**
 * formats a source, asserting that a second pass changes nothing, that only whitespace differs, and that the
 * code means the same if it parses.
 *
 * @param source the source text
 * @param options layout options
 * @returns the formatted source
 */
export const formatStable = (source: string, options?: KemptOptions): string => {
	const label = JSON.stringify(source.slice(0, 200));
	const once = format(source, options);
	expect(format(once, options), `idempotent: ${label}`).toBe(once);
	expect(withoutWhitespace(once), `only whitespace changes: ${label}`).toBe(withoutWhitespace(source));
	expect(codeTokens(once), `same tokens: ${label}`).toEqual(codeTokens(source));
	const tree = syntaxTree(source);
	if (tree !== undefined) {
		// comparing first keeps a failure from printing two whole trees
		expect(syntaxTree(once) === tree, `same tree: ${label}`).toBe(true);
	}
	return once;
};
