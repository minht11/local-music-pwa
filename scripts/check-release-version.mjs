import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const current = JSON.parse(readFileSync('release-metadata.json', 'utf8')).version
const previousRef = process.env.RELEASE_BASE_SHA
let previous = '0.0.0'

if (previousRef && !/^0+$/.test(previousRef)) {
	try {
		previous = JSON.parse(
			execFileSync('git', ['show', `${previousRef}:release-metadata.json`], {
				encoding: 'utf8',
			}),
		).version
	} catch {
		previous = '0.0.0'
	}
}

const VERSION = /^(\d+)\.(\d+)\.(\d+)$/

const parse = (version) => {
	const match = VERSION.exec(version)
	if (!match) {
		throw new Error(
			`Invalid release version "${version}". Use MAJOR.MINOR.PATCH, for example 0.1.1.`,
		)
	}
	return match.slice(1).map(Number)
}

const next = parse(current)
const old = parse(previous)
const increased = next.some(
	(part, index) =>
		part > old[index] && next.slice(0, index).every((value, i) => value === old[i]),
)
const decreased = next.some(
	(part, index) =>
		part < old[index] && next.slice(0, index).every((value, i) => value === old[i]),
)

if (decreased) {
	throw new Error(`Release version cannot go backwards (${previous} -> ${current}).`)
}

console.error(`Previous version: ${previous}`)
console.error(`Current version: ${current}`)
console.log(`should_release=${increased}`)
console.log(`version=${current}`)
