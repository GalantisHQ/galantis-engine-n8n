// Goes before each release, and stops it while package.json does not name the repository.
// The one place to fill in is `repository.url` in package.json. n8n reads the code there, and npm
// refuses the provenance where it is not the repository the package was built in.
import { readFileSync } from 'node:fs';

const { repository } = JSON.parse(
	readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
);
const url = repository?.url ?? '';
const here = process.env.GITHUB_REPOSITORY;
const wanted = `git+https://github.com/${here ?? '<account>/<repository>'}.git`;

if (here ? url !== wanted : !/^git\+https:\/\/github\.com\/[\w-]+\/[\w.-]+\.git$/.test(url)) {
	console.error(`Not published. Set repository.url in package.json to ${wanted}`);
	process.exit(1);
}
