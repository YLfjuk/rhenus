import { defineConfig } from "vite-plus";

export default defineConfig({
	fmt: {
		useTabs: true,
		tabWidth: 4,
		printWidth: 100,
		semi: true,
		singleQuote: false,
		jsxSingleQuote: false,
		quoteProps: "as-needed",
		bracketSpacing: true,
		trailingComma: "all",
		arrowParens: "always",
		endOfLine: "lf",
		sortImports: {
			ignoreCase: true,
			newlinesBetween: true,
			sortSideEffects: false,
			partitionByComment: false,
			partitionByNewline: false,
			order: "asc",
			customGroups: [
				{
					groupName: "react",
					elementNamePattern: ["react", "react-**"],
				},
				{
					groupName: "scope",
					elementNamePattern: ["rhenus", "rhenus/**", "@rhenus/**"],
				},
			],
			internalPattern: ["@/"],
			groups: [
				"side_effect",
				"builtin",
				"external",
				"react",
				"scope",
				{
					newlinesBetween: false,
				},
				["internal", "subpath"],
				{
					newlinesBetween: false,
				},
				["parent", "sibling", "index"],
				["style", "side_effect_style"],
				"unknown",
			],
		},
		sortPackageJson: {
			sortScripts: false,
		},
		ignorePatterns: [
			"**/routeTree.gen.ts",
			"**/CHANGELOG.md",
			".agents/skills/**",
			".claude/**",
			"pnpm-lock.yaml",
			"skills-lock.json",
		],
	},
	lint: {
		plugins: ["typescript", "unicorn", "oxc", "import", "vitest"],
		categories: {
			correctness: "error",
			suspicious: "error",
		},
		rules: {
			// Mocks here only record calls; the bus already types their arguments.
			"vitest/require-mock-type-parameters": "off",
			"vitest/no-standalone-expect": [
				"error",
				{ additionalTestBlockFunctions: ["it.effect", "it.live"] },
			],
			"vitest/expect-expect": ["error", { assertFunctionNames: ["expect", "expectTypeOf"] }],
		},
		options: {
			typeAware: true,
			typeCheck: true,
		},
	},
});
