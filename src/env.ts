import { defineEnvVars } from '@sveltejs/kit/env'

const schemaValidator = <Input, Output = Input>(
	validator: (value: unknown) => { value: Output } | { issues: { message: string }[] },
) =>
	({
		'~standard': {
			version: 1,
			vendor: 'snae',
			validate: validator,
			types: {
				input: 1 as unknown as Input,
				output: 1 as unknown as Output,
			},
		},
	}) as const

export const variables = defineEnvVars({
	PUBLIC_BASE_PATH: {
		public: true,
		static: true,
		schema: schemaValidator<string | undefined>((value) => {
			if (typeof value === 'string' || value === undefined) {
				return { value }
			}

			return { issues: [{ message: 'Expected string or undefined' }] }
		}),
	},
	PUBLIC_FALLBACK_PAGE: {
		public: true,
		static: true,
		schema: schemaValidator<string>((value) => {
			if (typeof value === 'string' && value.startsWith('/') && value.endsWith('.html')) {
				return { value }
			}

			if (value === undefined) {
				return { value: '/200.html' }
			}

			return {
				issues: [{ message: 'Expected string starting with "/" and ending with ".html"' }],
			}
		}),
	},
})
