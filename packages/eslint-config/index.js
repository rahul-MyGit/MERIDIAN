import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default [
    {
        ignores: [
            "packages/db/generated/**",
            "**/dist/**",
            "**/coverage/**",
            "**/.next/**",
            "**/.turbo/**",
        ],
    },
    js.configs.recommended,
    ...tseslint.configs.recommended,
];
