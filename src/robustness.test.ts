import { expect, test } from 'vitest';

import { format } from './index.ts';
import { formatStable, syntaxTree } from './test-utils.ts';

// syntax kempt is not designed for — proposals at every stage, and Flow. the bar
// is not pretty output: only that the formatter never throws, is idempotent, and
// never drops or merges a token (so the result still "looks fine", never broken)
const exotic = [
	// pipeline operator, F# and Hack variants
	'const r = value |> double |> increment;',
	'const r = value |> double(%) |> (x => x + 1)(%);',
	'const r = x |> await # |> y;',
	// decorators beyond classes and accessors
	'class C { @logged accessor x = 1; method(@inject dep) {} }',
	'@decorator @another export class D {}',
	// do and async do expressions
	'const x = do { if (cond) { 1; } else { 2; } };',
	'const y = async do { await fetch(url); };',
	// record and tuple
	'const rec = #{ a: 1, b: #[2, 3] };',
	'const tup = #[1, 2, #{ x: 0 }];',
	// negated in / instanceof
	'if (key !in obj) { handle(); }',
	'if (value !instanceof Ctor) { reject(); }',
	// pattern matching and extractors
	'const out = match (shape) { when ({ kind: "circle" }): area(); when _: 0; };',
	'const Point(x, y) = origin;',
	// this-binding (bind operator)
	'const bound = obj::method;',
	'promise.then(::console.log);',
	'const piped = array::map(fn)::filter(pred);',
	// Flow
	'function f(x: ?number): string %checks { return ""; }',
	'opaque type ID = number;',
	'type Obj = { +readOnly: number, -writeOnly: string };',
	'const x: $ReadOnlyArray<number> = [1, 2, 3];',
	'declare module "m" { declare export default function f(): void; }',
];

test('is stable on exotic syntax', () => {
	for (const source of exotic) {
		formatStable(source);
	}
});

// inputs that once changed meaning: a `/` mis-spaced as division reshapes a
// regex, a mis-scanned string body splits the literal, unicode-escape identifiers
// or a hashbang were torn apart, and a line break was dropped or misread
const meaningPreserving = [
	'#!/usr/bin/env node\nconsole.log(1);',
	'class C extends /x/.constructor {}',
	'const \\u0061 = 1;',
	'const \\u{61} = 2;',
	"const s = 'a\u2028b';",
	"const s = 'a\\\nb';",
	"const s = 'a\\\r\nb';",
	'for (;;) { run(); }',
	'function f(a?, b?) {}',
	'interface I { m?(): void; p?: number; }',
	'{}\n/re/.test(x);',
	'if (a) { b(); }\n!c && d;',
	'const s = 0 >\n{ a: a }.a;',
];

test('keeps the meaning of input that is sensitive to whitespace', () => {
	for (const source of meaningPreserving) {
		expect(syntaxTree(source), `parses: ${JSON.stringify(source)}`).toBeDefined();
		formatStable(source);
	}
});

test('keeps the newline that makes `<…>` type arguments rather than comparisons', () => {
	for (const source of ['if (a<0>\n[b]) {}', 'f(0 < 0 >\n[a]);', 'class C { a = b < c >\nd }']) {
		expect(syntaxTree(source), `parses: ${JSON.stringify(source)}`).toBeDefined();
		expect(formatStable(source)).toContain('>\n');
	}
});

// code cut off, missing brackets or otherwise broken. nothing may be added or lost, and a second pass has to
// agree with the first
const broken = [
	'{ a\n: 0 + a, b: (c) => dddddddddddddddddddddddddd, d: [(e) => e, a(true, (f) => a), {}] };',
	'(',
	')',
	'const a = 1; } ) ] const b = 2;',
	'foo({ a: [1, 2, b: 3 });\nbar();',
	'const t = `abc ${x + `y ${z',
	'class A { m() { if (x) {',
	'o = { /* cut\n',
	'const value = data([first, // second, third, fourth]); and so on, until the line is too long',
	'a = /b\nc = d / e;',
	'<<<<<<< HEAD\nfoo();\n=======\nbar();\n>>>>>>> branch\nbaz();',
	'export {; //# sourceMappingURL=x.js.map\n',
	'const a = <div className="x">text {foo}</div>;',
];

test('leaves broken code as it is but for whitespace', () => {
	for (const source of broken) {
		formatStable(source);
	}
});

test('copes with input of extreme depth or length', () => {
	const depth = 50_000;
	expect(() => format(`const x = ${'('.repeat(depth)}0${')'.repeat(depth)};`)).not.toThrow();
	expect(() => format('['.repeat(depth))).not.toThrow();
	// a regex would run out of stack on these
	const escapes = '\\n'.repeat(5_000_000);
	expect(() => format(`x = "${escapes}";`)).not.toThrow();
	expect(() => format(`x = \`${escapes}\`;`)).not.toThrow();
});
