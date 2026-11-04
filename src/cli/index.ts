import { runCli } from './program.js';
import { openBrowser } from './serve.js';

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

const code = await runCli(process.argv.slice(2), {
  cwd: process.cwd(),
  env: process.env,
  stdout: (text) => process.stdout.write(text + '\n'),
  stderr: (text) => process.stderr.write(text + '\n'),
  readStdin,
  openBrowser: (url) => openBrowser(url, (text) => process.stderr.write(text + '\n')),
});
// A started server keeps the event loop alive; everything else exits now.
if (code !== 0) process.exit(code);
