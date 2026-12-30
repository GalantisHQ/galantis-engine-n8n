import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { GalantisEngine, GalantisEngineTrigger, NodeHelpers } from './world.mjs';

const { description } = new GalantisEngine();
const ours = {
	'n8n-nodes-galantis-engine.galantisEngine': description,
	'n8n-nodes-galantis-engine.galantisEngineTool': { ...description, name: 'galantisEngineTool' },
	'n8n-nodes-galantis-engine.galantisEngineTrigger': new GalantisEngineTrigger().description,
};
const folder = new URL('../examples/', import.meta.url);

for (const file of readdirSync(folder)) {
	const workflow = JSON.parse(readFileSync(new URL(file, folder), 'utf8'));

	test(`${file}: every field of ours exists, and none that is needed is empty`, () => {
		const nodes = workflow.nodes.filter(({ type }) => type.startsWith('n8n-nodes-galantis-engine'));
		assert.ok(nodes.length > 1);
		for (const node of nodes) {
			const type = ours[node.type];
			assert.ok(type, node.type);
			const taken = NodeHelpers.getNodeParameters(
				type.properties,
				node.parameters,
				false,
				false,
				node,
				type,
			);
			for (const name of Object.keys(node.parameters))
				assert.ok(
					name in taken || isDefault(type, name, node.parameters[name]),
					`${node.name}: ${name}`,
				);
			const known = type.properties.filter(({ name }) => name === 'options').flatMap(names);
			for (const name of Object.keys(node.parameters.options ?? {}))
				assert.ok(known.includes(name), `${node.name}: ${name}`);
			const issues = NodeHelpers.getNodeParametersIssues(type.properties, node, type);
			assert.equal(issues, null, `${node.name}: ${JSON.stringify(issues)}`);
		}
	});

	test(`${file}: every line ends at a node, and no key stands in it`, () => {
		const all = new Set(workflow.nodes.map(({ name }) => name));
		assert.equal(all.size, workflow.nodes.length);
		for (const [from, kinds] of Object.entries(workflow.connections)) {
			assert.ok(all.has(from), from);
			for (const { node } of Object.values(kinds).flat(2)) assert.ok(all.has(node), node);
		}
		assert.ok(workflow.nodes.every((node) => node.credentials === undefined));
		assert.equal(workflow.active, false);
	});
}

function names(property) {
	return property.options.map(({ name }) => name);
}

function isDefault(type, name, value) {
	return type.properties.some(
		(one) => one.name === name && JSON.stringify(one.default) === JSON.stringify(value),
	);
}
