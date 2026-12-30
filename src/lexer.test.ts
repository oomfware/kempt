import { expect, test } from 'vitest';

import { type Body, isComment, tokenize } from './lexer.ts';
import { withoutWhitespace } from './test-utils.ts';

// significant tokens as [kind, text] pairs
const sig = (source: string): Array<[string, string]> =>
	tokenize(source)
		.filter((t) => !isComment(t))
		.map((t) => [t.kind, t.text]);

// true when the source contains a regex token with the given text
const hasRegex = (source: string, text: string): boolean =>
	tokenize(source).some((t) => t.kind === 'regex' && t.text === text);

// true when the source contains a bare `/` division punctuator
const hasDivision = (source: string): boolean =>
	tokenize(source).some((t) => t.kind === 'punctuator' && t.text === '/');

test('lossless: tokens cover everything but whitespace', () => {
	const samples = ['const x = 1;\n\tfoo(`a${b}c`, /re/g);\n', 'if (x) {} else {}\n', '\ufeffconst y = 2;\n'];
	for (const source of samples) {
		const text = tokenize(source).map((t) => t.text);
		expect(withoutWhitespace(text.join(''))).toBe(withoutWhitespace(source));
	}
});

test('regex vs division', () => {
	expect(hasRegex('if (x) /re/g.test(y);', '/re/g')).toBe(true);
	expect(hasDivision('f() / 2;')).toBe(true);
	expect(hasDivision('a++ / b;')).toBe(true);
	expect(hasDivision('3.2 / x;')).toBe(true);
	expect(hasRegex('const r = /re/;', '/re/')).toBe(true);
	expect(hasRegex('return /re/;', '/re/')).toBe(true);
	expect(hasRegex('[1].map((x) => /re/);', '/re/')).toBe(true);
	expect(hasRegex('for (const x of /re/) {}', '/re/')).toBe(true);
	expect(hasRegex('a / /re/;', '/re/')).toBe(true);
	expect(hasDivision('typeof x / y;')).toBe(true);
	expect(hasDivision('a.b / c;')).toBe(true);
	// class heritage is an expression position, so `/` after `extends` is a regex
	expect(hasRegex('class C extends /x/.constructor {}', '/x/')).toBe(true);
	// a `{` at statement start is a block, so the following `/` begins a regex
	expect(hasRegex('{}\n/re/.test(x);', '/re/')).toBe(true);
});

test('TS postfix non-null assertion vs prefix not', () => {
	expect(hasDivision('arr[i]! / 2;')).toBe(true);
	expect(hasDivision('foo()! / bar;')).toBe(true);
	expect(hasRegex('return !/re/.test(x);', '/re/')).toBe(true);
});

test('optional chain vs ternary with leading-dot number', () => {
	expect(sig('a?.b')).toEqual([
		['word', 'a'],
		['punctuator', '?.'],
		['word', 'b'],
	]);
	expect(sig('a ? .5 : b')).toEqual([
		['word', 'a'],
		['punctuator', '?'],
		['number', '.5'],
		['punctuator', ':'],
		['word', 'b'],
	]);
});

test('template pieces and nesting', () => {
	expect(sig('`abc`')).toEqual([['template', '`abc`']]);
	expect(sig('`a${b}c`')).toEqual([
		['templateHead', '`a${'],
		['word', 'b'],
		['templateTail', '}c`'],
	]);
	// object brace inside an interpolation
	expect(sig('`${ {a:1} }`')).toEqual([
		['templateHead', '`${'],
		['punctuator', '{'],
		['word', 'a'],
		['punctuator', ':'],
		['number', '1'],
		['punctuator', '}'],
		['templateTail', '}`'],
	]);
	// nested template inside an interpolation
	expect(sig('`a${`x${y}z`}b`')).toEqual([
		['templateHead', '`a${'],
		['templateHead', '`x${'],
		['word', 'y'],
		['templateTail', '}z`'],
		['templateTail', '}b`'],
	]);
});

test('numbers, identifiers, decorators', () => {
	expect(sig('0xff + 1_000 + 1e-9 + 10n')).toEqual([
		['number', '0xff'],
		['punctuator', '+'],
		['number', '1_000'],
		['punctuator', '+'],
		['number', '1e-9'],
		['punctuator', '+'],
		['number', '10n'],
	]);
	expect(sig('this.#priv')).toEqual([
		['word', 'this'],
		['punctuator', '.'],
		['word', '#priv'],
	]);
	expect(sig('@Foo class X {}')).toEqual([
		['punctuator', '@'],
		['word', 'Foo'],
		['word', 'class'],
		['word', 'X'],
		['punctuator', '{'],
		['punctuator', '}'],
	]);
});

test('brace classification', () => {
	const bodyOf = (source: string): Body | undefined => tokenize(source).findLast((t) => t.text === '{')?.body;
	expect(bodyOf('function f() { return 1; }')).toBe('block');
	expect(bodyOf('function f(): Foo<T> { return 1; }')).toBe('block');
	expect(bodyOf('function f(): void { return 1; }')).toBe('block');
	expect(bodyOf('if (x) { y(); }')).toBe('block');
	expect(bodyOf('case 1: { y(); }')).toBe('block');
	expect(bodyOf('class A { }')).toBe('members');
	expect(bodyOf('interface A extends B<C> { }')).toBe('members');
	expect(bodyOf('const o = { a: 1 };')).toBe('object');
	expect(bodyOf('foo({ a: 1 });')).toBe('object');
	expect(bodyOf('import type { a } from "b";')).toBe('object');
	expect(bodyOf('x = a ? b : { c };')).toBe('object');
	// a `{` at the start of the program is a block, never an object literal
	expect(bodyOf('{ x(); }')).toBe('block');
});

test('brackets pair up, and those without a partner do not', () => {
	const pairs = (source: string): Array<[number, number]> =>
		tokenize(source).flatMap((t, i): Array<[number, number]> => (t.closer >= 0 ? [[i, t.closer]] : []));
	expect(pairs('a(b[c])')).toEqual([
		[1, 6],
		[3, 5],
	]);
	// a brace outranks the paren left open inside it
	expect(pairs('{ a( }')).toEqual([[0, 3]]);
	expect(pairs(') ]')).toEqual([]);
	// input that ends inside a brace closes it
	expect(pairs('{ a')).toEqual([[0, 2]]);
	// type arguments, but not comparisons
	expect(pairs('a<b>(c)')).toEqual([
		[1, 3],
		[4, 6],
	]);
	expect(pairs('a < b > c')).toEqual([]);
});

test('an unterminated regex is division, since a regex cannot span lines', () => {
	// in regex position, `/a` with no closing slash before the newline is `/`
	// then `a` (a division), not a regex that swallows the next line
	expect(sig('x = /a\nb')).toEqual([
		['word', 'x'],
		['punctuator', '='],
		['punctuator', '/'],
		['word', 'a'],
		['word', 'b'],
	]);
	// a properly closed regex on one line still scans as a regex
	expect(hasRegex('x = /a/g;', '/a/g')).toBe(true);
});

test('comments are preserved as tokens', () => {
	const kinds = tokenize('// hi\n/* block */ x;').map((t) => t.kind);
	expect(kinds).toContain('lineComment');
	expect(kinds).toContain('blockComment');
});

test('string bodies keep line terminators that are valid inside them', () => {
	// U+2028/U+2029 are legal unescaped in a string and must not end it
	expect(sig('const s = "a\u2028b";')).toEqual([
		['word', 'const'],
		['word', 's'],
		['punctuator', '='],
		['string', '"a\u2028b"'],
		['punctuator', ';'],
	]);
	// a `\` + CRLF line continuation is one terminator sequence, consumed whole
	expect(sig("'a\\\r\nb'")).toEqual([['string', "'a\\\r\nb'"]]);
	// a `\` + LF line continuation likewise stays within the string
	expect(sig("'a\\\nb'")).toEqual([['string', "'a\\\nb'"]]);
});

test('identifiers may start with a unicode escape', () => {
	expect(sig('const \\u0061 = 1;')).toEqual([
		['word', 'const'],
		['word', '\\u0061'],
		['punctuator', '='],
		['number', '1'],
		['punctuator', ';'],
	]);
	// the `\u{…}` code-point form, both leading and mid-identifier
	expect(sig('\\u{61}b\\u{62}')).toEqual([['word', '\\u{61}b\\u{62}']]);
});

test('a `#!` hashbang at the start of the source is a line comment', () => {
	const tokens = tokenize('#!/usr/bin/env node\nx;');
	expect(tokens[0].kind).toBe('lineComment');
	expect(tokens[0].text).toBe('#!/usr/bin/env node');
	// `#` elsewhere is still a private name, not a comment
	expect(sig('a.#b')).toEqual([
		['word', 'a'],
		['punctuator', '.'],
		['word', '#b'],
	]);
});
