/*
 * Bouchon des modules Angular pour le traitement serveur (traitement-modele.cli.ts) : le code des
 * modèles n'utilise Angular que pour ses décorateurs (@Injectable) et quelques types importés avec
 * les services. Sans ce bouchon, Node tente une compilation JIT d'Angular et échoue au chargement.
 */
const decorateur = () => (cible) => cible;
const Bidon = class {};
module.exports = new Proxy(
  { __esModule: true, Injectable: decorateur, Component: decorateur, NgModule: decorateur, Directive: decorateur,
    Pipe: decorateur, Input: decorateur, Output: decorateur, HostListener: decorateur, ViewChild: decorateur,
    inject: () => undefined },
  { get: (t, p) => (p in t ? t[p] : Bidon) }
);
