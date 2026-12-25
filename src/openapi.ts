// Reads the parts of an OpenAPI 3.x JSON document this tool checks: servers, paths, methods, query parameters.
type Json = Record<string, any>;
/** allowed: values a {variable} in the URL may take, when the spec limits them. */
export interface Server { url: string; allowed: Record<string, string[]> }
export interface QueryParam { name: string; required: boolean; deepObject: boolean }
/** Something about the query the spec does not let us read. needed: a request may be wrong without it. */
export interface Gap { reason: string; needed: boolean }
export interface Operation { method: string; servers: Server[]; query: QueryParam[]; gaps: Gap[] }
/** servers: where the path lives unless an operation says otherwise. known: every server named for it at any level. */
export interface Route { template: string; servers: Server[]; known: Server[]; operations: Map<string, Operation>; unresolved?: string }

const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'];

export class SpecError extends Error {}

export function readSpec(text: string): Route[] {
  let spec: Json;
  try { spec = JSON.parse(text.replace(/^\uFEFF/, '')); } catch (e) { throw new SpecError(`the spec is not valid JSON (${(e as Error).message}). YAML is not supported.`); }
  if (typeof spec?.openapi !== 'string' || !spec.openapi.startsWith('3.')) throw new SpecError('only OpenAPI 3.x JSON is supported (Swagger 2.0 is not)');
  if (!spec.paths || typeof spec.paths !== 'object' || !Object.keys(spec.paths).some((p) => p.startsWith('/'))) throw new SpecError('the spec has no paths, so there is nothing to compare with');

  const resolve = (node: any, seen: string[] = []): { value?: any; problem?: string } => {
    const ref = node?.$ref;
    if (typeof ref !== 'string') return { value: node };
    if (!ref.startsWith('#/')) return { problem: `external $ref ${ref}` };
    if (seen.includes(ref)) return { problem: `circular $ref ${ref}` };
    let at: any = spec;
    for (const key of ref.slice(2).split('/')) at = at?.[decodeURIComponent(key).replaceAll('~1', '/').replaceAll('~0', '~')];
    return at === undefined ? { problem: `missing $ref ${ref}` } : resolve(at, [...seen, ref]);
  };

  /** The servers one level declares, or undefined when it declares none and the level above applies. */
  const serversAt = (level: any): Server[] | undefined => {
    if (!Array.isArray(level?.servers) || !level.servers.length) return undefined;
    return level.servers.filter((s: any) => typeof s?.url === 'string').map((s: Json) => ({
      url: s.url,
      allowed: Object.fromEntries(Object.entries<any>(s.variables ?? {}).filter(([, v]) => Array.isArray(v?.enum) && v.enum.length).map(([name, v]) => [name, v.enum.map(String)])),
    }));
  };
  const rootServers = serversAt(spec) ?? [{ url: '/', allowed: {} }];

  /** Whether a query parameter's schema is an object, which spreads into names of its own. */
  const isObject = (node: any, depth = 0): boolean | string => {
    const { value: schema, problem } = resolve(node);
    if (problem) return problem;
    if (([] as string[]).concat(schema?.type ?? []).includes('object') || schema?.properties) return true;
    if (depth > 5) return false;
    const parts = [schema?.allOf, schema?.oneOf, schema?.anyOf].filter(Array.isArray).flat().map((part) => isObject(part, depth + 1));
    return parts.includes(true) || (parts.find((part) => typeof part === 'string') ?? false);
  };

  const readParameters = (...lists: any[]): { params: Map<string, QueryParam>; gaps: Gap[] } => {
    const params = new Map<string, QueryParam>(), gaps: Gap[] = [];
    for (const list of lists) {
      if (list === undefined) continue;
      if (!Array.isArray(list)) { gaps.push({ reason: 'the "parameters" entry in the spec is not a list', needed: true }); continue; }
      // Operation parameters come last and override path-level ones with the same name.
      for (const node of list) {
        const { value: p, problem } = resolve(node);
        if (problem) { gaps.push({ reason: problem, needed: true }); continue; }
        if (typeof p?.name !== 'string' || typeof p.in !== 'string') { gaps.push({ reason: 'a parameter in the spec has no name or location', needed: true }); continue; }
        if (p.in !== 'query') continue;
        const required = p.required === true;
        const object = (p.style ?? 'form') === 'form' && (p.explode ?? true) && isObject(p.schema);
        if (object) gaps.push({ reason: object === true ? `"${p.name}" is an object spread across the query` : `the schema of "${p.name}" could not be read: ${object}`, needed: required });
        else params.set(p.name, { name: p.name, required, deepObject: p.style === 'deepObject' });
      }
    }
    return { params, gaps };
  };
  const schemes: Json = spec.components?.securitySchemes ?? {};

  return Object.entries<Json>(spec.paths).filter(([p]) => p.startsWith('/')).map(([template, raw]) => {
    const { value: item, problem } = resolve(raw);
    const operations = new Map<string, Operation>();
    if (problem) return { template, servers: rootServers, known: rootServers, operations, unresolved: problem };
    const servers = serversAt(item) ?? rootServers;
    for (const method of METHODS) {
      const op = item?.[method];
      if (!op) continue;
      const { params, gaps } = readParameters(item.parameters, op.parameters);
      for (const requirement of op.security ?? spec.security ?? []) {
        for (const id of Object.keys(requirement)) {
          const { value: scheme, problem } = resolve(schemes[id]);
          if (problem) gaps.push({ reason: `the security scheme "${id}" could not be read: ${problem}`, needed: false });
          if (scheme?.type === 'apiKey' && scheme.in === 'query' && !params.has(scheme.name)) params.set(scheme.name, { name: scheme.name, required: false, deepObject: false });
        }
      }
      operations.set(method.toUpperCase(), { method: method.toUpperCase(), servers: serversAt(op) ?? servers, query: [...params.values()], gaps });
    }
    const known = [...new Set([...rootServers, ...servers, ...[...operations.values()].flatMap((op) => op.servers)])];
    return { template, servers, known, operations };
  });
}
