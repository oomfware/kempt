import {
	ADJACENT,
	type Body,
	CONTEXTUAL,
	CONTINUES,
	DOC_BLOCK,
	ENDS,
	ENDS_LINE,
	HEAD_PAREN,
	isBlock,
	isComment,
	isKeyed,
	LABEL,
	LEAD,
	MODIFIER,
	RESERVED,
	type Token,
} from './lexer.ts';

// #region gaps

/** what goes before a token: a space, unless a break replaces it. */
export const SPACE = 1;
/** a break when the enclosing bracket is expanded. */
export const SOFT = 2;
/** always a break. */
export const LINE = 4;
/** with a break: a blank line. */
export const BLANK = 8;
/** the token starts a top-level statement or a member, which stands apart when it spans lines. */
export const START = 16;
/** with a start: the statement is an import, which other imports follow closely. */
export const IMPORT = 32;
/** the bits from here on count the indent levels a line starting with the token adds to its frame's. */
export const INDENT_SHIFT = 6;

// #endregion

/** a statement or list item that may wrap at its loosest operators when it does not fit. */
interface Segment {
	/** index past the last token. */
	end: number;
	/** the tokens to wrap before. */
	points: number[];
	/** opener of a trailing bracket that may expand in place of wrapping, or -1. */
	hug: number;
	/** indent levels a wrapped line adds. */
	indent: number;
}

/** a bracket pair, or the program itself. */
export interface Frame {
	kind: Body | 'angle' | 'bracket' | 'paren' | 'template';
	closer: number;

	/** whether the author's layout or a comment requires the pair to expand. */
	forced: boolean;
	/** whether expanding gives any width back. */
	breakable: boolean;
	/** whether to fill lines with items, for long lists of numbers. */
	fill: boolean;
	/** number of separators with an item after them. */
	separators: number;
	/** first token of the second item, or the closer. */
	second: number;
	/** first token of the current item, and in the end of the last one. */
	start: number;
	/** for a parameter list: the `{` or `=>` that has to share the closer's line, or -1. */
	head: number;
}

interface OpenFrame extends Frame {
	/** first token that is not a comment on the opener's line. */
	first: number;
	/** whether the current item is complete, so the next token starts another. */
	done: boolean;
	/** the word that decides what the current statement is. */
	lead: Token | undefined;
	/** whether the current statement has a `=` or `=>`, making any block in it part of an expression. */
	expression: boolean;
	/** whether the current statement belongs to a `case` or `default` clause. */
	clause: boolean;
	/** whether a decorator is being read. */
	decorator: boolean;
	/** for an angle: whether it stands before the value it applies to. */
	prefix: boolean;
	/** ternaries awaiting their colon. */
	ternaries: number;
	/** the most recent parens, which may turn out to be a parameter list. */
	params: Frame | undefined;

	/** whether the author already wrapped the current item. */
	wrapped: boolean;
	/** precedence of the operators in `points`, the loosest so far. */
	precedence: number;
	points: number[];
	/** each `.` that leads a method call in the current operand. */
	chain: number[];
	/** first token of the current operand. */
	operand: number;
	/** first token after the `=` whose value the points are in, or -1. */
	assigned: number;
}

export interface Layout {
	/** the gap before each token. */
	gaps: Uint8Array;
	/** the program itself. */
	root: Frame;
	/** the bracket pair each opener starts. */
	frames: (Frame | undefined)[];
	/** the segment each token starts. */
	segments: (Segment | undefined)[];
}

const UNSET = 99;
const SEQUENCE = 0;
const TERNARY = 1;
const UNION = 4;
const INTERSECTION = 6;

const precedences: Record<string, number> = {
	'?': TERNARY,
	':': TERNARY,
	'??': 2,
	'||': 2,
	'&&': 3,
	'|': UNION,
	'^': 5,
	'&': INTERSECTION,
	'==': 7,
	'===': 7,
	'!=': 7,
	'!==': 7,
	'+': 8,
	'-': 8,
};

const kindOf = (opener: Token): Frame['kind'] => {
	if (opener.body !== undefined) {
		return opener.body;
	}
	switch (opener.text) {
		case '(': {
			return 'paren';
		}
		case '[': {
			return 'bracket';
		}
		case '<': {
			return 'angle';
		}
		default: {
			return 'template';
		}
	}
};

/** whether two characters the author kept apart could scan as one token once they touch. */
const fuses = (a: Token, b: Token): boolean =>
	b.text[0] === '.'
		? a.kind === 'number' || /[.?]$/.test(a.text)
		: /^(?:[\w$\\\x80-\uffff][\w$\\#\x80-\uffff]|\.\d|[-+*/<>=&|?!%^:][-+*/<>=&|?%^:])$/.test(
				a.text[a.text.length - 1] + b.text[0],
			);

/**
 * decides what goes between tokens: the spacing, the breaks that are certain, and those that depend on width.
 *
 * line breaks are only dropped where the code is sure to continue, so statements that rely on automatic
 * semicolon insertion, and code that does not parse, keep them.
 *
 * @param tokens the tokens of the source, with their brackets paired
 * @returns the layout to print
 */
export const analyse = (tokens: Token[]): Layout => {
	const count = tokens.length;
	const gaps = new Uint8Array(count);
	const frames: (Frame | undefined)[] = [];
	const segments: (Segment | undefined)[] = [];
	const stack: OpenFrame[] = [];

	const enter = (kind: Frame['kind'], open: number, closer: number): OpenFrame => {
		const frame: OpenFrame = {
			kind,
			closer,
			forced: false,
			breakable: false,
			fill: kind === 'bracket',
			separators: 0,
			second: closer,
			start: open + 1,
			head: -1,
			first: open + 1,
			done: false,
			lead: undefined,
			expression: false,
			clause: false,
			decorator: false,
			prefix: false,
			ternaries: 0,
			params: undefined,
			wrapped: false,
			precedence: UNSET,
			points: [],
			chain: [],
			operand: open + 1,
			assigned: -1,
		};
		stack.push(frame);
		return frame;
	};

	/** forgets the operators seen so far; a new operand starts at `index`. */
	const resetOperand = (frame: OpenFrame, index: number): void => {
		frame.precedence = UNSET;
		frame.points = [];
		frame.chain = [];
		frame.operand = index;
	};

	const beginItem = (frame: OpenFrame, index: number): void => {
		frame.start = index;
		frame.done = false;
		frame.lead = undefined;
		frame.expression = false;
		frame.decorator = false;
		frame.ternaries = 0;
		frame.params = undefined;
		frame.wrapped = false;
		frame.assigned = -1;
		resetOperand(frame, index);
	};

	/** completes the current item, which ends before `end`. */
	const endItem = (frame: OpenFrame, end: number): void => {
		const { assigned, chain, operand, precedence, start } = frame;
		let { points } = frame;
		if (end <= start) {
			return;
		}
		let last = end - 1;
		while (
			last > start &&
			(tokens[last].text === ';' || tokens[last].text === ',' || isComment(tokens[last]))
		) {
			last--;
		}
		const nested = last > start ? frames[tokens[last].opener] : undefined;
		const hug =
			nested !== undefined && (nested.breakable || tokens[last].body !== undefined)
				? tokens[last].opener
				: -1;
		if (!isBlock(frame.kind)) {
			frame.breakable ||= frame.separators > 0 || points.length > 0 || hug >= 0;
		}
		if (frame.wrapped) {
			return;
		}
		if (points.length > 0) {
			const single = points.length === 1 && precedence > TERNARY;
			if (precedence > TERNARY && assigned >= 0) {
				points = [assigned, ...points];
			}
			// a lone condition in parens aligns its operands
			const aligned =
				frame.kind === 'paren' &&
				frame.separators === 0 &&
				end === frame.closer &&
				precedence > TERNARY &&
				operand === start;
			segments[start] = { end, points, hug: single ? hug : -1, indent: aligned ? 0 : 1 };
		} else if (chain.length > 1) {
			// a head too short to stand alone (`z.string()`) keeps its first call
			points = chain[0] === operand + 1 && tokens[operand].text.length < 3 ? chain.slice(1) : chain;
			segments[start] = { end, points, hug: chain.length === 2 ? hug : -1, indent: 1 };
		}
	};

	/** index of the next token at or after `index` that is not a comment, or the token count. */
	const skipComments = (index: number): number => {
		while (index < count && isComment(tokens[index])) {
			index++;
		}
		return index;
	};

	const root = enter('block', -1, count);
	let prev: Token | undefined;
	/** `prev`, but never a comment, and its index. */
	let sig: Token | undefined;
	let sigIndex = -1;
	/** whether a value ends at `sig`. */
	let value = false;
	/** whether `prev` binds to what follows it. */
	let binds = true;
	/** the first token past `prev` that is not a comment, and its index. */
	let nextIndex = skipComments(0);
	let next: Token | undefined = tokens[nextIndex];

	for (let i = 0; i < count; i++) {
		const token = tokens[i];
		const { closer, flags, kind, opener, text } = token;
		const comment = isComment(token);
		const punctuator = kind === 'punctuator';
		const newlines = token.newlines || Number(((flags | (prev?.flags ?? 0)) & DOC_BLOCK) !== 0);
		// the first token from here on that is not a comment
		const lead = comment ? next : token;
		const leadIndex = comment ? nextIndex : i;
		if (!comment) {
			nextIndex = skipComments(i + 1);
			next = tokens[nextIndex];
		}
		const lineEnds = prev !== undefined && (prev.flags & ENDS_LINE) !== 0;
		let frame = stack[stack.length - 1];
		let gap = 0;

		// #region breaks
		if (opener >= 0) {
			frame = stack.pop()!;
			endItem(frame, i);
			// a shorter list reads better with an item per line
			frame.fill &&= frame.separators > 7;
			frame.forced ||= lineEnds && frame.kind !== 'template';
			if (opener < i - 1 && frame.kind !== 'template') {
				gap = isBlock(frame.kind) ? LINE : SOFT;
			} else if (lineEnds) {
				gap = LINE;
			}
		} else {
			const block = isBlock(frame.kind);
			const blank = newlines > 1 ? BLANK : 0;
			const line = LINE | blank;
			const soft = SOFT | blank;
			let begins = false;
			let indent = 0;
			if (i === frame.first) {
				if (kind === 'lineComment' && newlines === 0 && prev?.text === '{') {
					// a comment on the opener's line stays there
					frame.first++;
				} else {
					begins = true;
					gap = block ? LINE : soft;
					frame.forced ||= lineEnds || (newlines > 0 && frame.kind === 'object');
				}
			} else if (frame.done) {
				// a comment that ends the line belongs to the item before it
				const after = tokens[i + 1];
				if (comment && newlines === 0 && (after === undefined || after.newlines > 0 || after.opener >= 0)) {
					frame.forced = true;
				} else {
					begins = true;
					gap = block ? line : soft;
					frame.forced ||= lineEnds || (comment && newlines > 0);
				}
			} else if (newlines > 0 || lineEnds) {
				if (sigIndex < frame.start || frame.decorator) {
					gap = line;
					frame.forced = true;
				} else if (
					!comment &&
					!lineEnds &&
					isBlock(token.body) &&
					!frame.expression &&
					frame.lead !== undefined &&
					frame.lead.flags & LEAD
				) {
					// a `{` on its own line rejoins its head
				} else if (
					lead === undefined ||
					lead.opener >= 0 ||
					((value || sig!.flags & ENDS) && !continues(lead, frame))
				) {
					begins = true;
					gap = line;
					frame.forced = true;
				} else if (block || comment || lineEnds) {
					gap = LINE;
					indent = 1;
					frame.wrapped = true;
					frame.forced = true;
				}
			}
			if (begins) {
				endItem(frame, i);
				if (i !== frame.first && frame.separators++ === 0) {
					frame.second = i;
				}
				beginItem(frame, i);
				value = false;
				if (block && (frame.kind === 'members' || stack.length === 1)) {
					gap |= START;
					if (lead?.text === 'import' && !/^[(.]/.test(tokens[leadIndex + 1]?.text ?? '')) {
						gap |= IMPORT;
					}
				}
				if (frame.clause) {
					frame.clause = lead?.text !== 'case' && lead?.text !== 'default';
				}
			}
			gap |= (indent + Number(frame.clause)) << INDENT_SHIFT;
		}
		// #endregion

		// #region spacing
		// whether the token binds to what precedes it and to what follows it
		let left = false;
		let right = false;
		let unary = false;
		let postfix = false;
		let ternary = false;
		const callee = value && prev === sig;
		if (comment) {
			// always apart, except from an opener
		} else if (punctuator) {
			switch (text) {
				case ',':
				case ';':
				case ')':
				case ']': {
					left = true;
					break;
				}
				case '.':
				case '?.': {
					left = right = true;
					break;
				}
				case '}': {
					left = opener === i - 1;
					break;
				}
				case '(':
				case '[': {
					const arrow =
						sig?.text === 'async' && closer >= 0 && tokens[skipComments(closer + 1)]?.text === '=>';
					left = !arrow && (callee || (text === '(' && sig?.text === 'import'));
					right = true;
					break;
				}
				case '<': {
					if (closer >= 0) {
						left = sig?.text !== 'async' && (callee || sig?.text === 'function' || sig?.text === 'import');
						right = true;
					}
					break;
				}
				case '>': {
					left = opener >= 0;
					right = left && frame.prefix;
					break;
				}
				case '...':
				case '@':
				case '~': {
					right = unary = true;
					break;
				}
				case '::': {
					left = value;
					right = true;
					break;
				}
				case '!':
				case '++':
				case '--': {
					left = postfix = value && newlines === 0;
					right = unary = !postfix;
					break;
				}
				case '+':
				case '-': {
					// `-?:` in a mapped type
					left = postfix = value && next?.text === '?' && tokens[i + 2]?.text === ':';
					right = unary = !value;
					break;
				}
				case '*': {
					left = postfix = sig?.text === 'function' || sig?.text === 'yield';
					right = unary = !postfix && !value && !/^(?:import|export|type)$/.test(sig?.text ?? '');
					break;
				}
				case '?': {
					// a ternary needs an operand here, and only a member can be an optional method
					left = postfix =
						next === undefined ||
						/^[),:=;}\]]$/.test(next.text) ||
						(next.text === '(' &&
							(next.flags & ADJACENT) !== 0 &&
							isKeyed(frame.kind) &&
							sigIndex === frame.start);
					if (!postfix) {
						frame.ternaries++;
					}
					break;
				}
				case ':': {
					ternary = frame.ternaries > 0;
					left = !ternary;
					if (ternary) {
						frame.ternaries--;
					}
					break;
				}
				default:
			}
			// `>=`, `>>` and the like, which are scanned apart
			left ||= prev?.text === '>' && (flags & ADJACENT) !== 0 && /^(?:>|==?)$/.test(text);
		} else if (kind === 'template' || kind === 'templateHead') {
			left = value;
			right = kind === 'templateHead';
		} else if (kind === 'templateMiddle' || kind === 'templateTail') {
			left = true;
			right = kind === 'templateMiddle';
		}
		if (prev !== undefined) {
			const nestedAngles = opener >= 0 && text === '>' && prev.text === '>';
			if (!(left || binds) || ((flags & ADJACENT) === 0 && !nestedAngles && !comment && fuses(prev, token))) {
				gap |= SPACE;
			}
		}
		binds = right;
		// #endregion

		gaps[i] = gap;
		prev = token;
		if (comment) {
			frame.fill = false;
			continue;
		}

		// #region operators
		const wasValue = value;
		if (kind === 'word') {
			value = !(flags & RESERVED) && !(flags & CONTEXTUAL && tokens[i + 1]?.newlines === 0 && applies(next));
			if (flags & RESERVED && /^(?:return|throw|yield|await|new)$/.test(text)) {
				frame.operand = i + 1;
			} else if (text === 'else') {
				frame.expression = false;
			}
		} else if (punctuator) {
			switch (text) {
				case ')': {
					value = (flags & HEAD_PAREN) === 0;
					break;
				}
				case ']':
				case '}': {
					value = true;
					break;
				}
				case '>': {
					value = opener >= 0 && !frame.prefix;
					break;
				}
				default: {
					value = postfix && text !== '*';
				}
			}
		} else {
			value = kind !== 'templateHead' && kind !== 'templateMiddle';
		}
		if (opener >= 0) {
			frame = stack[stack.length - 1];
		}
		if (frame.fill && kind !== 'number' && text !== ',' && text !== '-') {
			frame.fill = false;
		}
		if (frame.lead === undefined) {
			// skip modifiers and decorators, down to `@a.b(…)`
			frame.decorator =
				text === '@' ||
				(frame.decorator &&
					(text === '.' || sig?.text === '@' || sig?.text === '.' || text === '(' || text === ')'));
			if (!frame.decorator && !(flags & MODIFIER)) {
				frame.lead = token;
			}
		}

		if (punctuator && opener < 0 && closer < 0) {
			const precedence =
				unary || postfix || !wasValue || (text === ':' && !ternary) ? undefined : precedences[text];
			if (precedence !== undefined) {
				if (precedence !== UNION && precedence !== INTERSECTION) {
					// only a union or intersection can be part of a return type
					frame.params = undefined;
				}
				if (precedence < frame.precedence) {
					frame.precedence = precedence;
					frame.points = [];
				}
				if (precedence === frame.precedence) {
					frame.points.push(i);
				}
			} else {
				switch (text) {
					case '=':
					case '=>':
					case ':': {
						if (frame.precedence > TERNARY) {
							resetOperand(frame, i + 1);
							frame.assigned = text === '=' ? i + 1 : -1;
						}
						frame.expression ||= text !== ':';
						if (text === '=') {
							frame.params = undefined;
						} else if (text === '=>' && frame.params !== undefined) {
							frame.params.head = i;
						}
						if (flags & LABEL) {
							// what a label applies to is a statement of its own
							const clause =
								frame.lead?.text === 'case' || frame.lead?.text === 'default' || sig?.text === 'default';
							frame.clause ||= clause;
							if (clause && next?.body !== 'block') {
								frame.done = true;
							} else {
								const { wrapped } = frame;
								beginItem(frame, i + 1);
								frame.wrapped = wrapped;
							}
						}
						break;
					}
					case '.':
					case '?.': {
						const call = tokens[i + 2];
						if (
							tokens[i + 1]?.kind === 'word' &&
							call !== undefined &&
							call.closer >= 0 &&
							/^[(<]$/.test(call.text)
						) {
							frame.chain.push(i);
						}
						break;
					}
					case ',':
					case ';': {
						frame.params = undefined;
						// a comma ends an interface's member, but not a statement
						frame.done =
							text === ';' || !isBlock(frame.kind) || (frame.kind === 'members' && !frame.expression);
						// a comment that ends the input would start a statement of its own if it were wrapped
						if (!frame.done && next !== undefined) {
							if (frame.precedence > SEQUENCE) {
								frame.precedence = SEQUENCE;
								frame.points = [];
							}
							frame.points.push(i + 1);
						}
						break;
					}
					default:
				}
			}
		}
		// #endregion

		// #region brackets
		if (opener >= 0 && closer < 0) {
			if (text === ')') {
				frame.params = frames[opener];
			} else if (token.body !== undefined && completes(token.body, frame)) {
				frame.done = !(
					next !== undefined &&
					(/^(?:;|else|catch|finally)$/.test(next.text) ||
						(next.text === 'while' && frame.lead?.text === 'do'))
				);
			}
		}
		if (closer >= 0) {
			if (isBlock(token.body) && frame.params !== undefined) {
				frame.params.head = i;
				if (!frame.expression || frame.points[0] > frame.params.closer) {
					// what came before was a return type
					resetOperand(frame, i);
				}
			}
			const nested = enter(kindOf(token), i, closer);
			frames[i] = nested;
			nested.prefix = !wasValue && sig?.text !== 'function';
		}
		// #endregion
		sig = token;
		sigIndex = i;
	}

	for (const frame of stack) {
		endItem(frame, count);
	}
	return { frames, gaps, root, segments };
};

/** whether a closing brace completes the statement or member it is in. */
const completes = (body: Body, { expression, kind, lead }: OpenFrame): boolean => {
	if (!isBlock(kind) || expression) {
		return false;
	}
	if (body === 'object') {
		return lead?.text === 'enum';
	}
	return kind === 'members' || (lead !== undefined && ((lead.flags & LEAD) !== 0 || lead.text === '{'));
};

/** whether `next` is something a contextual keyword can apply to. */
const applies = (next: Token | undefined): boolean =>
	next !== undefined && (next.kind !== 'punctuator' || /^(?:[{[*@]|\.{3})$/.test(next.text));

/** whether a line starting with `token` continues the statement or item before it. */
const continues = (token: Token, frame: Frame): boolean => {
	const keyed = isKeyed(frame.kind);
	switch (token.kind) {
		case 'punctuator': {
			return !(keyed ? /^(?:[{}@~!;([<#]|\+\+|--|\.{3})$/ : /^(?:[{}@~!;#]|\+\+|--|\.{3})$/).test(token.text);
		}
		case 'word': {
			return !keyed && (token.flags & CONTINUES) !== 0;
		}
		default: {
			return token.kind === 'template' || token.kind === 'templateHead';
		}
	}
};
