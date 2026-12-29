const assert = require('assert');
const { loadMainFunctions } = require('./load-main-functions');

// Shared fields from `source/shared/common-fields.yaml` must merge into every
// generated JSON Schema and fileClass (respecting `applies_to:` and letting an
// entity's own field of the same name win), without repeating them in each
// entity's DATAMODEL-FULL table.

const {
  loadCommonFields,
  withCommonFields,
  sourceSchemaToJsonSchema,
  sourceSchemaToFileClass,
  regenerateSchemaOutputs,
} = loadMainFunctions(
  [
    'loadCommonFields',
    'withCommonFields',
    'loadCanonicalSchemaSources',
    'validateSourceSchemaDefinition',
    'mergedSchemaForKey',
    'sourceSchemaToJsonSchema',
    'sourceSchemaToFileClass',
    'regenerateSchemaOutputs',
    'metadataMenuFieldType',
    'schemaBaseType',
    'schemaTypeIsNullable',
    'schemaFieldDocType',
    'stableSchemaId',
    'ensureFolderSync',
    'injectGeneratedSection',
    'generatedSectionLosses',
    'generatedSectionLossLines',
    'generateEntityTypesTable',
    'generateEntityDefinitionsSection',
  ],
  {
    WORKSPACE_CONFIG: { schemas: {} },
    SCHEMA_FOLDER_DEFAULT: '00-CORE/Schemas/source',
    SCHEMA_TO_ENTITY_KEY: {},
    ENTITIES: {},
    GENERATED_SECTION_STRUCTURAL_LINES: new Set([
      '', '---', '| Attribute | Value |', '|-----------|-------|',
      '| Field | Required | Type | Allowed Values / Notes |',
      '|-------|----------|------|------------------------|',
    ]),
    obsidian: {
      // Minimal JSON-backed YAML stub for unit tests (valid JSON is valid YAML).
      parseYaml: (text) => JSON.parse(text),
      stringifyYaml: (obj) => `${JSON.stringify(obj)}\n`,
    },
  },
);

const common = [
  {
    name: 'authority',
    type: 'string',
    required: false,
    enum: ['source', 'derived', 'working'],
    description: 'Authority level',
  },
  {
    name: 'generated_at',
    type: 'string',
    format: 'date',
    pattern: '^\\d{4}-\\d{2}-\\d{2}$',
    required: false,
    applies_to: ['knowledge-base', 'reference'],
  },
  {
    name: 'sources',
    type: 'array',
    required: false,
    items: { type: 'string' },
    applies_to: ['reference'],
  },
];

// --- 1. Universal field reaches every entity; scoped fields respect applies_to.
const task = {
  entity: 'task',
  label: 'Task',
  fields: [{ name: 'type', type: 'string', required: true }],
};
const taskWithCommon = withCommonFields(task, common);
const taskNames = taskWithCommon.fields.map((f) => f.name);
assert.strictEqual(JSON.stringify(taskNames), JSON.stringify(['type', 'authority']), 'task gets only universal shared fields');
assert.ok(!('applies_to' in taskWithCommon.fields[1]), 'applies_to must be stripped');

const ref = {
  entity: 'reference',
  label: 'Reference',
  fields: [
    { name: 'type', type: 'string', required: true },
    { name: 'authority', type: 'string', required: false, description: 'Own override' },
  ],
};
const refWithCommon = withCommonFields(ref, common);
assert.strictEqual(
  JSON.stringify(refWithCommon.fields.map((f) => f.name)),
  JSON.stringify(['type', 'authority', 'generated_at', 'sources']),
  'reference gets scoped fields without duplicating shadowed own field',
);
assert.strictEqual(
  refWithCommon.fields.find((f) => f.name === 'authority').description,
  'Own override',
  'entity own field definition must win over shared field',
);

// --- 2. JSON Schema preserves pattern and items from shared fields.
const refJson = sourceSchemaToJsonSchema(refWithCommon);
assert.strictEqual(refJson.properties.generated_at.pattern, '^\\d{4}-\\d{2}-\\d{2}$');
assert.strictEqual(refJson.properties.generated_at.format, 'date');
assert.strictEqual(refJson.properties.sources.items.type, 'string');

// --- 3. End-to-end regenerateSchemaOutputs merges shared/common-fields.yaml.
(async () => {
  const files = new Map([
    [
      '00-CORE/Schemas/source/shared/common-fields.yaml',
      JSON.stringify({ fields: common }),
    ],
    [
      '00-CORE/Schemas/source/task.yaml',
      JSON.stringify({
        entity: 'task',
        label: 'Task',
        location_pattern: '00-CORE/TaskNotes/Tasks/',
        fields: [{ name: 'type', type: 'string', required: true }],
      }),
    ],
    [
      '00-CORE/Schemas/source/reference.yaml',
      JSON.stringify({
        entity: 'reference',
        label: 'Reference',
        location_pattern: 'unenforceable',
        fields: [{ name: 'type', type: 'string', required: true }],
      }),
    ],
  ]);

  const app = {
    vault: {
      getAbstractFileByPath: () => null,
      createFolder: async () => {},
      adapter: {
        exists: async (p) => files.has(p) || [...files.keys()].some((k) => k.startsWith(`${p}/`)),
        read: async (p) => {
          if (!files.has(p)) throw new Error(`missing: ${p}`);
          return files.get(p);
        },
        write: async (p, content) => { files.set(p, content); },
        mkdir: async () => {},
        remove: async (p) => { files.delete(p); },
        list: async (dir) => {
          const prefix = `${dir.replace(/\/$/, '')}/`;
          const direct = [...files.keys()].filter(
            (k) => k.startsWith(prefix) && !k.slice(prefix.length).includes('/'),
          );
          return { files: direct, folders: [] };
        },
      },
    },
  };

  const loadedCommon = await loadCommonFields(app, '00-CORE/Schemas/source');
  assert.strictEqual(loadedCommon.length, 3, 'loadCommonFields reads shared/common-fields.yaml');

  await regenerateSchemaOutputs(app, {});

  const taskSchema = JSON.parse(files.get('00-CORE/Schemas/json-schema/task.schema.json'));
  assert.ok(taskSchema.properties.authority, 'task.schema.json must include universal authority field');
  assert.strictEqual(taskSchema.properties.authority.enum.length, 3);
  assert.ok(!taskSchema.properties.generated_at, 'task.schema.json must not include reference-only field');

  const refSchema = JSON.parse(files.get('00-CORE/Schemas/json-schema/reference.schema.json'));
  assert.ok(refSchema.properties.authority, 'reference.schema.json must include authority');
  assert.ok(refSchema.properties.generated_at, 'reference.schema.json must include generated_at');
  assert.strictEqual(refSchema.properties.generated_at.pattern, '^\\d{4}-\\d{2}-\\d{2}$');
  assert.ok(refSchema.properties.sources, 'reference.schema.json must include sources');

  const refFileClass = files.get('00-CORE/Schemas/fileClasses/reference.md');
  assert.match(refFileClass, /"name":"authority"/, 'fileClass must include shared authority field');
  assert.match(refFileClass, /"name":"generated_at"/, 'fileClass must include scoped generated_at field');

  console.log('schema-common-fields.test.js: ok');
})();
