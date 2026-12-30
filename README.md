# @oomfware/kempt

keeps your (generated) code presentable.

```sh
npm install @oomfware/kempt
```

kempt accepts whatever JavaScript/TypeScript code is in the wild, canonicalizes the whitespace
around it, and leaves everything else exactly as written.

it's a good option for generated code, where you just want consistent, auditable code without a
heavyweight package.

## usage

```ts
import { format } from '@oomfware/kempt';

const ugly = 'export function add(a,b){const sum=a+b;return sum;}';

console.log(format(ugly));
// export function add(a, b) {
// 	const sum = a + b;
// 	return sum;
// }
```

### options

`format` takes an optional second argument.

```ts
import { format } from '@oomfware/kempt';

format(source, {
	indentWidth: 2, // spaces per indent level (and the width a tab counts as), defaults to 2
	lineWidth: 80, // the column the formatter tries to keep lines within, defaults to 80
	useTabs: true, // indent with tabs rather than spaces, defaults to true
});
```

## what to expect

- **only whitespace changes.** quotes, semicolons, trailing commas and parentheses stay as they are.
- **any input is fine.** code without semicolons keeps its meaning, and code that is cut off or
  broken is laid out as far as its structure can be made out. nothing throws.
- **line breaks can carry over.** statements wrapped by hand outside of brackets stay wrapped, and
  an object stays expanded if its first key is on a new line. everything else breaks by width.
- **blank lines separate statements.** the ones between statements are kept (one at a time), and
  statements that span lines are set apart from their neighbors.
- **JSX is not supported.** it won't throw either, but the result may render differently or no
  longer parse.
