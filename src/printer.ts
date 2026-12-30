import { BLANK, type Frame, IMPORT, INDENT_SHIFT, type Layout, LINE, SOFT, SPACE, START } from './layout.ts';
import { DOC_BLOCK, isComment, LABEL, type Token } from './lexer.ts';
import type { KemptOptions } from './options.ts';

/** a bracket pair being printed. */
interface Level {
	frame: Frame;
	/** indent of the pair's contents. */
	indent: number;
	expanded: boolean;
	/** whether the pair is inside a template literal, where width never causes a break. */
	rigid: boolean;
	/** whether a statement has started. */
	started: boolean;
	/** position in the output of the break before the current statement, or -1 for the first. */
	slot: number;
	/** the line the current statement starts on, past its leading comments, or -1 while in those. */
	line: number;
	/** whether the current statement is an import. */
	imports: boolean;
}

/**
 * renders tokens to text, breaking lines that would exceed {@link KemptOptions.lineWidth}.
 *
 * @param tokens the tokens to print
 * @param layout the layout to follow
 * @param options the rendering options
 * @returns the formatted text
 */
export const print = (tokens: Token[], layout: Layout, options: Required<KemptOptions>): string => {
	const { frames, gaps, segments } = layout;
	const { indentWidth, lineWidth, useTabs } = options;
	const count = tokens.length;
	if (count === 0) {
		return '';
	}

	// #region measuring

	// totals from each token to the end, so a range is a subtraction: its width on one line, and its certain breaks
	const widths = new Int32Array(count + 1);
	const breaks = new Int32Array(count + 2);
	/**
	 * where a line that includes the previous token ends at the latest: at a certain break or a multi-line
	 * token.
	 */
	const ends = new Int32Array(count + 2).fill(count);
	for (let i = count - 1; i >= 0; i--) {
		const { text } = tokens[i];
		const newline = text.indexOf('\n');
		const breaksLine = (gaps[i] & LINE) !== 0;
		widths[i] = widths[i + 1] + (gaps[i] & SPACE) + (newline < 0 ? text.length : newline);
		breaks[i] = breaks[i + 1] + Number(breaksLine);
		if (newline >= 0) {
			ends[i + 1] = i + 1;
		}
		ends[i] = breaksLine ? i : ends[i + 1];
	}

	/** width of the line from one token up to another, or to where it ends anyway. */
	const measure = (from: number, to: number): number =>
		widths[from] - widths[Math.min(to, ends[from + 1])] - (gaps[from] & SPACE);
	const hasBreak = (from: number, to: number): boolean => breaks[from] > breaks[to];
	// #endregion

	const out: string[] = [];
	const indents: string[] = [];
	const levels: Level[] = [];
	/** for each token to wrap before: the indent of its line, plus one. */
	const wraps = new Int32Array(count + 1);
	let column = 0;
	let line = 0;
	let lineIndent = 0;

	const newline = (indent: number, separator = '\n'): void => {
		if (out.length > 0) {
			out.push(separator);
			line++;
		}
		out.push((indents[indent] ??= useTabs ? '\t'.repeat(indent) : ' '.repeat(indent * indentWidth)));
		lineIndent = indent;
		column = indent * indentWidth;
	};

	/** starts a statement on the line just begun, after a blank line if it follows the imports. */
	const startStatement = (level: Level, imports: boolean): void => {
		level.slot = level.started ? out.length - 2 : -1;
		if (level.imports && !imports) {
			out[level.slot] = '\n\n';
		}
		level.started = true;
		level.imports = imports;
		level.line = -1;
	};

	/** sets a statement that spans lines apart from the one before it; returns whether it does. */
	const endStatement = (level: Level): boolean => {
		const tall = level.line >= 0 && line > level.line && !level.imports;
		if (tall && level.slot >= 0) {
			out[level.slot] = '\n\n';
		}
		return tall;
	};

	/** whether `[from, to)` directly contains an object or array. */
	const hasLiteral = (from: number, to: number): boolean => {
		for (let i = from; i < to; i++) {
			if (tokens[i].closer >= 0) {
				if (tokens[i].text === '{' || tokens[i].text === '[') {
					return true;
				}
				i = tokens[i].closer;
			}
		}
		return false;
	};

	/** decides whether the pair opened by the token at `open`, just printed, expands. */
	const expands = (open: number, { frame, rigid }: Level): boolean => {
		const { closer, head, second, separators, start } = frame;
		if (closer === open + 1 || frame.forced) {
			return frame.forced;
		}
		const available = lineWidth - column + 1;
		const listlike = frame.kind === 'object' || frame.kind === 'angle';
		if (hasBreak(open + 1, closer + 1)) {
			if (listlike) {
				return true;
			}
			// a block that is the last or the only the first item expands in place of the pair
			if (!hasBreak(open + 1, start)) {
				return separators > 0 && !rigid && measure(open, closer) > available;
			}
			return hasBreak(second, closer + 1);
		}
		if (rigid || !(frame.breakable || frame.kind === 'object' || head >= 0)) {
			return false;
		}
		// closers that follow on the same line have to fit too; the limit keeps deep nesting linear
		let end = closer + 1;
		if (head >= 0) {
			end = head + 1;
		} else {
			while (end < count && end < closer + 8 && !(gaps[end] & LINE) && /^[),;\]]$/.test(tokens[end].text)) {
				end++;
			}
		}
		if (measure(open, end) <= available) {
			return false;
		}
		if (listlike || frame.fill || head >= 0) {
			return true;
		}
		// a trailing bracket may expand in place of the pair
		const last = tokens[closer - 1].text === ',' ? closer - 2 : closer - 1;
		const { opener, text } = tokens[last];
		if (opener <= open || opener + 1 >= last || measure(open, opener + 1) > available) {
			return true;
		}
		if (text !== '}' && !frames[opener]!.breakable) {
			return true;
		}
		if (text !== '}' && text !== ']') {
			return separators > 0 || segments[start] !== undefined;
		}
		return separators > 0 && (opener < start || hasLiteral(open + 1, start));
	};

	const enter = (frame: Frame, indent: number, rigid: boolean): Level => {
		const level: Level = {
			frame,
			indent,
			expanded: true,
			rigid,
			started: false,
			slot: -1,
			line: -1,
			imports: false,
		};
		levels.push(level);
		return level;
	};

	enter(layout.root, 0, false);
	for (let i = 0; i < count; i++) {
		const token = tokens[i];
		const { closer, opener, text } = token;
		const gap = gaps[i];
		let level = levels[levels.length - 1];
		const previous = tokens[i - 1];
		const first = previous === undefined || previous.closer >= 0;

		// #region gap
		let breaksLine = (gap & LINE) !== 0 || ((gap & SOFT) !== 0 && level.expanded);
		if (breaksLine && level.frame.fill && !first && opener < 0) {
			breaksLine = column + measure(i, i + 2) + 1 > lineWidth;
		}
		if (breaksLine) {
			let blank = !first && (gap & BLANK) !== 0;
			if (gap & START || opener >= 0) {
				const tall = endStatement(level);
				blank ||= tall && opener < 0;
			}
			newline(level.indent + (opener >= 0 ? -1 : gap >> INDENT_SHIFT), blank ? '\n\n' : '\n');
			if (gap & START) {
				startStatement(level, (gap & IMPORT) !== 0);
			}
		} else if (wraps[i] > 0) {
			newline(wraps[i] - 1);
		} else if (gap & SPACE) {
			out.push(' ');
			column++;
		}
		if (opener >= 0) {
			levels.pop();
			level = levels[levels.length - 1];
		}
		// #endregion

		const segment = segments[i];
		if (
			segment !== undefined &&
			!level.rigid &&
			(breaksLine || (previous !== undefined && (previous.flags & LABEL) !== 0))
		) {
			const { end, hug, indent, points } = segment;
			if (column + measure(i, end) > lineWidth && (hug < 0 || column + measure(i, hug + 1) > lineWidth)) {
				for (const point of points) {
					wraps[point] = lineIndent + indent + 1;
				}
			}
		}
		if (level.line < 0 && !isComment(token)) {
			level.line = line;
		}

		// #region text
		const lines = text.includes('\n') ? text.split(/\r\n|\r|\n/) : undefined;
		if (lines === undefined) {
			out.push(text);
			column += text.length;
		} else if (token.flags & DOC_BLOCK) {
			out.push(lines[0].trimEnd());
			for (const part of lines.slice(1)) {
				newline(lineIndent);
				out.push(' ', part.trim());
			}
			column += 1 + lines[lines.length - 1].trim().length;
		} else {
			out.push(text);
			column = lines[lines.length - 1].length;
			line++;
		}
		// #endregion

		if (closer >= 0) {
			const frame = frames[i]!;
			const nested = enter(frame, lineIndent + 1, level.rigid || frame.kind === 'template');
			nested.expanded = expands(i, nested);
		}
	}
	for (const level of levels) {
		endStatement(level);
	}
	return out.join('').trimEnd() + '\n';
};
