# Exécutable compilé avec Bun `--compile --aot`

Ce document décrit comment construire, vérifier et déployer le serveur sous forme d'exécutable autonome. Les mesures de débit et de mémoire sont dans [BUN_AOT_EVALUATION.md](BUN_AOT_EVALUATION.md), relevées sur Bun 1.4.4-canary. L'état ci-dessous a été vérifié le 19/12/2026 avec Bun 1.5.0 (`9749a871a`), sous macOS arm64, sous Linux x86_64 (Ubuntu 24.04) et sur la machine cible. Les passes `--explain` et le tableau des bugs datent de `1.4.6-canary.1+736fe1187`.

Le chemin Node ne change pas : `npm start`, `ecosystem.config.js` et les tests Jest restent la référence. L'exécutable s'y ajoute sans rien remplacer.

## Construire

```bash
npm ci
npm run build:aot            # dist/medicaments-api ; échoue si FrozenMiniSearch n'est pas compilé avec ses types
node scripts/aot/build.js    # même build, sans cette exigence
```

`scripts/aot/build.js` lance `bun build --compile --aot --trim --trim-locales=fr --compile-autoload-dotenv`, avec deux constantes de build. Avec `--aot`, Bun 1.5.0 désactive par défaut le chargement de `.env` par l'exécutable ; `--compile-autoload-dotenv` le rétablit, et `smoke:aot` le vérifie en ne passant le port de l'exécutable que par un `.env`.

| Constante | Effet |
|-----------|-------|
| `process.env.MEDICAMENTS_STANDALONE="1"` | `src/config.js` exige `DATA_DIR`, et l'extraction vétérinaire exige un 7-Zip du système. |
| `process.env.NODE_ENV="production"` | Bun remplace `process.env.NODE_ENV` par une constante au build. Depuis Bun 1.5.0, `--compile` la fixe déjà à `production` ; l'option la rend explicite (avant, elle valait `development`). Express et `src/config.js` lisent cette constante : le `NODE_ENV` de l'environnement d'exécution est ignoré. |

Le script vérifie dans le metafile que `@yoch/frozenminisearch` est compilé depuis `dist/aot/index.aot.ts`. Cette source typée est publiée derrière la condition d'export `"aot"`, que `bun build --compile --aot` choisit seul, aussi pour `require` : `--conditions=aot` n'est plus nécessaire. Avec une version du paquet sans cette condition, le build passe mais compile le JavaScript non typé de la bibliothèque, ce qui rend la recherche plus lente (−45 à −55 % mesurés dans l'évaluation). `node scripts/aot/build.js` affiche alors un avertissement ; `npm run build:aot` passe `--require-aot`, qui en fait une erreur. FrozenMiniSearch publie cette condition depuis la 1.14.0.

`--asset` embarque `public/` (la page d'accueil) et les cinq fichiers de `swagger-ui-dist` que sert `/api-docs/` (CSS, bundles, favicons, ~2 Mo). Dans l'exécutable, `__dirname` et les chemins de `node_modules` restent ceux de la machine de build. Sans ces assets, une fois le checkout absent, `/` répond 404 et Swagger UI reçoit sa page HTML à la place de son CSS et de son JS. L'exécutable fait 77,0 Mo sous Linux x86_64 et 70,6 Mo sous macOS arm64. Sous Linux, le build monte à ~360 Mo de mémoire (~560 Mo sous macOS) : sur un hôte où la mémoire est juste, construire ailleurs et copier `dist/medicaments-api` et `dist/7za`.

7-Zip n'est ni embarqué ni livré. Un binaire embarqué ne peut pas être lancé avec `execFile`, et le `7za` du paquet `7zip-bin` est figé en 16.02 (2016) : l'hôte installe le paquet système `7zip` (Ubuntu 24.04 : 23.01). Jusqu'à la 1.9.1, `build:aot` copiait ce `7za` dans `dist/`.

## Vérifier

`npm run test:bun` lance la suite Jest sous Bun, sans données ni build (`bun test --no-env-file --isolate`) : la CI le fait à chaque PR. `--isolate` est nécessaire, car des tests remplacent des modules. `--no-env-file` aussi : contrairement à Jest, Bun charge sinon le `.env` du dépôt, dont `CORPUS_LIGHT_PROFILE` fait échouer des tests. Le code testé n'est pas compilé en AOT : c'est le smoke test qui vérifie l'exécutable lui-même.

```bash
DATA_DIR=/chemin/data VET_DATA_DIR=/chemin/data/veterinaires npm run smoke:aot
```

`scripts/aot/smoke.js` démarre l'exécutable et `node src/server.js` sur deux ports libres. Chaque serveur reçoit sa propre copie des données (`DATA_DIR` n'est jamais modifié) et un répertoire courant vide, pour qu'aucun `.env` ne s'applique. Le script compare ensuite statut et corps sur 16 chemins : `/`, Swagger et son CSS, `/health`, `/config`, recherches exacte, floue, accentuée et par CIP, disponibilités, vétérinaire, erreurs 400 et 404. Les horodatages du moment, la mémoire et l'uptime sont ignorés. Avec des données de plus de 25 jours, chaque serveur les télécharge à nouveau dans sa copie : l'intervalle maximal est de 596 h.

Résultat sur Bun 1.5.0 : **16 chemins identiques à Node**, sous macOS (données du 17/12/2026) et sous Linux x86_64 (données de production du 19/12/2026, six passages), avec la lib compilée depuis sa source typée. `last_updated` est construit depuis `Math.floor(stats.mtimeMs)` : Node arrondit `stats.mtime` à la milliseconde et Bun le tronque, ce qui donnait 1 ms d'écart une fois sur deux sous Linux. Le smoke test lance deux serveurs à la fois (~500 Mo) : sur un hôte où la mémoire est juste, le lancer sur la machine de build.

Lancé depuis le checkout de build, le smoke test ne voit pas un asset manquant, puisque les chemins embarqués existent aussi sur le disque. Pour vérifier l'exécutable tel qu'il sera déployé : copier le dépôt (`git ls-files` et `node_modules`), y lancer `npm run build:aot`, sortir `dist/medicaments-api`, supprimer la copie, puis démarrer l'exécutable et interroger `/`, `/api-docs/swagger-ui.css` et une recherche. C'est ainsi qu'a été vérifiée la version actuelle.

Sur la machine cible (Ubuntu 24.04, 2 vCPU, 1,9 Go de RAM partagés avec d'autres applications), le 19/12/2026, avec le `.env` de production et une copie de ses données :

- `/health` répond 5,1 s après le lancement, et la recherche vétérinaire 5,2 s.
- Les données vétérinaires supprimées sont retéléchargées, puis extraites par le `7za` voisin (la 1.9.1 livrait encore `dist/7za` ; le 7-Zip 23.01 du système a ensuite été vérifié de la même façon, avec une copie de l'exécutable sans `7za` à côté). Un fichier BDPM supprimé est retéléchargé et converti en UTF-8 par `iconv`.
- Les trois recherches comparées donnent le même top 10 que la production (Node, 1.8.0).
- `node_env` vaut `production`, et le serveur s'arrête proprement sur SIGTERM.
- RSS : 231 Mo, 20 s après le chargement, contre 175 Mo pour le Node de production, qui tournait depuis plus d'une heure. C'est une lecture ponctuelle, pas une mesure : à suivre après la bascule.

## Ce que l'exécutable demande à l'hôte

- **Données** : `DATA_DIR` et `VET_DATA_DIR` sont des chemins absolus, accessibles en écriture (téléchargements, `meta.json`). Dans un exécutable `--aot`, `__dirname` reste le dossier source de la machine de build. Le défaut `<dépôt>/data` pointerait donc en silence vers ce checkout : l'exécutable refuse de démarrer sans `DATA_DIR`.
- **7-Zip** : le paquet système `7zip` (`sudo apt install 7zip`), trouvé dans le `PATH` sous le nom `7za` puis `7zz`, ou un chemin absolu indiqué par `SEVEN_ZIP_PATH`. Sans l'un ni l'autre, l'exécutable ne télécharge pas l'archive vétérinaire (Node se replie sur le `7za` de `7zip-bin`). Le binaire doit être exécutable : il n'est pas modifié. Il ne sert qu'à extraire l'archive vétérinaire, après un téléchargement ou si un fichier extrait manque. Il est vérifié avant ce téléchargement : s'il manque, l'archive n'est ni téléchargée ni enregistrée, et l'erreur revient dans le journal à chaque cycle, au lieu de laisser une archive à jour jamais extraite.
- **`file` et `iconv`** : sur le `PATH`, comme sous Node (`src/services/dataDownloader.js`).
- **Configuration** : variables d'environnement, ou `.env` du répertoire courant. L'exécutable charge ce `.env` sans écraser les variables déjà définies. `--env-file` n'existe pas pour l'exécutable.
- **Mémoire virtuelle** : ~38 Go d'adresses réservées. Ne pas poser `ulimit -v` ni `LimitAS`.

L'exécutable n'a besoin ni de Node ni de Bun ; seul le démon PM2 utilise Node.

## Déploiement

Sous PM2, avec [ecosystem.aot.config.js](../ecosystem.aot.config.js), comme les autres applications de l'hôte. L'exécutable est lancé directement (`interpreter: 'none'`). PM2 le relance au démarrage de la machine (`pm2 startup`) et après une sortie de `RELOAD_STRATEGY=restart` (`autorestart: true`).

- **Un seul processus** tient le port 3100 : les configurations Node et AOT portent le même nom, `medicaments-api`.
- **Arrêt** : le serveur se ferme proprement sur SIGTERM et SIGINT. Pendant un redémarrage, Apache répond en erreur jusqu'à la fin du chargement BDPM, comme sous Node.
- **Mémoire** : dimensionner sur le pic sous charge (~400 Mo dans l'évaluation), pas sur le plateau. PM2 ne pose pas de limite stricte : `max_memory_restart` relève la mémoire périodiquement et redémarre après le dépassement.
- **Logs** : fichiers PM2, rotation avec `pm2-logrotate`.

### Bascule

```bash
sudo apt install 7zip           # une fois : 7za dans le PATH
npm ci && npm run build:aot     # ou copier dist/medicaments-api depuis la machine de build
pm2 delete medicaments-api
pm2 start ecosystem.aot.config.js && pm2 save
curl -sS http://127.0.0.1:3100/health
```

Retour arrière, sous Node et dans la même version : `pm2 delete medicaments-api`, puis `pm2 start ecosystem.config.js && pm2 save`. Il faut pour cela un `node_modules` de production aligné sur le checkout (`npm ci --omit=dev`), que l'exécutable, lui, n'utilise pas.

## Passe `--explain` (`736fe1187`)

- **Causes :** 5 295, contre 4 859 dans l'évaluation. 3 705 sont dans les dépendances npm, 989 dans `src/` et 601 dans FrozenMiniSearch.
- **Rang de FrozenMiniSearch :** sa première cause n'arrive qu'au rang 840. Compilée depuis sa source typée, la bibliothèque n'est plus un poste du rapport.
- **Accès typés :** 20,6 % des accès aux propriétés du serveur sont une simple lecture, contre 30,8 % dans l'évaluation. Côté dépendances : 2 726 libres, 3 005 testés, 7 462 par nom.
- **Code du serveur :** les premières causes viennent de `src/` et sont des `exposed-variable` au niveau module, c'est-à-dire des exports CommonJS, sans type. Les traiter demande de migrer en modules ES typés (essai sur `experiment/bun-aot`). C'est hors du périmètre de ce déploiement, et sans gain mesuré sur le chemin d'une requête dans l'évaluation.
- **`--trim` :** il ne retire que ~14 Mo (86,3 → 72,3 Mo sans les assets, 74,5 Mo avec ; 160,5 Mo en `--no-aot`). `graceful-fs`, chargé par `fs-extra`, lit `global[gracefulQueue]` (une clé symbole calculée) et appelle `eval`. Le compilateur garde donc l'interpréteur, l'inspecteur, les profileurs, `Bun.build`, `Bun.$`, etc. Piste de suivi : remplacer `fs-extra` par `node:fs` dans les trois modules qui l'importent. Le gain ne porterait que sur la taille du fichier. Sur un build antérieur, `--trim` avait donné 54,5 Mo.
- **`Intl` :** `--explain=trim` ne l'attribue plus à FrozenMiniSearch. `--trim-locales=fr` reste nécessaire pour `localeCompare(…, 'fr')`.

## Bugs Bun connus et mitigations

Les issues ci-dessous ont été rapportées depuis `@yoch/frozenminisearch` ; le détail de leur état est dans son `dev/docs/BUN_AOT.md`.

| Problème | État sur `736fe1187` | Effet ici | Mitigation |
|----------|----------------------|-----------|------------|
| `NODE_ENV` figé à `development` malgré « `--compile` implies `--production` » | Corrigé dans Bun 1.5.0 (`production`) | `node_env: development` dans `/config`, Express en mode développement | `--define process.env.NODE_ENV="production"` dans `build:aot` ; le smoke test compare `/config`. |
| `.env` non chargé par l'exécutable : « `--compile-autoload-dotenv` … default: true, or false with `--aot` » | Nouveau comportement de Bun 1.5.0 | Le `.env` de production est ignoré en silence : port par défaut (3000), options `LOAD_*` perdues | `--compile-autoload-dotenv` ; vérifié par `smoke:aot`. |
| oven-sh/bun#47920 : `node:zlib` alourdit `--trim` | Reproduit (+14 Mio) | Taille seulement | Accepté (le serveur utilise zlib). |
| oven-sh/bun#48145 : `crc32` de `node:zlib` en appel indirect | Reproduit | E/S binaires seulement, non utilisées par le serveur | Aucune. |
| oven-sh/bun#48283 : `Map` / tri plus lents depuis la réécriture du compilateur | Retrouvé en microbenchmark (`ed4363334`), non re-mesuré | Chemin de recherche | `matchInfo: false` déjà passé (`src/utils/corpusSearch.js`). En dernier recours : `bun build --compile --no-aot`. |
| oven-sh/bun#47919 : noms de `--trim-without` | Partiellement corrigé | Aucun | `--trim --trim-locales=fr`, sans `--trim-without`. |

Échappatoire générale : si une version de Bun compile mal la bibliothèque ou le serveur, `bun build --compile --no-aot` produit un exécutable JIT avec les mêmes constantes. `--conditions` ne peut pas retirer la condition `"aot"`.

## Après la bascule

- Suivre la RSS au repos et le pic sous charge sur la machine cible, et rejouer si besoin les mesures de débit de l'évaluation.
