// Generate public aliases and reviewed display labels only. Never read a deployed environment.
import { readFile } from 'node:fs/promises';
import { configure, compiled } from '../src/landings.mjs';
try {
  const [id, domain, title, path, ...other] = process.argv.slice(2);
  if (other.length || !path) throw Error();
  const pages = JSON.parse(await readFile(path, 'utf8'));
  const app = { id, domain, title, pages };
  const { site } = configure(
    { version: 0, projects: [] },
    JSON.stringify({ ...app, application: true, version: 0, enabled: false }),
    null,
  );
  compiled(site);
  console.log(JSON.stringify(app, null, 2));
} catch {
  console.error('Expected an app alias, test hostname, display title and a validated pages.json path.');
  process.exitCode = 1;
}
