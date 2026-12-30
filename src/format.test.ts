import { expect, test } from 'vitest';

import { format } from './index.ts';
import { formatStable } from './test-utils.ts';

const samples = [
	'const x=1;const y=2;',
	'import {a,b} from "x";import c from "y";export function f(){return a+b;}',
	'function f(a,b){if(a){return b;}else{return a;}}',
	'const o={a:1,b:2,c:3};',
	'class A{method(){return 1;}field=2;}',
	'foo(()=>{bar();baz();});',
	'const r=/ab+c/g;const s=`a${b}c`;',
];

test('is stable on the samples, and ends them in a newline', () => {
	for (const source of samples) {
		expect(formatStable(source)).toMatch(/[^\n]\n$/);
	}
});

test('blank input formats to nothing', () => {
	expect(format('')).toBe('');
	expect(format(' \n\t')).toBe('');
});

test('golden: a small module', () => {
	const source =
		'import {a, b} from "x";export function add(first, second) {const sum = first + second;return sum;}';
	expect(format(source)).toMatchInlineSnapshot(`
		"import { a, b } from "x";

		export function add(first, second) {
			const sum = first + second;
			return sum;
		}
		"
	`);
});

test('golden: spaces of a chosen width can replace tabs', () => {
	const source = 'function f() { if (a) { b(); } }';
	expect(format(source, { indentWidth: 4, useTabs: false })).toBe(
		'function f() {\n    if (a) {\n        b();\n    }\n}\n',
	);
});

test('golden: a declaration block expands one member per line, generics stay inline', () => {
	const source = 'interface Props { id: number; name: string; meta?: Record<string, unknown>; }';
	expect(format(source)).toMatchInlineSnapshot(`
		"interface Props {
			id: number;
			name: string;
			meta?: Record<string, unknown>;
		}
		"
	`);
});

test('golden: a braced switch case body expands as a block, not an object literal', () => {
	const source = 'switch (x) { case 1: { const y = foo(); bar(y); break; } default: { qux(); } }';
	expect(format(source)).toMatchInlineSnapshot(`
		"switch (x) {
			case 1: {
				const y = foo();
				bar(y);
				break;
			}
			default: {
				qux();
			}
		}
		"
	`);
});

test('golden: a colon in a case test is told apart from the label colon', () => {
	const source = 'switch (x) { case a ? b : c: { foo(); } case g({ k: v }): { bar(); } }';
	expect(format(source)).toMatchInlineSnapshot(`
		"switch (x) {
			case a ? b : c: {
				foo();
			}
			case g({ k: v }): {
				bar();
			}
		}
		"
	`);
});

test('golden: object keys named case/default keep object-literal values', () => {
	expect(format('const o = { case: { a: 1 }, default: { b: 2 } };')).toMatchInlineSnapshot(`
		"const o = { case: { a: 1 }, default: { b: 2 } };
		"
	`);
});

test('golden: a callback argument hugs at a single indent level', () => {
	const source = 'items.forEach((item) => { process(item); save(item); });';
	expect(format(source)).toMatchInlineSnapshot(`
		"items.forEach((item) => {
			process(item);
			save(item);
		});
		"
	`);
});

test('golden: an object with a method body breaks one member per line', () => {
	const source = 'const o = { type: "lex", get schema() { return defs.schema } };';
	expect(format(source)).toMatchInlineSnapshot(`
		"const o = {
			type: "lex",
			get schema() {
				return defs.schema
			}
		};
		"
	`);
});

test('golden: nested callbacks each add exactly one level', () => {
	const source = 'describe("a", () => { it("b", () => { expect(x).toBe(y); }); });';
	expect(format(source)).toMatchInlineSnapshot(`
		"describe("a", () => {
			it("b", () => {
				expect(x).toBe(y);
			});
		});
		"
	`);
});

test('golden: an overflowing chain breaks before each call', () => {
	const source = 'const out = source.filter((x) => x.active).map((x) => x.value).reduce((a, b) => a + b, 0);';
	expect(format(source)).toMatchInlineSnapshot(`
		"const out = source
			.filter((x) => x.active)
			.map((x) => x.value)
			.reduce((a, b) => a + b, 0);
		"
	`);
});

test('golden: a short chain stays on one line', () => {
	expect(format('const n = list.map((x) => x).length;')).toMatchInlineSnapshot(`
		"const n = list.map((x) => x).length;
		"
	`);
});

test('golden: an overflowing ternary wraps at its operators rather than inside its operands', () => {
	expect(
		format(
			'LOCALE = availableLocales.includes(locale) ? locale : availableLocales.includes(language) ? language : baseLocale;',
		),
	).toMatchInlineSnapshot(`
		"LOCALE = availableLocales.includes(locale)
			? locale
			: availableLocales.includes(language)
			? language
			: baseLocale;
		"
	`);
	expect(format('const x = foo(aaaaaaa, bbbbbbb) ? consequentValueHere : alternativeValueThatOverflowsLine;'))
		.toMatchInlineSnapshot(`
		"const x = foo(aaaaaaa, bbbbbbb)
			? consequentValueHere
			: alternativeValueThatOverflowsLine;
		"
	`);
});

test('golden: a list call still breaks when its own arguments overflow', () => {
	const source = 'const result = someFunction(argumentOne, argumentTwo, argumentThree, argumentFourHere);';
	expect(format(source)).toMatchInlineSnapshot(`
		"const result = someFunction(
			argumentOne,
			argumentTwo,
			argumentThree,
			argumentFourHere
		);
		"
	`);
});

test('golden: trailing line comments stay on their line and force a break', () => {
	expect(format('const o = {\na: 1, // first\nb: 2, // second\n};')).toMatchInlineSnapshot(`
		"const o = {
			a: 1, // first
			b: 2, // second
		};
		"
	`);
	expect(format('let n = 1; // count')).toMatchInlineSnapshot(`
		"let n = 1; // count
		"
	`);
});

test('a multi-line JSDoc comment breaks onto its own lines and re-indents to its column', () => {
	// the comment must not be dragged onto the property line, and its `*` body is
	// re-indented under the reflowed `/**` rather than left pinned at column 0
	const source = 'const x = { /**\n * line one\n * @maxLength 200\n */ b: 2 };';
	expect(formatStable(source)).toMatchInlineSnapshot(`
		"const x = {
			/**
			 * line one
			 * @maxLength 200
			 */
			b: 2
		};
		"
	`);
});

test('a non-JSDoc block comment keeps its bytes and stays inline', () => {
	// only conventional `/**` JSDoc is reflowed; an ascii-art `/* */` body is left
	// exactly as written, deliberate interior indentation and all
	const source = 'const a = { /* not\n   jsdoc\n   art */ k: 1 };';
	expect(formatStable(source)).toMatchInlineSnapshot(`
		"const a = { /* not
		   jsdoc
		   art */ k: 1 };
		"
	`);
});

test('a block comment on its own line keeps the next declaration off its line', () => {
	// a standalone `/** … */` (a line boundary both before and after it) documents
	// the following declaration, so it must not be glued onto its line the way a
	// genuinely inline `/* x */` between code stays flat
	const source = '/** docs the locale setter. */\nexport const setLocale = (locale) => locale;';
	expect(formatStable(source)).toMatchInlineSnapshot(`
		"/** docs the locale setter. */
		export const setLocale = (locale) => locale;
		"
	`);
	expect(format('foo(/* a */ bar);'), 'inline block stays flat').toMatchInlineSnapshot(`
		"foo(/* a */ bar);
		"
	`);
});

test('a comment that ends a block leans on the closing edge for its break', () => {
	// the closer already breaks onto its own line, so the comment forces no second
	// newline of its own — that would strand a blank line before the `}`. the break
	// is still forced (a `//` would otherwise swallow the closer on reparse), and
	// two own-line comments in a row each keep their line
	expect(format('function f() {\n\tbar();\n\t// note\n}')).toMatchInlineSnapshot(`
		"function f() {
			bar();
			// note
		}
		"
	`);
	expect(format('function f() {\n\tfoo();\n\t/* a */\n\t/* b */\n}'), 'consecutive comments')
		.toMatchInlineSnapshot(`
		"function f() {
			foo();
			/* a */
			/* b */
		}
		"
	`);
	// a reflowed multi-line JSDoc ends on its own `*/` line; before a closer it too
	// leans on the closing edge rather than stranding a blank line
	expect(format('class C {\n\tm();\n\t/**\n\t * trailing doc\n\t */\n}'), 'multi-line JSDoc ends a block')
		.toMatchInlineSnapshot(`
		"class C {
			m();
			/**
			 * trailing doc
			 */
		}
		"
	`);
});

test('a comment leading a block body sits above the first statement; inline ones stay flat', () => {
	expect(format('function f() {\n\t// leads the body\n\treturn 1;\n}')).toMatchInlineSnapshot(`
		"function f() {
			// leads the body
			return 1;
		}
		"
	`);
	// a block comment between code on one line is inline and keeps flowing
	expect(format('const x = foo(/* inline */ a, b);'), 'inline in args').toMatchInlineSnapshot(`
		"const x = foo(/* inline */ a, b);
		"
	`);
	expect(format('const y = a + /* mid */ b;'), 'inline mid-expression').toMatchInlineSnapshot(`
		"const y = a + /* mid */ b;
		"
	`);
});

test('preserves whitespace inside multi-line token interiors', () => {
	// the formatter canonicalises layout between tokens but never rewrites a
	// token's bytes, so whitespace sitting before a newline inside a comment,
	// block comment, or template literal survives verbatim — trimming it would
	// change a template literal's runtime value
	expect(format('const t = `a   \nb`;')).toBe('const t = `a   \nb`;\n');
	expect(format('const x = /* a   \n */ 1;')).toBe('const x = /* a   \n */ 1;\n');
	expect(format('// trailing   \nconst a = 1;')).toBe('// trailing   \nconst a = 1;\n');
});

test('golden: statements without semicolons stay apart', () => {
	expect(format('const a = 1\nconst b = 2\nfoo()\nreturn\nbar\na\n++b')).toMatchInlineSnapshot(`
		"const a = 1
		const b = 2
		foo()
		return
		bar
		a
		++b
		"
	`);
	expect(format('class A {\n a = 1\n static b\n m() {}\n}')).toMatchInlineSnapshot(`
		"class A {
			a = 1
			static b
			m() {}
		}
		"
	`);
	expect(format('type A = {\n a: string\n b(): void\n (c: number): d\n}')).toMatchInlineSnapshot(`
		"type A = {
			a: string
			b(): void
			(c: number): d
		}
		"
	`);
});

test('golden: switch clauses indent their statements', () => {
	expect(format('switch (x) { case 1: foo(); break; case 2: case 3: bar(); default: baz(); }'))
		.toMatchInlineSnapshot(`
		"switch (x) {
			case 1:
				foo();
				break;
			case 2:
			case 3:
				bar();
			default:
				baz();
		}
		"
	`);
});

test('golden: the last argument expands in place of the list', () => {
	expect(
		format(
			'const schema = v.object({ type: v.literal("post"), text: v.constrain(v.string(), [v.stringLength(0, 3000), v.stringGraphemes(0, 300)]) });',
		),
	).toMatchInlineSnapshot(`
		"const schema = v.object({
			type: v.literal("post"),
			text: v.constrain(v.string(), [
				v.stringLength(0, 3000),
				v.stringGraphemes(0, 300)
			])
		});
		"
	`);
	expect(format('setTimeout(function () { tick(); }, 1000);')).toMatchInlineSnapshot(`
		"setTimeout(function () {
			tick();
		}, 1000);
		"
	`);
});

test('golden: a body after a return type expands', () => {
	expect(format('class A { next(): void { this.go(1); } list(): Array<string> { return []; } }'))
		.toMatchInlineSnapshot(`
		"class A {
			next(): void {
				this.go(1);
			}

			list(): Array<string> {
				return [];
			}
		}
		"
	`);
});

test('golden: overflowing operators wrap', () => {
	expect(
		format(
			'if (firstCondition.holds && secondCondition.holds && thirdCondition.holds || fallback) { go(); }',
			{
				lineWidth: 60,
			},
		),
	).toMatchInlineSnapshot(`
		"if (
			firstCondition.holds && secondCondition.holds && thirdCondition.holds
			|| fallback
		) {
			go();
		}
		"
	`);
	expect(format('type Shape = { kind: "circle"; radius: number } | { kind: "square"; side: number } | null;'))
		.toMatchInlineSnapshot(`
		"type Shape =
			{ kind: "circle"; radius: number }
			| { kind: "square"; side: number }
			| null;
		"
	`);
});

test('golden: lines the author wrapped stay wrapped', () => {
	expect(format('type A =\n | "a"\n | "b";\nfoo\n.bar()\n.baz();')).toMatchInlineSnapshot(`
		"type A =
			| "a"
			| "b";

		foo
			.bar()
			.baz();
		"
	`);
	expect(format('const o = {\na: 1, b: 2 };\nconst p = { a: 1,\nb: 2 };')).toMatchInlineSnapshot(`
		"const o = {
			a: 1,
			b: 2
		};

		const p = { a: 1, b: 2 };
		"
	`);
});

test('golden: blank lines are kept, and set tall statements apart', () => {
	expect(
		format('const a = 1;\n\n\n\nconst b = 2;\nconst c = 3;\nfunction f() { a();\n\nb(); }\nconst d = 4;'),
	).toMatchInlineSnapshot(`
		"const a = 1;

		const b = 2;
		const c = 3;

		function f() {
			a();

			b();
		}

		const d = 4;
		"
	`);
});

test('golden: a block ends its statement only where it can', () => {
	expect(format('!function () { a(); }();')).toMatchInlineSnapshot(`
		"!function () {
			a();
		}();
		"
	`);
	expect(format('try { a(); } catch { b(); } while (c) { d(); } do { e(); } while (f);'))
		.toMatchInlineSnapshot(`
		"try {
			a();
		} catch {
			b();
		}

		while (c) {
			d();
		}

		do {
			e();
		} while (f);
		"
	`);
});

test('golden: long lists of numbers fill their lines', () => {
	const numbers = Array.from({ length: 24 }, (_, index) => index * 100).join(',');
	expect(format(`const t = [${numbers}];`, { lineWidth: 50 })).toMatchInlineSnapshot(`
		"const t = [
			0, 100, 200, 300, 400, 500, 600, 700, 800, 900,
			1000, 1100, 1200, 1300, 1400, 1500, 1600, 1700,
			1800, 1900, 2000, 2100, 2200, 2300
		];
		"
	`);
});

test('golden: code that does not parse keeps its shape, with nothing added', () => {
	expect(formatStable('function f( { const a = 1; if (a { b(); }\nconst c = 2;')).toMatchInlineSnapshot(`
		"function f({
			const a = 1;
			if (a {
				b();
			}
			const c = 2;
		"
	`);
	expect(formatStable('const a = 1; } ) ]\nconst b = 2;')).toMatchInlineSnapshot(`
		"const a = 1;
		})]
		const b = 2;
		"
	`);
	expect(formatStable('const a = "abc\nconst b = 2;\nconst t = `abc ${x')).toMatchInlineSnapshot(`
		"const a = "abc
		const b = 2;
		const t = \`abc \${x
		"
	`);
});
