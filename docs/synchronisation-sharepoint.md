# Synchronisation SharePoint

Écran : **Configuration > Synchronisation SharePoint** (administrateurs de l'entreprise), deux onglets :

- **Suivi OP** : les lignes sont chargées dans le **suivi des compenses OP** de l'écran Banque ;
- **OP GU1** et ses copies (bouton **+ Onglet** ou **Dupliquer**) : les fichiers Excel du jour, rangés par pays, sont traités par le modèle de l'onglet puis chargés dans les **opérations bancaires** (modèle bancaire) ou déposés dans le **dossier surveillé** (modèle de réconciliation) — voir plus bas.

La connexion Microsoft (application Entra ID) se saisit dans l'onglet Suivi OP et sert aux deux onglets.

## Onglet Suivi OP : fonctionnement

1. Pour chaque lien configuré, l'application identifie le site SharePoint (ex. `https://intouchgroup.sharepoint.com/sites/INTRANETTEST/...`) et y recherche, dans toutes les bibliothèques, les classeurs Excel dont le nom contient le **motif** (ex. `SN_SUIVI_OPS`).
2. Le **dernier fichier** est retenu : mois `AAAAMM` le plus récent dans le nom (`202611_SN_SUIVI_OPS.xlsx`), puis date de modification.
3. Les feuilles **Compense client** et **Compense fournisseur** sont lues (noms modifiables ; casse et accents ignorés). La ligne d'en-tête est cherchée dans les 20 premières lignes :
   - client : Date, Code agence, Banque, Compte bancaire, Montant, Mode de paiement, Référence, ID ticket ;
   - fournisseur : Date, Service, Réseau, Banque, Compte bancaire, Montant, Référence, ID ticket.
   Les colonnes « Code » et « Code pays » n'ont pas d'équivalent dans le suivi et sont ignorées.
4. **Reprise** : pour chaque feuille, la dernière ligne chargée et son empreinte (clé de doublon) sont mémorisées. Le passage suivant commence à la ligne qui suit. Si cette ligne a bougé (insertion ou suppression au-dessus), la feuille est relue entièrement.
5. Seules les lignes **du mois du fichier** (mois du nom, à défaut mois en cours) sont chargées. Une ligne sans date ou sans montant n'est pas chargée et sera relue au passage suivant.
6. **Doublons** : même règle que l'import manuel du suivi (référence, ou date + agence/service + montant + banque sans référence) ; une ligne déjà présente n'est jamais rechargée.
7. Quand un nouveau fichier apparaît (nouveau mois), la lecture repart du début de ce fichier.

Le job vérifie chaque minute si une **heure de lancement** est atteinte (heure du serveur). Un créneau n'est lancé qu'une fois, même si plusieurs backends partagent la base. Chaque exécution (automatique ou manuelle) est visible dans l'historique de l'écran.

Boutons par lien : **Tester** (montre le fichier trouvé et les lignes qui seraient chargées, sans rien enregistrer), **Synchroniser maintenant**, **Réinitialiser le curseur** (relire tout le fichier ; les lignes déjà chargées sont écartées comme doublons).

## Onglet OP GU1 : fichiers du jour → opérations bancaires

Automatise « Banque > Traitement automatique avec le modèle OPGU1, puis **Charger** ».

Arborescence attendue : `OPGU1` › un sous-dossier par pays (`SN`, `GA`, `CM`…) › sous-dossier du mois › fichier daté du jour.

1. **Lien** : le même lien que pour Suivi OP suffit (page du site, ex. `https://intouchgroup.sharepoint.com/sites/INTRANETTEST/SitePages/OPERATION-SENEGAL.aspx`) : il identifie le site, où le dossier **`OPGU1`** (nom modifiable) est cherché à la racine des bibliothèques, puis par la recherche. Un lien direct vers le dossier (vue de la bibliothèque `...AllItems.aspx?id=...`, OneDrive `/my?id=...`) ou un lien de partage `/:f:/` est pris tel quel.
2. Chaque sous-dossier est un pays (code déduit du nom : `SN`, `SENEGAL` → `SN`). On y lit les fichiers posés directement et ceux du **sous-dossier du mois** en cours, reconnu sous les formes `202611`, `2026-11`, `11-2026`, `Novembre 2026`, `NOV`, `11 - Novembre`, `11` (une année présente dans le nom doit être l'année en cours).
3. Les classeurs Excel (`.xlsx`, `.xlsm`, `.xls`) dont le **nom porte la date du jour** sont pris : `AAAAMMJJ`, `AAAA-MM-JJ`, `JJ-MM-AAAA` (séparateurs `-`, `_` ou `.`). Un texte supplémentaire peut être exigé dans le nom (champ facultatif).
4. Le **modèle** (par défaut le modèle dont le nom, le motif ou l'identifiant contient `OPGU1`, modèle bancaire en priorité) est appliqué comme à l'écran :
   - lecture de la première feuille, ligne d'en-tête détectée dans les 20 premières lignes ;
   - **normalisation** : colonnes équivalentes renommées vers celles du modèle (cellule vide complétée par l'équivalent suivant, conditions d'équivalence) ;
   - **filtres de lignes** du modèle (valeurs exactes et conditions par valeur) ;
   - colonne **PAYS** = code du pays déduit du nom du sous-dossier (ex. `SENEGAL` → `SN`) ; colonne **ENV** si le modèle la déclare.
   Un modèle qui utilise d'autres étapes (formats, concaténations, calculs, renommages de valeurs ou de colonnes, doublons entre colonnes, règles de colonnes, filtre des colonnes exportées) est **refusé** avec un message, pour ne pas charger un résultat différent de l'écran.
5. Le résultat est chargé par l'import des opérations bancaires (mêmes en-têtes que le bouton Charger). Les lignes **déjà présentes** sont **écartées** et comptées comme doublons ; les lignes rejetées par l'import (pays inconnu, montant ou date invalides…) sont signalées.

Boutons : **Tester** (fichiers du jour par pays et lignes retenues par le modèle, rien n'est chargé), **Lancer maintenant** (le champ **Date** à côté choisit le jour traité, aujourd'hui par défaut, jamais dans le futur ; le rattrapage remonte avant cette date, et les dates déjà chargées restent passées), **Dupliquer** (copie désactivée, à adapter : autre modèle, autre dossier), **Supprimer l'onglet**. Chaque onglet a son propre historique.

**Pays déjà chargé** : quand les fichiers d'une date ont été traités sans erreur pour un pays, le pays est mémorisé pour cette date (`sharepoint_opgu1_chargement`) et n'est plus retraité pour elle (ni par le job, ni par les relances, ni par « Lancer maintenant »).

**Mail après chargement** (case « Mail après chargement », active par défaut) : après une exécution (job, relance ou « Lancer maintenant », jamais un test), un mail est envoyé **par pays ayant reçu de nouvelles lignes** (les fichiers ne contenant que des doublons ne déclenchent rien). Destinataires : utilisateurs actifs avec une adresse e-mail dont le profil fait partie des **profils destinataires** de l'onglet et couvre le pays (pays attribué au profil, ou GNL = tous les pays). Sans choix, les profils dont le nom contient « réconciliation » et « banque » sont utilisés. Le mail liste par date les fichiers, les opérations chargées, les doublons écartés et le lien vers l'écran Banque. Le bilan (« Mail SN envoyé à 3 destinataire(s) », ou l'erreur d'envoi) figure dans le rapport et l'historique ; une erreur d'envoi n'annule pas le chargement. Sans SMTP configuré (cas de l'environnement de test), le mail est imprimé dans la console du backend.

**Rattrapage des jours antérieurs** : chaque exécution part de J et remonte les **N jours précédents** (réglage « Rattrapage », 7 par défaut, 0 = J seulement, 31 au plus). Pour chaque pays, les dates de cette période pas encore chargées sont cherchées (dossier pays et sous-dossiers des mois concernés) ; un fichier arrivé en retard est donc traité à l'exécution suivante. Le rapport affiche ces dates (badge jj/MM) et, sur la ligne de J, les jours antérieurs toujours sans fichier. Ces jours sans fichier (week-end, jour férié) ne bloquent pas l'arrêt des relances : seul J compte pour « tous les pays chargés ».

**Planification et relances** : le job lance l'onglet aux **heures de lancement** (même mécanisme que Suivi OP). Avec **Relancer toutes les** 15 min / 30 min / 1 h / 2 h / 3 h / 4 h, il relance ensuite à cet intervalle, **jusqu'à** l'heure de fin (18:00 par défaut), tant qu'un pays n'a pas son fichier du jour. Dès que tous les pays sont chargés, plus aucune relance ce jour-là. Une relance qui ne trouve rien de nouveau n'ajoute pas de ligne à l'historique (la dernière exécution reste visible dans « Dernier chargement »).

**Modèle de réconciliation** (non bancaire) : le fichier traité (colonnes du modèle, filtres, PAYS/ENV) est écrit en CSV `;` UTF-8 dans le dossier surveillé de l'entreprise, sous-dossier **partenaires** (celui de la source BigQuery s'il est configuré), sous le nom `<onglet>_<pays>_<AAAAMMJJ>_<fichier>.csv` ; il apparaît dans le Lanceur. Mêmes limites que pour la banque : un modèle utilisant des étapes non reprises côté serveur est refusé.

Les opérations chargées par le job n'ont pas d'utilisateur dans le journal d'audit : elles ne comptent pas dans le classement des utilisateurs.

Droits Microsoft Graph : `Sites.Read.All` couvre les bibliothèques SharePoint. Pour un dossier OneDrive personnel ou un lien de partage, l'application peut avoir besoin de `Files.Read.All`.

## Regroupements : modèles banque et modèles transaction

L'écran range les onglets en deux regroupements :

- **Modèles banque** : Suivi OP, OP GU1 et ses copies (fonctionnement décrit ci-dessus).
- **Modèles transaction** : les fichiers à réconcilier. Par défaut, les modèles BO **TRXGU1** et **USSDGU1** sont réconciliés avec les modèles **partenaires** (tous les autres). Le bouton **Créer les onglets TRXGU1, USSDGU1 et PARTENAIRE** les crée désactivés, avec le lien du premier onglet configuré.

Les fichiers **restent sur le drive** : rien n'est copié dans le dossier surveillé ni chargé en base. Ils peuvent être bruts ou déjà traités par un modèle.

Arborescence attendue sur le drive :

| Onglet | Arborescence | Nom proposé au Lanceur |
|---|---|---|
| TRXGU1, USSDGU1 (fichiers BO) | `TRXGU1 › pays (SN, GA…) › mois › environnement (BET, HT…) › fichier daté` (un fichier posé directement dans le mois est aussi lu) | `TRXGU1_BET_SN_20261130_<fichier>.csv` |
| PARTENAIRE (fichiers partenaires) | `PARTENAIRE › pays › service (AIRTELGA, MOOVGA…) › environnement (BET, HT…) › mois › fichier daté` | `AIRTELGA_BET_GA_20261130_<fichier>.csv` |

- **Dossier daté (PARTENAIRE)** : dans le mois, un sous-dossier qui porte la date du jour (ex. `30-11-2026`) remplace le fichier daté. Ses fichiers Excel et CSV sont **compilés** à la lecture en un seul CSV, avec les colonnes alignées par nom (casse et accents ignorés).
- Les fichiers Excel (première feuille) et CSV sont acceptés. Le nom proposé au Lanceur permet de reconnaître le modèle par son motif (`*TRXGU1*.csv`, `*AIRTELGA*.csv`…). Le rapport de test indique le modèle reconnu pour chaque fichier, ou signale qu'aucun motif ne correspond.

### Réconcilier depuis le drive (Lanceur)

Dans **Lanceur › Réconciliation magique**, l'encadré « Sources automatiques » propose le bloc **Drive SharePoint** :

1. Choisir la **date** des fichiers et, si besoin, le **pays** (vide = tous), puis **Rechercher**. Le serveur lit le drive au moment de la recherche.
2. Pour chaque pays, choisir le **BO** (un par environnement). Les fichiers partenaires du même environnement sont cochés automatiquement, ainsi que ceux qui n'ont pas d'environnement ; on peut ajuster.
3. **Réconcilier (N partenaires)** télécharge ces fichiers depuis le drive et lance la réconciliation. **Placer dans la fenêtre** les ajoute sans lancer.

Les liens de téléchargement proposés restent valables 12 h ; au-delà, relancer la recherche.

### Automatisation : « réconciliation prête »

Le job d'un onglet BO (TRXGU1, USSDGU1) s'exécute aux heures choisies, avec relances et rattrapage, et ne copie rien :

- pour chaque pays et chaque jour, il vérifie que le **BO** est présent ainsi que des **fichiers partenaires du même pays et du même jour** (onglets PARTENAIRE) ;
- quand c'est le cas, la réconciliation est **prête**. Le pays et le jour sont mémorisés : plus de relance, et le mail ne part qu'une fois ;
- si le mail est activé, il est envoyé aux utilisateurs des profils choisis, ou à défaut des profils « réconciliation », qui voient le pays. Il contient un lien `/reconciliation-launcher?drive=<date>&pays=<pays>` qui ouvre le Lanceur sur ces fichiers : **un clic sur « Réconcilier » lance la réconciliation**.

L'onglet PARTENAIRE n'a pas de job propre : ses fichiers sont vérifiés par le job des onglets BO et lus par le Lanceur.

### Enregistrer sur le drive (écran Traitement)

Le fichier final d'un traitement peut être rangé directement sur le drive, avec le bouton **Enregistrer sur le drive** :

- en **traitement manuel**, à côté des boutons d'export (lignes affichées) ou du lot serveur (export CSV complet du lot) ;
- en **traitement automatique**, dans le bandeau de fin de traitement (un fichier par modèle).

Le pop-up propose la destination, que l'on peut corriger avant d'enregistrer :

- **Onglet** : TRXGU1 ou USSDGU1 si le nom du fichier ou du modèle contient ce mot, sinon PARTENAIRE.
- **Pays et environnement** : valeur la plus fréquente des colonnes PAYS (ou GRX) et ENV, sinon le nom du fichier.
- **Service** : nom du modèle (« Modèle basé sur AIRTELGA.csv » donne AIRTELGA).
- **Date** : date du nom du fichier, sinon la veille.

Le fichier est déposé en CSV `;` dans l'arborescence de l'onglet :

- BO : `pays › mois › environnement` ;
- partenaire : `pays › service › environnement › mois`.

Les dossiers existants sont réutilisés (`SENEGAL` pour SN, `202611` pour novembre). Les dossiers manquants sont créés, le mois en toutes lettres (« Novembre »). La date est ajoutée au nom du fichier si elle n'y figure pas, pour que la synchronisation le reprenne. Un fichier de même nom est remplacé.

**Permission requise** : l'écriture exige la permission Microsoft Graph **`Sites.ReadWrite.All`** (ou `Sites.Selected` avec le droit `write` sur le site), avec consentement administrateur. Avec `Sites.Read.All` seule, l'enregistrement est refusé avec un message explicite.

## Prérequis : application Microsoft Entra ID

L'accès se fait par Microsoft Graph avec un compte applicatif (pas de compte utilisateur). À faire une fois par un administrateur Microsoft 365 :

1. Portail Entra ID > **Inscriptions d'applications** > Nouvelle inscription (ex. « ReconciliApp SharePoint »), comptes de cet annuaire uniquement.
2. **Autorisations de l'API** > Ajouter > Microsoft Graph > **Autorisations d'application** > `Sites.Read.All`, puis **Accorder le consentement administrateur**.
   Variante plus restrictive : `Sites.Selected`, puis donner à l'application le droit `read` sur le seul site `INTRANETTEST`.
3. **Certificats et secrets** > Nouveau secret client : copier la *valeur* (affichée une seule fois).
4. Dans l'écran de configuration, renseigner l'**ID de l'annuaire (tenant)**, l'**ID d'application (client)** et le **secret**, puis **Tester la connexion**.

Le serveur doit pouvoir joindre `login.microsoftonline.com` et `graph.microsoft.com` en HTTPS (proxy système Java le cas échéant).

## Paramètres serveur

| Propriété | Défaut | Rôle |
|---|---|---|
| `sharepoint.sync.scheduler-enabled` (`SHAREPOINT_SYNC_SCHEDULER`) | `true` (`false` en profil dev) | Active le job planifié sur cette instance. Le lancement manuel fonctionne toujours. |
| `sharepoint.encryption-key` (`SHAREPOINT_ENCRYPTION_KEY`) | `jwt.secret` | Clé de chiffrement du secret client en base. Si elle change, ressaisir le secret. |
| `sharepoint.sync.check-cron` | `0 * * * * *` | Fréquence de vérification des heures de lancement. |
| `sharepoint.max-download-mb` | `150` | Taille maximale du fichier téléchargé. |

Le profil dev désactive le planificateur car il travaille sur la base de production avec un autre `jwt.secret`.
