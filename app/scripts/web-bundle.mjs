/**
 * Die Oberfläche als ZIP für den Updater packen: app/www/ -> public/downloads/.
 *
 *   npm run web          (baut erst www/, dann die ZIP)
 *
 * WOZU: Ab v2.0 holt sich die App eine neuere Oberfläche selbst von der
 * Website (public/assets/js/update.js), ohne neue APK. Dafür liegt die
 * Oberfläche als ZIP neben den APKs, und app.json sagt, welche Version es
 * gibt, wo sie liegt und wie ihre Prüfsumme lautet.
 *
 * DAS SKRIPT trägt Adresse und Prüfsumme in public/api/data/app.json unter
 * `web` ein. Die Version (`web.version`) und `web.minBuild` - die kleinste
 * APK, die diese Oberfläche tragen kann - setzt man dort selbst, VOR dem
 * Bauen: die Version steht auch in der ZIP (prepare-www.mjs), und daran
 * erkennt die App, ob sie schon aktuell ist.
 *
 * HOCHLADEN in dieser Reihenfolge: erst die ZIP (nach /downloads/files/),
 * dann app.json. Andersherum fragen Apps nach einer Datei, die es noch
 * nicht gibt - harmlos, sie versuchen es beim nächsten Start wieder.
 */
import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const hier = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(hier, '..');
const www = path.join(appDir, 'www');
const pub = path.resolve(appDir, '..', 'public');
const appJsonPfad = path.join(pub, 'api', 'data', 'app.json');

const pkg = JSON.parse(await readFile(path.join(appDir, 'package.json'), 'utf8'));
const files = String(pkg.trainMaxxing?.files || '');
if (!/^https:\/\/.+\/$/.test(files)) {
  console.error('In package.json fehlt "trainMaxxing.files" (Adresse der Downloads, mit / am Ende).');
  process.exit(1);
}
const appJson = JSON.parse(await readFile(appJsonPfad, 'utf8'));
const version = String(appJson.web?.version || '');
if (!/^\d+(\.\d+)*$/.test(version)) {
  console.error('In app.json fehlt web.version (z. B. "2.0.1") - erst eintragen, dann bauen.');
  process.exit(1);
}
const html = await readFile(path.join(www, 'index.html'), 'utf8');
if (!html.includes(`"webVersion":"${version}"`)) {
  console.error(`www/ ist nicht mit Oberfläche ${version} gebaut - "npm run web" statt nur dieses Skript aufrufen.`);
  process.exit(1);
}

const name = `train-maxxing-web-${version}.zip`;
const ziel = path.join(pub, 'downloads', name);
await mkdir(path.dirname(ziel), { recursive: true });
await rm(ziel, { force: true });
// index.html muss oben in der ZIP liegen, nicht in einem Ordner www/.
execFileSync('zip', ['-q', '-r', '-X', ziel, '.'], { cwd: www, stdio: 'inherit' });
const checksum = createHash('sha256').update(await readFile(ziel)).digest('hex');

appJson.web = {
  version,
  url: files + name,
  checksum,
  minBuild: Number(appJson.web?.minBuild) || 0,
};
await writeFile(appJsonPfad, JSON.stringify(appJson, null, 2) + '\n');
console.log(`${path.relative(path.resolve(appDir, '..'), ziel)} - Oberfläche ${version}, sha256 ${checksum.slice(0, 12)}…`);
console.log(`app.json: web.url = ${files + name}, minBuild ${appJson.web.minBuild || '(nicht gesetzt!)'}`);
