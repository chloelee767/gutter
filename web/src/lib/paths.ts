// Human-friendly labels for absolute paths (file view breadcrumb, palette): repo-relative, Go module cache,
// GOROOT, or ~-shortened.

export interface PathLabel {
  prefix: string | null; // e.g. "$GOROOT", "github.com/foo/bar@v1.2.3", "~"; null when repo-relative
  rest: string; // path after the prefix
}

/** A root-relative path that stays under the root as written: no empty, `.` or `..` segments. */
export function isPlainRelPath(path: string): boolean {
  return path.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..');
}

function decodeModulePath(p: string): string {
  // The module cache escapes upper-case letters as "!" + lower-case.
  return p.replace(/!([a-z])/g, (_, c: string) => c.toUpperCase());
}

function relativeTo(root: string, abs: string): string | null {
  const r = root.endsWith('/') ? root : root + '/';
  return abs.startsWith(r) ? abs.slice(r.length) : null;
}

export function labelPath(absPath: string, roots: { headRoot?: string | null; repoRoot?: string | null } = {}): PathLabel {
  for (const root of [roots.headRoot, roots.repoRoot]) {
    if (!root) continue;
    const rel = relativeTo(root, absPath);
    if (rel !== null) return { prefix: null, rest: rel };
  }

  const mod = absPath.indexOf('/pkg/mod/');
  if (mod >= 0) {
    const inCache = absPath.slice(mod + '/pkg/mod/'.length);
    const toolchain = /^golang\.org\/toolchain@[^/]*?(go\d+(?:\.\d+)*)[^/]*\/(.*)$/.exec(inCache);
    if (toolchain) return { prefix: `$GOROOT (${toolchain[1]})`, rest: toolchain[2] };
    const at = inCache.indexOf('@');
    if (at > 0) {
      const slash = inCache.indexOf('/', at);
      if (slash > 0) return { prefix: decodeModulePath(inCache.slice(0, slash)), rest: inCache.slice(slash + 1) };
    }
  }

  const goroot = /^(.*\/(?:go|libexec|go\d[\w.]*))\/(src\/.*)$/.exec(absPath);
  if (goroot && !goroot[1].includes('/pkg/mod')) return { prefix: '$GOROOT', rest: goroot[2] };

  const home = /^(\/Users\/[^/]+|\/home\/[^/]+)\/(.*)$/.exec(absPath);
  if (home) return { prefix: '~', rest: home[2] };
  return { prefix: null, rest: absPath };
}

export function formatPathLabel(label: PathLabel): string {
  return label.prefix ? `${label.prefix}/${label.rest}` : label.rest;
}

export function basename(path: string): string {
  const i = path.lastIndexOf('/');
  return i >= 0 ? path.slice(i + 1) : path;
}

export function dirname(path: string): string {
  const i = path.lastIndexOf('/');
  return i >= 0 ? path.slice(0, i) : '';
}
