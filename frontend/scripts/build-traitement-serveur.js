/*
 * Construit le script Node du traitement serveur des modèles (extractions BigQuery) :
 * src/serveur/traitement-modele.cli.ts -> backend/src/main/resources/traitement-serveur/traitement-modele.js
 *
 * Le fichier produit est versionné : il doit être reconstruit (npm run build:traitement-serveur) à
 * chaque modification du code des modèles (traitement-modele.pipeline.ts, model-preprocessing,
 * utils), sinon le serveur et l'écran Traitement ne produiraient plus le même fichier.
 */
const path = require('path');
const { execFileSync } = require('child_process');
const esbuild = require('esbuild');

const racine = path.resolve(__dirname, '..');
const sortie = path.resolve(racine, '../backend/src/main/resources/traitement-serveur/traitement-modele.js');
const bouchon = path.resolve(__dirname, 'bouchon-angular.js');

// Contrôle des types d'abord (esbuild ne le fait pas).
execFileSync(process.execPath, [require.resolve('typescript/bin/tsc'), '-p', path.join(racine, 'tsconfig.serveur.json')], { stdio: 'inherit' });

esbuild.build({
  entryPoints: [path.join(racine, 'src/serveur/traitement-modele.cli.ts')],
  outfile: sortie,
  bundle: true,
  platform: 'node',
  target: 'node18',
  format: 'cjs',
  tsconfig: path.join(racine, 'tsconfig.serveur.json'),
  legalComments: 'none',
  banner: { js: '// Fichier généré par frontend/scripts/build-traitement-serveur.js — ne pas modifier.' },
  logLevel: 'warning',
  plugins: [{
    name: 'bouchon-angular',
    setup(build) {
      build.onResolve({ filter: /^@angular\/|^@ngx-translate\// }, () => ({ path: bouchon }));
    }
  }]
}).then(() => {
  console.log('Traitement serveur construit : ' + path.relative(path.resolve(racine, '..'), sortie));
}).catch(() => process.exit(1));
