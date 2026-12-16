/*
 * En-têtes de sécurité de serveur-frontend.js (aucune dépendance npm) :
 *   npm run test:serveur
 * Démarre le vrai serveur sur un port libre, avec un build et un backend factices.
 */
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

// Strict-Transport-Security n'est envoyé qu'en HTTPS : vérifié à part.
const EN_TETES_REQUIS = [
  'content-security-policy',
  'x-frame-options',
  'x-content-type-options',
  'referrer-policy',
  'permissions-policy',
  'cross-origin-opener-policy',
  'cross-origin-resource-policy',
  'cross-origin-embedder-policy'
];
const SCRIPT_INLINE = "\n  var a = 'thème';\n";

let dossier;
let backend;
let serveur;
let port;

const portLibre = () => new Promise((resolve) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => {
    const p = s.address().port;
    s.close(() => resolve(p));
  });
});

const requete = (chemin, options = {}) => new Promise((resolve, reject) => {
  http.request({ host: '127.0.0.1', port, path: chemin, ...options }, (res) => {
    res.resume();
    res.on('end', () => resolve(res));
  }).on('error', reject).end();
});

before(async () => {
  dossier = fs.mkdtempSync(path.join(os.tmpdir(), 'serveur-frontend-'));
  // Fins de ligne CRLF : l'empreinte doit porter sur le texte normalisé, comme dans le navigateur.
  fs.writeFileSync(path.join(dossier, 'index.html'),
    `<html><script>${SCRIPT_INLINE.replace(/\n/g, '\r\n')}</script><link onload="this.media='all'"><script src="main.js"></script></html>`);
  fs.writeFileSync(path.join(dossier, 'main.js'), 'void 0;');

  backend = http.createServer((req, res) => {
    res.writeHead(200, { 'X-Powered-By': 'Test', 'x-frame-options': 'SAMEORIGIN' });
    res.end('{}');
  });
  await new Promise((r) => backend.listen(0, '127.0.0.1', r));

  port = await portLibre();
  serveur = spawn(process.execPath, [path.join(__dirname, '..', 'serveur-frontend.js')], {
    env: {
      ...process.env, PORT: String(port), HOST: '127.0.0.1', DIST_DIR: dossier,
      BACKEND_URL: `http://127.0.0.1:${backend.address().port}`, SSL_KEY: '', SSL_CERT: ''
    }
  });
  await new Promise((resolve, reject) => {
    let sortie = '';
    const lire = (d) => { sortie += d; if (sortie.includes('[frontend] http://')) resolve(); };
    serveur.stdout.on('data', lire);
    serveur.stderr.on('data', lire);
    serveur.on('exit', () => reject(new Error(`Serveur arrêté : ${sortie}`)));
  });
});

after(() => {
  serveur?.kill();
  backend?.closeAllConnections?.();
  backend?.close();
  if (dossier) fs.rmSync(dossier, { recursive: true, force: true });
});

for (const [libelle, chemin, options, statut] of [
  ['page', '/', {}, 200],
  ['route Angular', '/une-route', {}, 200],
  ['fichier statique', '/main.js', {}, 200],
  ['fichier absent', '/absent.js', {}, 404],
  ['méthode refusée', '/', { method: 'POST' }, 405],
  ['URL invalide', '/%E0%A4%A', {}, 400],
  ['API', '/api/test', {}, 200]
]) {
  test(`En-têtes de sécurité : ${libelle}`, async () => {
    const res = await requete(chemin, options);
    assert.strictEqual(res.statusCode, statut);
    for (const nom of EN_TETES_REQUIS) assert.ok(res.headers[nom], `${nom} absent`);
    assert.strictEqual(res.headers['x-powered-by'], undefined);
  });
}

test('En-têtes de sécurité : réponse 304', async () => {
  const { headers } = await requete('/');
  const res = await requete('/', { headers: { 'If-None-Match': headers.etag } });
  assert.strictEqual(res.statusCode, 304);
  assert.ok(res.headers['content-security-policy']);
});

test('CSP : scripts inline autorisés par empreinte, jamais par unsafe-inline / unsafe-eval', async () => {
  const csp = (await requete('/')).headers['content-security-policy'];
  const scriptSrc = csp.split('; ').find((d) => d.startsWith('script-src'));
  const empreinte = (s) => `'sha256-${crypto.createHash('sha256').update(s).digest('base64')}'`;
  assert.doesNotMatch(scriptSrc, /unsafe-(inline|eval)/);
  assert.ok(scriptSrc.includes(empreinte(SCRIPT_INLINE)));
  assert.ok(scriptSrc.includes(empreinte("this.media='all'")));
});

test("API : l'en-tête du backend remplace celui du serveur, sans doublon", async () => {
  assert.strictEqual((await requete('/api/test')).headers['x-frame-options'], 'SAMEORIGIN');
});

test('HSTS absent en HTTP simple', async () => {
  assert.strictEqual((await requete('/')).headers['strict-transport-security'], undefined);
});
