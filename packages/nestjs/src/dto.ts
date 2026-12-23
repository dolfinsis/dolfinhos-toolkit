import 'reflect-metadata';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { toolJsonSchema } from '@dolfinhos/core';
import { zodFromJsonSchema } from '@dolfinhos/connectors';
import { z } from 'zod';

/*
 * Lê os campos dos DTOs da aplicação pelos metadados que os decoradores já
 * deixam na memória. Nada é importado do class-validator nem do
 * @nestjs/swagger: a aplicação usa a versão que quiser, ou nenhuma. Quem
 * valida de verdade continua sendo a aplicação; aqui, na dúvida, aceita.
 */

type JsonSchema = Record<string, any>;
type Class = Function & { prototype: object };
type Field = { schema: JsonSchema; required: boolean };

interface ValidationMeta {
  type: string;
  name?: string;
  propertyName: string;
  constraints?: any[];
  constraintCls?: Function;
  each?: boolean;
}
interface ValidationStorage {
  getTargetValidationMetadatas(target: Function, schema: string, always: boolean, strictGroups: boolean): ValidationMeta[];
  getTargetValidatorConstraints(target: Function): Array<{ name?: string }>;
}
interface TransformStorage {
  findTypeMetadata(target: Function, property: string): { typeFunction?: (...args: unknown[]) => unknown } | undefined;
}

const isZod4 = (value: unknown): value is z.ZodType => Boolean(value && typeof value === 'object' && '_zod' in value);
const isClass = (value: unknown): value is Class => typeof value === 'function' && Boolean(value.prototype);

/** Schema declarado na rota ou no DTO (nestjs-zod), do zod 4 ou do zod 3. `undefined` se não dá para ler. */
export function readSchema(schema: unknown): z.ZodType | undefined {
  if (isZod4(schema)) return schema;
  const vendor = (schema as { '~standard'?: { vendor?: string } } | null | undefined)?.['~standard']?.vendor;
  return vendor === 'zod' ? zodFromJsonSchema(toolJsonSchema(schema as z.ZodType)) : undefined;
}

/** Tipos que o TypeScript registra e que já dizem tudo. */
function primitive(type: unknown): JsonSchema | undefined {
  if (type === String || type === 'string') return { type: 'string' };
  if (type === Number || type === 'number') return { type: 'number' };
  if (type === 'integer') return { type: 'integer' };
  if (type === Boolean || type === 'boolean') return { type: 'boolean' };
  if (type === Date) return { type: 'string', format: 'date-time' };
  return undefined;
}

/** Schema de um parâmetro solto (`@Query('pagina') pagina: number`), pelo tipo declarado. */
export function schemaOfPrimitive(type: unknown): z.ZodType | undefined {
  if (type === Array) return z.array(z.string());
  const schema = primitive(type);
  return schema && zodFromJsonSchema(schema);
}

/** Schema Zod de um DTO. `undefined` quando a classe não declara campos que dê para ler. */
export function schemaOfClass(type: unknown): z.ZodType | undefined {
  if (!isClass(type)) return undefined;
  const own = readSchema((type as unknown as { schema?: unknown }).schema);
  if (own) return own;
  const schema = objectSchema(type, []);
  return schema && zodFromJsonSchema(schema);
}

/** Corpo descrito com `@ApiBody({ type })` ou `@ApiBody({ schema })`, para quando o tipo do parâmetro não ajuda. */
export function schemaOfApiBody(handler: Function): z.ZodType | undefined {
  const list = Reflect.getMetadata('swagger/apiParameters', handler) as Array<{ in?: string; type?: unknown; schema?: JsonSchema; isArray?: boolean }> | undefined;
  const body = list?.find((p) => p.in === 'body');
  if (!body) return undefined;
  if (body.schema && !JSON.stringify(body.schema).includes('"$ref"')) return zodFromJsonSchema(body.schema);
  const many = body.isArray || Array.isArray(body.type);
  const type = unwrap(Array.isArray(body.type) ? body.type[0] : body.type);
  const item = primitive(type) ? zodFromJsonSchema(primitive(type)) : schemaOfClass(type);
  return item && many ? z.array(item) : item;
}

function objectSchema(type: Class, parents: Function[]): JsonSchema | undefined {
  if (parents.includes(type)) return { type: 'object' }; // DTO que contém a si mesmo
  const chain = [...parents, type];
  const fromSwagger = swaggerFields(type, chain);
  const fromValidator = validatorFields(type, chain);
  const names = new Set([...fromSwagger.keys(), ...fromValidator.keys()]);
  if (!names.size) return undefined;
  const properties: Record<string, JsonSchema> = {};
  const required: string[] = [];
  for (const name of names) {
    const a = fromSwagger.get(name);
    const b = fromValidator.get(name);
    // O validador diz o que passa; o swagger completa com o texto e com o que só ele sabe.
    properties[name] = { ...a?.schema, ...b?.schema };
    if (a?.required !== false && b?.required !== false) required.push(name);
  }
  return { type: 'object', properties, required };
}

function typeSchema(type: unknown, parents: Function[]): JsonSchema {
  const simple = primitive(type);
  if (simple) return simple;
  if (type === Array) return { type: 'array' };
  if (!isClass(type) || type === Object) return {};
  return objectSchema(type, parents) ?? { type: 'object' };
}

/** `type: () => Endereco` (o swagger chama a função pelo nome da chave). */
const unwrap = (type: unknown): unknown => (typeof type === 'function' && type.name === 'type' ? (type as () => unknown)() : type);

/** Valores de um enum do TypeScript (sem o mapa inverso dos numéricos) ou de uma lista. */
function enumValues(source: unknown): unknown[] {
  const raw = typeof source === 'function' ? (source as () => unknown)() : source;
  if (Array.isArray(raw)) return raw;
  if (!raw || typeof raw !== 'object') return [];
  return Object.entries(raw).filter(([key]) => !/^\d+$/.test(key)).map(([, value]) => value);
}

const HINTS = ['description', 'format', 'minimum', 'maximum', 'minLength', 'maxLength', 'minItems', 'maxItems'] as const;

function swaggerFields(type: Class, parents: Function[]) {
  const metas = new Map<string, JsonSchema>();
  // Plugin do @nestjs/swagger: escreve os campos numa função estática de cada classe.
  for (let current: any = type; typeof current === 'function' && current !== Function.prototype; current = Object.getPrototypeOf(current)) {
    if (!Object.hasOwn(current, '_OPENAPI_METADATA_FACTORY')) continue;
    for (const [name, meta] of Object.entries<JsonSchema>(current._OPENAPI_METADATA_FACTORY() ?? {})) if (!metas.has(name)) metas.set(name, meta);
  }
  for (const key of (Reflect.getMetadata('swagger/apiModelPropertiesArray', type.prototype) as string[] | undefined) ?? []) {
    const name = key.replace(/^:/, '');
    metas.set(name, { ...metas.get(name), ...Reflect.getMetadata('swagger/apiModelProperties', type.prototype, name) });
  }

  const fields = new Map<string, Field>();
  for (const [name, meta] of metas) {
    const inner = unwrap(meta.type);
    const many = meta.isArray === true || Array.isArray(inner);
    const values = enumValues(meta.enum);
    let schema: JsonSchema;
    if (values.length) schema = { enum: values };
    else if (inner === 'array') schema = { type: 'array', items: meta.items && !meta.items.$ref ? meta.items : {} };
    else if (inner === 'object') schema = { type: 'object', properties: meta.properties ?? {} };
    else schema = typeSchema(unwrap(Array.isArray(inner) ? inner[0] : inner), parents);
    if (many && schema.type !== 'array') schema = { type: 'array', items: schema };
    if (meta.nullable === true) schema = { ...schema, nullable: true };
    for (const hint of HINTS) if (meta[hint] !== undefined) schema = { ...schema, [hint]: meta[hint] };
    fields.set(name, { schema, required: meta.required !== false });
  }
  return fields;
}

/** O que cada validador diz sobre o valor. Os que não estão aqui deixam o tipo declarado valer. */
const VALIDATORS: Record<string, (constraints: any[]) => JsonSchema> = {
  isString: () => ({ type: 'string' }),
  isNumber: () => ({ type: 'number' }),
  isInt: () => ({ type: 'integer' }),
  isBoolean: () => ({ type: 'boolean' }),
  isObject: () => ({ type: 'object' }),
  isDate: () => ({ type: 'string', format: 'date-time' }),
  isDateString: () => ({ type: 'string', format: 'date-time' }),
  isIso8601: () => ({ type: 'string', format: 'date-time' }),
  isEmail: () => ({ type: 'string', format: 'email' }),
  isUrl: () => ({ type: 'string', format: 'uri' }),
  isUuid: () => ({ type: 'string', format: 'uuid' }),
  isEnum: ([entity]) => ({ enum: enumValues(entity) }),
  isIn: ([values]) => ({ enum: enumValues(values) }),
  min: ([minimum]) => ({ minimum }),
  max: ([maximum]) => ({ maximum }),
  minLength: ([minLength]) => ({ minLength }),
  maxLength: ([maxLength]) => ({ maxLength }),
  isLength: ([minLength, maxLength]) => ({ minLength, maxLength }),
};

function validatorFields(type: Class, parents: Function[]) {
  const fields = new Map<string, Field>();
  const storage = (globalThis as { classValidatorMetadataStorage?: ValidationStorage }).classValidatorMetadataStorage;
  if (!storage) return fields;
  const byName = new Map<string, ValidationMeta[]>();
  for (const meta of storage.getTargetValidationMetadatas(type, '', false, false)) byName.set(meta.propertyName, [...(byName.get(meta.propertyName) ?? []), meta]);

  for (const [name, metas] of byName) {
    const declared = Reflect.getMetadata('design:type', type.prototype, name) as unknown;
    const nested = metas.some((m) => m.type === 'nestedValidation');
    // `@Type(() => Item)` diz o que há dentro da lista; sem ele, vale o tipo declarado.
    const inner = transformStorage()?.findTypeMetadata(type, name)?.typeFunction?.() ?? (declared === Array ? undefined : declared);
    let many = declared === Array;
    let item: JsonSchema = typeSchema(inner, parents);
    let list: JsonSchema = {};
    for (const meta of metas) {
      const rule = meta.name ?? (meta.constraintCls ? storage.getTargetValidatorConstraints(meta.constraintCls)[0]?.name : undefined);
      if (meta.each || rule === 'isArray') many = true;
      if (rule === 'arrayMinSize') list = { ...list, minItems: meta.constraints?.[0] };
      if (rule === 'arrayMaxSize') list = { ...list, maxItems: meta.constraints?.[0] };
      const says = rule && Object.hasOwn(VALIDATORS, rule) ? VALIDATORS[rule]!(meta.constraints ?? []) : {};
      // `@IsObject()` junto de `@ValidateNested()` não apaga os campos do DTO de dentro.
      if (!(says.type === 'object' && item.properties)) item = { ...item, ...says };
    }
    if (Array.isArray(item.enum)) {
      if (item.enum.length) delete item.type;
      else delete item.enum;
    }
    if (nested && !Object.keys(item).length) item = { type: 'object' };
    const schema = many ? { type: 'array', items: item, ...list } : item;
    fields.set(name, {
      schema: Object.fromEntries(Object.entries(schema).filter(([, value]) => value !== undefined)),
      required: !metas.some((m) => m.type === 'conditionalValidation'), // @IsOptional e @ValidateIf
    });
  }
  return fields;
}

let transform: TransformStorage | null | undefined;
/** O registro do class-transformer da aplicação (ele não fica no `globalThis`). Sem ele, listas de DTOs ficam sem os campos. */
function transformStorage(): TransformStorage | null {
  if (transform !== undefined) return transform;
  transform = null;
  for (const from of [process.cwd(), process.argv[1] && dirname(process.argv[1])]) {
    if (!from) continue;
    try {
      transform = (createRequire(join(from, 'package.json'))('class-transformer/cjs/storage') as { defaultMetadataStorage: TransformStorage }).defaultMetadataStorage;
      break;
    } catch {
      // Não está instalado a partir daqui.
    }
  }
  return transform;
}
