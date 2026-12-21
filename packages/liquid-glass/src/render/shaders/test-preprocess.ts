/**
 * Test helper: what the GLSL preprocessor leaves of a shader source, for the
 * few directives the shaders here use: `#define NAME integer`, `#if NAME`,
 * `#if !NAME`, `#else`, `#endif` (nesting allowed). `#version` and `#line`
 * are dropped. Anything else it does not understand throws, so a shader that
 * starts using more cannot slip past the tests that read its effective source.
 */
export function preprocess(source: string): string {
  const defines = new Map<string, number>();
  /** One entry per open `#if`: whether its current branch is kept, and whether `#else` was seen. */
  const stack: Array<{ active: boolean; sawElse: boolean }> = [];
  const kept: string[] = [];
  const active = (): boolean => stack.every((entry) => entry.active);

  for (const line of source.split("\n")) {
    const directive = line.trim();
    if (!directive.startsWith("#")) {
      if (active()) kept.push(line);
      continue;
    }
    let match: RegExpMatchArray | null;
    if (directive.startsWith("#version") || directive.startsWith("#line")) continue;
    if ((match = directive.match(/^#define\s+([A-Z][A-Z0-9_]*)\s+(-?\d+)$/))) {
      if (active()) defines.set(match[1], Number(match[2]));
      continue;
    }
    if ((match = directive.match(/^#if\s+(!?)\s*([A-Z][A-Z0-9_]*)$/))) {
      const value = defines.get(match[2]);
      if (value === undefined) throw new Error(`#if on an undefined name: ${match[2]}`);
      stack.push({ active: match[1] === "!" ? value === 0 : value !== 0, sawElse: false });
      continue;
    }
    if (directive === "#else") {
      const top = stack[stack.length - 1];
      if (!top || top.sawElse) throw new Error("#else without a matching #if");
      top.active = !top.active;
      top.sawElse = true;
      continue;
    }
    if (directive === "#endif") {
      if (!stack.pop()) throw new Error("#endif without a matching #if");
      continue;
    }
    throw new Error(`Preprocessor directive the test helper does not understand: ${directive}`);
  }
  if (stack.length > 0) throw new Error("#if without a matching #endif");
  return kept.join("\n");
}

/** Names of the uniforms a (preprocessed) source declares; an array of N becomes `name[0]`..`name[N-1]`. */
export function declaredUniforms(source: string, defines: Record<string, number> = {}): string[] {
  const names: string[] = [];
  for (const match of source.matchAll(/^\s*uniform\s+\w+\s+(\w+)(?:\[([^\]]+)\])?\s*;/gm)) {
    if (match[2] === undefined) {
      names.push(match[1]);
      continue;
    }
    // Sizes are integers, or a define plus an integer.
    const size = match[2]
      .split("+")
      .map((term) => term.trim())
      .reduce((sum, term) => sum + (/^\d+$/.test(term) ? Number(term) : (defines[term] ?? Number.NaN)), 0);
    if (!Number.isInteger(size)) throw new Error(`Cannot size uniform array ${match[0].trim()}`);
    for (let i = 0; i < size; i += 1) names.push(`${match[1]}[${i}]`);
  }
  return names;
}
