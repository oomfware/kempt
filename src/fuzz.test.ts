import * as fc from 'fast-check';
import { expect, test } from 'vitest';

import { format } from './index.ts';
import { formatStable, withoutWhitespace } from './test-utils.ts';

interface Tok {
	text: string;
	word: boolean;
}

const w = (text: string): Tok => ({ text, word: true });
const p = (text: string): Tok => ({ text, word: false });

// concatenates tokens and token lists into a single list
const cat = (...parts: Array<Tok | Tok[]>): Tok[] => parts.flatMap((x) => (Array.isArray(x) ? x : [x]));

const ident = fc.constantFrom('a', 'b', 'foo', 'x', 'data', 'value').map((t): Tok[] => [w(t)]);
const literal = fc
	.constantFrom('0', '1', '42', '3.14', '"str"', '`tmpl`', 'true', 'null')
	.map((t): Tok[] => [/[a-z0-9]/i.test(t[0]) ? w(t) : p(t)]);
const binaryOp = fc
	.constantFrom('+', '-', '*', '/', '%', '<', '>', '===', '&&', '||', '??')
	.map((t): Tok[] => [p(t)]);

const commaSep = (items: Tok[][]): Tok[] => items.flatMap((it, k) => (k > 0 ? cat(p(','), it) : it));

// recursive arbitraries producing token lists for expressions and statements
const { statement } = fc.letrec<{ block: Tok[]; expr: Tok[]; statement: Tok[] }>((tie) => ({
	expr: fc.oneof(
		{ maxDepth: 4, withCrossShrink: true },
		fc.oneof(ident, literal),
		fc.tuple(tie('expr'), binaryOp, tie('expr')).map(([a, op, b]) => cat(a, op, b)),
		fc
			.tuple(ident, fc.array(tie('expr'), { maxLength: 3 }))
			.map(([f, args]) => cat(f, p('('), commaSep(args), p(')'))),
		fc.array(tie('expr'), { maxLength: 4 }).map((items) => cat(p('['), commaSep(items), p(']'))),
		fc
			.array(fc.tuple(ident, tie('expr')), { maxLength: 3 })
			.map((entries) => cat(p('{'), commaSep(entries.map(([k, v]) => cat(k, p(':'), v))), p('}'))),
		fc.tuple(ident, tie('expr')).map(([param, body]) => cat(p('('), param, p(')'), p('=>'), body)),
		fc.tuple(tie('expr'), ident).map(([obj, name]) => cat(obj, p('.'), name)),
	),
	statement: fc.oneof(
		{ maxDepth: 3 },
		fc.tuple(ident, tie('expr')).map(([name, value]) => cat(w('const'), name, p('='), value, p(';'))),
		tie('expr').map((e) => cat(e, p(';'))),
		fc.tuple(tie('expr'), tie('block')).map(([c, b]) => cat(w('if'), p('('), c, p(')'), p('{'), b, p('}'))),
		fc
			.tuple(ident, ident, tie('block'))
			.map(([name, param, b]) => cat(w('function'), name, p('('), param, p(')'), p('{'), b, p('}'))),
	),
	block: fc.array(tie('statement'), { maxLength: 3 }).map((stmts) => stmts.flat()),
}));

const gaps = ['', ' ', '  ', '\t', '\n', ' \n\t'];

// joins tokens with caller-chosen gaps, always keeping a space between two words
// so the rendered source tokenizes back to the same tokens, and never breaking a
// line before `=>`, which would not parse
const render = (tokens: Tok[], choices: number[]): string => {
	let out = tokens.length > 0 ? tokens[0].text : '';
	for (let k = 1; k < tokens.length; k++) {
		const choice = choices[k % choices.length];
		const first = tokens[k - 1].word && tokens[k].word ? 1 : 0;
		const last = tokens[k].text === '=>' ? 4 : gaps.length;
		out += gaps[first + (choice % (last - first))] + tokens[k].text;
	}
	return out;
};

const program = fc
	.tuple(
		fc.array(statement, { minLength: 1, maxLength: 6 }),
		fc.array(fc.nat(5), { minLength: 1, maxLength: 8 }),
	)
	.map(([statements, choices]) => render(statements.flat(), choices));

test('fuzz: idempotent, and keeps tokens and meaning', async () => {
	await fc.assert(
		fc.property(program, (source) => {
			formatStable(source);
		}),
		{ numRuns: 2000 },
	);
});

test('fuzz: damaged code is stable, and only its whitespace changes', async () => {
	await fc.assert(
		fc.property(
			program,
			fc.nat(),
			fc.nat(12),
			fc.constantFrom(
				'',
				'{',
				'}',
				'(',
				')',
				'[',
				']',
				'`',
				'${',
				'"',
				"'",
				'/',
				'/*',
				'//',
				'<',
				'>',
				'\\',
				':',
				'?',
			),
			(source, position, removed, inserted) => {
				const at = position % (source.length + 1);
				const damaged = source.slice(0, at) + inserted + source.slice(at + removed);
				const once = format(damaged);
				expect(withoutWhitespace(once)).toBe(withoutWhitespace(damaged));
				expect(format(once)).toBe(once);
			},
		),
		{ numRuns: 2000 },
	);
});
