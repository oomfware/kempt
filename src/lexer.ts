type TokenKind =
	| 'blockComment'
	| 'lineComment'
	| 'number'
	| 'punctuator'
	| 'regex'
	| 'string'
	| 'template'
	| 'templateHead'
	| 'templateMiddle'
	| 'templateTail'
	| 'word';

/** what a brace pair holds: statements, class or interface members, or a comma-separated list. */
export type Body = 'block' | 'members' | 'object';

/**
 * a lexical token. everything but whitespace belongs to exactly one token, and `text` is always printed as
 * is, so formatting can only ever move whitespace.
 */
export interface Token {
	kind: TokenKind;
	text: string;
	/** a bit set of the flags below. */
	flags: number;
	/** line terminators between the previous token and this one. */
	newlines: number;
	/** for a brace: what the pair holds. */
	body: Body | undefined;
	/** for an opener: index of its closer, the token count when input ended first, or -1 when it has none. */
	closer: number;
	/** for a closer: index of its opener, or -1. */
	opener: number;
}

// #region flags

/** always a keyword, so no value ends here. */
export const RESERVED = 1;
/** a keyword only when something it applies to follows. */
export const CONTEXTUAL = 2;
/** may come before the word that decides what a statement is. */
export const MODIFIER = 4;
/** leads a statement that a block's closing brace completes. */
export const LEAD = 8;
/** continues the statement it starts a line in. */
export const CONTINUES = 16;
/** a statement can end here even though it is no value. */
export const ENDS = 32;
/** takes a parenthesized head and then a statement. */
const HEAD = 64;
/** a `{` after it opens a block, unlike after other keywords. */
const OPENS_BLOCK = 128;
/** no whitespace separates the token from the previous one. */
export const ADJACENT = 256;
/** the token needs the line terminator that follows it. */
export const ENDS_LINE = 512;
/** a `:` that ends a label or a `case`/`default` clause head. */
export const LABEL = 1024;
/** a `)` with a statement after it, as in `if (…)`. */
export const HEAD_PAREN = 2048;
/** JSDoc that spans lines, each starting with a `*`; it gets lines of its own and can be realigned. */
export const DOC_BLOCK = 4096;

const wordFlags = new Map<string, number>();
for (const [flag, list] of [
	[
		RESERVED,
		'await break case catch class const continue debugger default delete do else enum export extends finally for function if implements import in instanceof interface let new return switch throw try typeof var void while with yield',
	],
	[
		CONTEXTUAL,
		'abstract accessor as assert asserts async declare from get global infer is keyof module namespace of out override private protected public readonly satisfies set static type unique using',
	],
	[
		MODIFIER,
		'abstract accessor async declare default export get override private protected public readonly set static',
	],
	[
		LEAD,
		'catch class do else enum finally for function global if interface module namespace switch try while with',
	],
	[CONTINUES, 'as extends from implements in instanceof is of satisfies with'],
	[ENDS, 'break continue debugger return void'],
	[HEAD, 'for if while with'],
	[OPENS_BLOCK, 'catch class do else finally global module static try'],
] as const) {
	for (const word of list.split(' ')) {
		wordFlags.set(word, (wordFlags.get(word) ?? 0) | flag);
	}
}

// #endregion

// #region scanning

const isNewline = (c: number): boolean => c === 10 || c === 13 || c === 0x2028 || c === 0x2029;
const isSpace = (c: number): boolean =>
	c === 32 || (c > 8 && c < 14) || (c > 159 && /\s/.test(String.fromCharCode(c)));
const isDigit = (c: number): boolean => c > 47 && c < 58;
const isWord = (c: number): boolean =>
	(c > 96 && c < 123) || (c > 64 && c < 91) || isDigit(c) || c === 95 || c === 36 || (c > 127 && !isSpace(c));

// strings and templates are not here, since a regex runs out of stack on one with millions of escapes
const regexPattern =
	/\/[^\\/[\r\n\u2028\u2029]*(?:(?:\\.|\[[^\\\]\r\n\u2028\u2029]*(?:\\.[^\\\]\r\n\u2028\u2029]*)*\])[^\\/[\r\n\u2028\u2029]*)*\/[\w$]*/y;
const numberPattern = /0[xob]\w*|[\w$.]+(?:(?<=[\d.]e)[-+][\w$.]+)?/iy;
const wordPattern = /#?(?:[\w$]|[^\0-\x7f\s]|\\u(?:\{[^}]*\}?)?)+/y;
// `>` always stands alone, since only what follows tells `>>` from two closing generics
const punctuatorPattern =
	/\.{3}|\?\.(?!\d)|=>|={1,3}|!={0,2}|\+\+|--|\|>|::|(?:\*\*?|<<?|&&?|\|\|?|\?\?)=?|[-+/%^]=|[^]/y;

// #endregion

/** whether a brace pair holds statements or members, each on a line of its own. */
export const isBlock = (kind: string | undefined): boolean => kind === 'block' || kind === 'members';
/** whether a brace pair holds named entries, whose names may be keywords. */
export const isKeyed = (kind: string | undefined): boolean => kind === 'members' || kind === 'object';

export const isComment = (token: Token): boolean =>
	token.kind === 'lineComment' || token.kind === 'blockComment';

/** whether a value can end at `token`, judging by it alone. */
const endsValue = (token: Token): boolean => {
	switch (token.kind) {
		case 'word': {
			return (token.flags & RESERVED) === 0;
		}
		case 'punctuator': {
			switch (token.text) {
				case ')': {
					return (token.flags & HEAD_PAREN) === 0;
				}
				case '}': {
					return token.body === undefined || token.body === 'object';
				}
				case '>': {
					return token.opener >= 0;
				}
				case ']':
				case '++':
				case '--': {
					return true;
				}
				default: {
					return false;
				}
			}
		}
		default: {
			return token.kind !== 'templateHead' && token.kind !== 'templateMiddle';
		}
	}
};

/** an open bracket, or the program itself. */
interface Scope {
	open: number;
	body: Body | undefined;
	/** whether the next token starts a statement, member or property. */
	fresh: boolean;
	/** whether `class` or `interface` announced the next block as members. */
	members: boolean;
	/** whether a `case`/`default` awaits its colon. */
	clause: boolean;
	/** ternaries awaiting their colon. */
	ternaries: number;
	/** for a paren: whether a control keyword precedes it. */
	head: boolean;
	/** each `<` that may still turn out to open type arguments. */
	angles: number[];

	// how deep the scope that each closer would end is, or 0. a `}` outranks parens, so a missing `)` cannot
	// swallow the rest of the file; `)` and `]` never reach past a brace
	brace: number;
	bracket: number;
	paren: number;
}

/**
 * splits JavaScript/TypeScript source into tokens and pairs its brackets.
 *
 * any input is accepted: a bracket without a partner is left unpaired, except that a brace the input ends
 * inside of extends to the end.
 *
 * @param source the source text
 * @returns the tokens, in source order
 */
export const tokenize = (source: string): Token[] => {
	// ignores the space a literal cut off by the end of input would otherwise claim
	const length = source.trimEnd().length;
	const tokens: Token[] = [];
	const scopes: Scope[] = [];
	let pos = 0;
	// the last two tokens that are not comments
	let prev: Token | undefined;
	let prev2: Token | undefined;
	/** whether `prev` is the first word of a statement, member or property. */
	let leading = false;

	const match = (pattern: RegExp): boolean => {
		pattern.lastIndex = pos;
		const matched = pattern.test(source);
		if (matched) {
			pos = pattern.lastIndex;
		}
		return matched;
	};

	/** moves past a string or template's contents, up to what ends them: `quote`, a line break or a `${`. */
	const skipLiteral = (quote: number): void => {
		pos++;
		while (pos < length) {
			const c = source.charCodeAt(pos);
			if (c === 92) {
				// a line continuation takes a whole CRLF
				pos += source.charCodeAt(pos + 1) === 13 && source.charCodeAt(pos + 2) === 10 ? 3 : 2;
			} else if (
				c === quote ||
				(quote === 96 ? c === 36 && source.charCodeAt(pos + 1) === 123 : c === 10 || c === 13)
			) {
				return;
			} else {
				pos++;
			}
		}
		pos = length;
	};

	const enter = (open: number, body: Body | undefined): void => {
		const depth = scopes.length;
		let { brace, bracket, paren } = scopes[depth - 1] ?? { brace: 0, bracket: 0, paren: 0 };
		let head = false;
		switch (tokens[open]?.text) {
			case '(': {
				paren = depth;
				head = prev !== undefined && (prev.flags & HEAD) !== 0;
				break;
			}
			case '[': {
				bracket = depth;
				break;
			}
			default: {
				brace = depth;
				bracket = paren = 0;
			}
		}
		scopes.push({
			open,
			body,
			fresh: true,
			members: false,
			clause: false,
			ternaries: 0,
			head,
			angles: [],
			brace,
			bracket,
			paren,
		});
	};

	const pair = (open: number, close: number): void => {
		tokens[open].closer = close;
		tokens[close].opener = open;
	};

	/**
	 * pairs the last `>` with the innermost candidate, if `next` may follow type arguments as TypeScript sees
	 * it.
	 */
	const closeAngle = (scope: Scope, next: Token | undefined): void => {
		const open = scope.angles[scope.angles.length - 1];
		let close = tokens.length - (next === undefined ? 1 : 2);
		while (isComment(tokens[close])) {
			close--;
		}
		if (open >= close - 1) {
			return;
		}
		if (next !== undefined && open > 0 && endsValue(tokens[open - 1])) {
			const follows =
				next.kind === 'punctuator'
					? !/^[-+!~]/.test(next.text)
					: next.kind.startsWith('template') || (next.flags & CONTINUES) !== 0;
			if (next.newlines > 0) {
				if (!follows || next.text === '[') {
					// on the same line this would be a comparison
					tokens[tokens.length - 2].flags |= ENDS_LINE;
				}
			} else if (!follows) {
				return;
			}
		}
		scope.angles.pop();
		pair(open, close);
	};

	// a `{` after a finished value cannot continue an expression, so it opens a body
	const bodyOf = (scope: Scope, fresh: boolean): Body => {
		let object: boolean;
		if (prev === undefined || (fresh && scope.body === 'block')) {
			object = false;
		} else if (prev.text === 'void') {
			// a return type rather than the operator
			object = prev2 === undefined || !/^(?::|=>|\|)$/.test(prev2.text);
		} else if (prev.kind === 'word') {
			object = (prev.flags & (RESERVED | CONTEXTUAL)) !== 0 && (prev.flags & OPENS_BLOCK) === 0;
		} else {
			object =
				!endsValue(prev) && !(prev.flags & (LABEL | HEAD_PAREN)) && prev.text !== '}' && prev.text !== '=>';
		}
		if (object) {
			return 'object';
		}
		return scope.members ? 'members' : 'block';
	};

	enter(-1, 'block');
	for (;;) {
		const from = pos;
		let newlines = 0;
		let c = source.charCodeAt(pos);
		while (isSpace(c)) {
			if (isNewline(c) && !(c === 10 && source.charCodeAt(pos - 1) === 13)) {
				newlines++;
			}
			c = source.charCodeAt(++pos);
		}
		if (pos >= length) {
			break;
		}

		const start = pos;
		const index = tokens.length;
		const next = source.charCodeAt(pos + 1);
		let scope = scopes[scopes.length - 1];
		let flags = start === from && start > 0 ? ADJACENT : 0;
		let kind: TokenKind = 'punctuator';
		let depth = 0;

		// #region scan
		if (isDigit(c) || (c === 46 && isDigit(next))) {
			kind = 'number';
			match(numberPattern);
		} else if (isWord(c)) {
			kind = 'word';
			do {
				c = source.charCodeAt(++pos);
			} while (isWord(c));
			if (c === 92) {
				pos = start;
				match(wordPattern);
			}
		} else if (c === 34 || c === 39) {
			kind = 'string';
			skipLiteral(c);
			if (source.charCodeAt(pos) === c) {
				pos++;
			} else {
				flags |= ENDS_LINE;
			}
		} else if (
			(c === 47 && next === 47) ||
			(start === 0 && c === 35 && next === 33) ||
			// legacy html-like comments: opaque to the end of the line, which is lossless however they are read
			(c === 60 && source.startsWith('<!--', pos)) ||
			(c === 45 && (newlines > 0 || start === 0) && source.startsWith('-->', pos))
		) {
			kind = 'lineComment';
			flags |= ENDS_LINE;
			while (pos < length && !isNewline(source.charCodeAt(pos))) {
				pos++;
			}
		} else if (c === 47 && next === 42) {
			kind = 'blockComment';
			const end = source.indexOf('*/', pos + 2);
			pos = end < 0 ? length : end + 2;
			if (
				source.startsWith('/**', start) &&
				/^.*(?:[\r\n]+[^\S\r\n]*\*.*)+$/.test(source.slice(start, pos))
			) {
				flags |= DOC_BLOCK;
			}
		} else if (
			c === 96 ||
			(c === 125 && (depth = scope.brace) > 0 && tokens[scopes[depth].open].kind !== 'punctuator')
		) {
			skipLiteral(96);
			const open = source.startsWith('${', pos);
			pos = Math.min(length, pos + (open ? 2 : 1));
			if (c === 96) {
				kind = open ? 'templateHead' : 'template';
			} else {
				kind = open ? 'templateMiddle' : 'templateTail';
			}
		} else if (c === 35 || c === 92) {
			if (match(wordPattern)) {
				kind = 'word';
			}
		} else if (
			c === 47 &&
			(prev === undefined || !endsValue(prev) || (prev.text === 'of' && scope.head)) &&
			// a non-null assertion ends a value too
			!(prev?.text === '!' && prev.flags & ADJACENT && prev2 !== undefined && endsValue(prev2))
		) {
			if (match(regexPattern)) {
				kind = 'regex';
			} else {
				// a regex only for want of a closing `/` on its line, so the line has to end where it does
				flags |= ENDS_LINE;
			}
		}
		if (pos === start) {
			match(punctuatorPattern);
		}
		// #endregion

		const text = source.slice(start, pos);
		if (kind === 'word' && prev?.text !== '.' && prev?.text !== '?.') {
			flags |= wordFlags.get(text) ?? 0;
		}
		const token: Token = { kind, text, flags, newlines, body: undefined, closer: -1, opener: -1 };
		tokens.push(token);
		if (isComment(token)) {
			continue;
		}

		// #region type arguments
		// the token after a `>` decides whether it closes type arguments, by the rule TypeScript uses
		if (prev?.text === '>' && scope.angles.length > 0) {
			closeAngle(scope, token);
		}
		// #endregion

		// #region structure
		const { fresh } = scope;
		scope.fresh = false;
		switch (kind) {
			case 'word': {
				if (text === 'class' || text === 'interface') {
					scope.members ||= (flags & RESERVED) !== 0;
				} else if (fresh && scope.body === 'block' && (text === 'case' || text === 'default')) {
					scope.clause = true;
					scope.ternaries = 0;
				}
				break;
			}
			case 'templateHead': {
				enter(index, undefined);
				break;
			}
			case 'templateMiddle':
			case 'templateTail': {
				pair(scopes[depth].open, index);
				scopes.length = depth;
				if (kind === 'templateMiddle') {
					enter(index, undefined);
				}
				break;
			}
			case 'punctuator': {
				switch (text) {
					case '(':
					case '[': {
						// a method may be named after a keyword, but `new (…)` is a construct signature, and a control keyword
						// more likely means broken code
						if (
							text === '(' &&
							leading &&
							isKeyed(scope.body) &&
							prev!.text !== 'new' &&
							!(prev!.flags & HEAD)
						) {
							prev!.flags &= ADJACENT;
						}
						enter(index, undefined);
						break;
					}
					case '{': {
						token.body = bodyOf(scope, fresh);
						if (token.body !== 'object') {
							scope.members = false;
						}
						enter(index, token.body);
						break;
					}
					case ')':
					case ']':
					case '}': {
						// a `}` has had its depth looked up already
						if (text !== '}') {
							depth = text === ')' ? scope.paren : scope.bracket;
						}
						if (depth > 0) {
							const closed = scopes[depth];
							pair(closed.open, index);
							scopes.length = depth;
							token.body = closed.body;
							if (closed.head) {
								token.flags |= HEAD_PAREN;
							}
							scope = scopes[depth - 1];
							scope.fresh = isBlock(closed.body);
						}
						break;
					}
					case ',':
					case ';': {
						scope.fresh = text === ';' || scope.body !== 'block';
						scope.ternaries = 0;
						if (text === ';') {
							scope.members = false;
							scope.angles.length = 0;
						}
						break;
					}
					case '?': {
						scope.ternaries++;
						break;
					}
					case ':': {
						if (scope.ternaries > 0) {
							scope.ternaries--;
						} else if (scope.clause || (leading && scope.body === 'block')) {
							token.flags |= LABEL;
							scope.clause = false;
							scope.fresh = true;
						}
						// a key, whatever keyword it is spelled like
						if (leading && isKeyed(scope.body)) {
							scope.members = false;
							prev!.flags &= ADJACENT;
						}
						break;
					}
					case '<': {
						scope.angles.push(index);
						break;
					}
					default: {
						if (scope.angles.length > 0 && /^(?:[=!]=|&&|\|\||\?\?|[+*/%])/.test(text)) {
							scope.angles.length = 0;
						}
					}
				}
				break;
			}
			default:
		}
		leading = kind === 'word' && (fresh || (newlines > 0 && prev !== undefined && endsValue(prev)));
		// #endregion
		prev2 = prev;
		prev = token;
	}

	if (prev?.text === '>' && scopes[scopes.length - 1].angles.length > 0) {
		closeAngle(scopes[scopes.length - 1], undefined);
	}
	for (const { open, body } of scopes) {
		if (body !== undefined && open >= 0) {
			tokens[open].closer = tokens.length;
		}
	}
	return tokens;
};
