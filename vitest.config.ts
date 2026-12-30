import { defineConfig } from 'vitest/config';

export default defineConfig({
	test: {
		// only this package's own tests, not those of nested checkouts
		dir: 'src',
	},
});
