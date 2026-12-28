// node release/version.mjs 1.0.1: gives the package a new version, in each place that names it.
import { readFileSync, writeFileSync } from 'node:fs';

const [next] = process.argv.slice(2);
if (!/^\d+\.\d+\.\d+$/.test(next ?? '')) {
	console.error('Give the new version, such as: node release/version.mjs 1.0.1');
	process.exit(1);
}
const place = (name) => new URL(`../${name}`, import.meta.url);
const { version: now } = JSON.parse(readFileSync(place('package.json'), 'utf8'));
// The lock names the version of the package twice, in its first lines.
const names = { 'package.json': 1, 'package-lock.json': 2, 'nodes/shared/api.ts': 1 };
const written = Object.entries(names).map(([name, times]) => {
	const text = readFileSync(place(name), 'utf8');
	const said = name.endsWith('.ts')
		? [`'n8n/${now}'`, `'n8n/${next}'`]
		: [`"version": "${now}"`, `"version": "${next}"`];
	const parts = text.split(said[0]);
	if (parts.length <= times) throw new Error(`${name} does not name ${now} where it should`);
	return [
		name,
		parts.slice(0, times + 1).join(said[1]) +
			parts
				.slice(times + 1)
				.map((part) => said[0] + part)
				.join(''),
	];
});
for (const [name, text] of written) writeFileSync(place(name), text);
console.log(`${now} is now ${next}`);
