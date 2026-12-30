import { defineConfig } from 'tsdown';

export default defineConfig({
	entry: {
		index: 'src/index.ts',
	},
	exports: true,
	dts: {
		generator: 'tsrs',
	},
	inputOptions: {
		experimental: {
			attachDebugInfo: 'none',
		},
	},
	outputOptions: {
		comments: { annotation: true, jsdoc: false, legal: false },
	},
});
