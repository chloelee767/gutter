// LSP glob patterns (`*`, `**`, `?`, `{a,b}`, `[a-z]`, `[!a]`) -> RegExp over '/'-separated paths.

export function globToRegExp(glob: string): RegExp {
  let re = '';
  let inGroup = 0;
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    switch (c) {
      case '*':
        if (glob[i + 1] === '*') {
          i++;
          if (glob[i + 1] === '/') {
            i++;
            re += '(?:[^/]*/)*'; // "**/" matches zero or more directories
          } else {
            re += '.*';
          }
        } else {
          re += '[^/]*';
        }
        break;
      case '?':
        re += '[^/]';
        break;
      case '{':
        inGroup++;
        re += '(?:';
        break;
      case '}':
        if (inGroup > 0) {
          inGroup--;
          re += ')';
        } else re += '\\}';
        break;
      case ',':
        re += inGroup > 0 ? '|' : ',';
        break;
      case '[': {
        const end = glob.indexOf(']', i + 1);
        if (end === -1) {
          re += '\\[';
          break;
        }
        let body = glob.slice(i + 1, end);
        if (body.startsWith('!')) body = `^${body.slice(1)}`;
        re += `[${body.replace(/\\/g, '\\\\')}]`;
        i = end;
        break;
      }
      default:
        re += c.replace(/[.+^$()|\\]/g, '\\$&');
    }
  }
  if (inGroup > 0) throw new Error(`unbalanced braces in glob ${glob}`);
  return new RegExp(`^${re}$`);
}
