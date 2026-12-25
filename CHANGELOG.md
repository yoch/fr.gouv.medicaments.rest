# Changelog

Toutes les modifications notables de ce projet sont documentées dans ce fichier.

Le format est basé sur [Keep a Changelog](https://keepachangelog.com/fr/1.1.0/),
et ce projet adhère au [Semantic Versioning](https://semver.org/lang/fr/).

## [Non publié]

## [1.10.0] - 2026-12-25

### Ajouté

- Variable d'environnement `TRUST_PROXY` (désactivée par défaut) : derrière un proxy inverse, `ENABLE_RATE_LIMIT` compte les requêtes par client et non plus pour l'ensemble des clients. Valeurs : `loopback`, adresse, CIDR ou nombre de proxys ; `true` est refusé. Les requêtes au corps invalide comptent désormais aussi dans le quota.
- `npm run lint:bun` (linter de Bun 1.5, réglé dans `bunfig.toml`) et `npm run test:bun` (la suite Jest sous Bun, le moteur de l'exécutable compilé). Le job `aot-build` de l'intégration continue lance les deux. Jest sous Node reste la référence.

### Corrigé

- Données vétérinaires : l'archive de l'ANSES est de nouveau mise à jour. Tant que le fichier local était intact, le serveur la déclarait inchangée sans interroger l'ANSES : les données restaient celles du premier téléchargement.
- Données vétérinaires : le dictionnaire est celui de l'archive. Le serveur le remplaçait par un autre, téléchargé à part et figé à janvier 2025 : des codes récents restaient sans libellé (`"titulaire": "1659"`). Au premier démarrage, l'archive locale est réextraite pour rétablir le bon dictionnaire, ce qui demande un 7-Zip sur l'hôte de l'exécutable.
- Données vétérinaires : une nouvelle archive n'est installée que si ses deux fichiers sont lisibles et non vides. Sinon, les données et l'archive en place sont gardées, l'erreur est journalisée et l'archive est réessayée au cycle suivant.
- Données vétérinaires : le téléchargement et l'extraction se font dans un dossier de travail propre à chaque processus, dans le dossier de données. Deux serveurs de la même machine pouvaient se disputer un fichier commun de `/tmp`.

### Modifié

- Le serveur renvoie les erreurs non gérées (JSON invalide, URL mal encodée, erreur interne) en JSON, `{"error": "Bad Request"}`, au lieu d'une page HTML, et ne journalise que les erreurs internes. `createApp()` ne change pas : une application hôte garde son propre gestionnaire.
- L'extraction de l'archive vétérinaire est interrompue après 5 minutes. Un 7-Zip bloqué suspendait les mises à jour vétérinaires jusqu'au redémarrage.
- `express-rate-limit` : l'import déprécié est remplacé.
- Extraction de l'archive vétérinaire : 7-Zip vient du système. Sans `SEVEN_ZIP_PATH`, le serveur cherche `7za` puis `7zz` dans le `PATH` (paquet `7zip`), puis, sous Node seulement, se replie sur le `7za` 16.02 de `7zip-bin`. `npm run build:aot` ne copie plus ce `7za` dans `dist/` : l'hôte de l'exécutable installe le paquet `7zip` (`sudo apt install 7zip`) ou définit `SEVEN_ZIP_PATH`.
- Dépendances de développement : `knip` 6.57.0.

## [1.9.1] - 2026-12-19

### Corrigé

- Exécutable Bun AOT : le `.env` du répertoire courant est de nouveau chargé (`--compile-autoload-dotenv`). Avec `--aot`, Bun 1.5.0 désactive ce chargement par défaut : l'exécutable 1.9.0 ignorait le `.env` de production, écoutait sur le port 3000 et perdait les options `LOAD_*`. `smoke:aot` ne passe plus le port de l'exécutable que par un `.env`, pour vérifier ce chargement.

### Modifié

- Intégration continue : `knip` vérifie les fichiers, exports et dépendances inutilisés. Deux exports internes de `disponibiliteService` qui n'étaient importés nulle part sont retirés.

## [1.9.0] - 2026-12-19

### Ajouté

- Exécutable autonome compilé avec Bun `--compile --aot` (Bun 1.5.0 ou plus récent ; le chemin Node ne change pas) : `npm run build:aot` produit `dist/medicaments-api` et `dist/7za`, `npm run smoke:aot` compare ses réponses à celles de `node src/server.js` sur les mêmes données. Déploiement sous PM2 avec `ecosystem.aot.config.js`. Voir `docs/BUN_AOT.md`.
- Variable d'environnement `SEVEN_ZIP_PATH` : binaire `7za` à utiliser pour extraire l'archive vétérinaire (défaut : celui de `7zip-bin` sous Node, celui posé à côté de l'exécutable compilé).

### Corrigé

- `last_updated` (`GET /health`, métadonnées des réponses) et `data_last_updated_at` (alertes de disponibilité) sont tronqués à la milliseconde. Node arrondissait la date de modification du fichier et Bun la tronque : l'exécutable compilé pouvait annoncer 1 ms de moins que Node.
- Le lien de la fiche MITM provient de la septième colonne du fichier officiel.
- Les mises à jour BDPM invalides sont rejetées avant remplacement. L’API signale les fichiers concernés dans `GET /health` et conserve les données valides.

### Modifié

- Conversion en UTF-8 des fichiers BDPM téléchargés : `file` et `iconv` sont lancés sans shell, avec un délai (30 s et 120 s), et la sortie d'`iconv` est écrite directement dans le fichier temporaire, sans la garder en mémoire. Si la conversion depuis l'encodage détecté échoue, un second essai part de Windows-1252 ; un arrêt par signal ou un échec de lancement interrompt la conversion. Le fichier n'est remplacé qu'après validation.
- Le chargement BDPM lit les fichiers tabulés par blocs et indexe chaque ligne directement pour accélérer le démarrage.
- `csv-parse` devient une dépendance de développement : le serveur ne l'utilise plus. Le benchmark `benchmark:csv-loading` est retiré.
- Dans l'exécutable compilé, `DATA_DIR` est obligatoire : le défaut `<dépôt>/data` désignerait le dossier de la machine de build.
- Dépendances directes : `@yoch/frozenminisearch` 1.14.0, `express-rate-limit` 8.7.6, `helmet` 8.3.1 et `knip` 6.56.2. FrozenMiniSearch 1.14.0 accélère la recherche (moteur des requêtes texte) et publie sa source typée derrière la condition d'export `"aot"` : `npm run build:aot` exige désormais que l'exécutable la compile.
- Intégration continue : le job `aot-build` (exécutable Bun) devient bloquant, sur Bun 1.5.x.

### Sécurité

- `cross-spawn` 7.1.2 et `minimatch` 11.0.15 (dépendances transitives de développement) corrigent les alertes de `npm audit`.

## [1.8.0] - 2026-11-16

### Ajouté

- `GET /health` expose désormais `version` (lue dans `package.json`), pour savoir quelle version tourne en production.
- Modes de recherche optionnels sur `GET /api/medicaments/search`, via le paramètre `mode` : `legacy` (défaut, comportement inchangé), `structured` (B1) et `concepts` (B2). Sans `mode`, la requête suit le chemin existant. Une valeur inconnue renvoie une erreur 400.
  - `structured` extrait dosage, forme et voie de `q`, donne la priorité aux paramètres explicites (conflits tracés dans `search.parsed.conflicts`), renvoie `criteria_status` par fiche et s'abstient (`search.abstained`) sur les contraintes négatives ou cliniques que le corpus ne peut pas résoudre.
  - `concepts` ajoute à `structured` une résolution par concepts (substances actives, groupes génériques, synonymes galéniques et voies, espèces vétérinaires, conversions de concentration vérifiées). Aucun index vectoriel ni modèle externe n'est chargé.
  - Détails, champs de réponse et limites connues : `API_REFERENCE.md` et `docs/AGENT_BDPM_SEARCH.md`.
- Variable d'environnement `SEARCH_WARMUP_MODE` (`legacy` par défaut, `structured`, `concepts`) : préchauffe les structures du mode choisi au chargement des données. Elle ne limite pas les modes appelables par requête ; un mode non préchauffé se construit au premier appel. Exposée dans `GET /config` (`search_warmup_mode`).
- Intégration continue GitHub Actions (`.github/workflows/ci.yml`), avec un job manuel pour les suites qui dépendent du corpus BDPM/ANMV externe.

### Modifié

- Dépendances directes : `@yoch/frozenminisearch` 1.13.0, `express-rate-limit` 8.7.4, `fast-xml-parser` 5.12.1, `knip` 6.45.1 et `supertest` 7.3.2, avec leurs dépendances transitives dans les plages déclarées.

### Sécurité

- `fast-xml-parser` 5.12.1 corrige [GHSA-474x-hrwr-fgx4](https://github.com/advisories/GHSA-474x-hrwr-fgx4) (consommation CPU quadratique sur des balises `stop-node` non terminées). Dépendance de développement uniquement.
- Outils de développement : `overrides` npm forçant `glob` 14.0.3 ([GHSA-3g3m-2fjr-6pw4](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4)) et `minimatch` 11.0.3 ([GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249)) sous Jest et `swagger-jsdoc`, qui déclarent encore des versions vulnérables. `npm audit` passe de 20 alertes à 5 alertes faibles sur `deepmerge` ([GHSA-gcqx-w48m-w2h4](https://github.com/advisories/GHSA-gcqx-w48m-w2h4), sans version corrigée, limité à la lecture de la configuration Jest). Aucune dépendance de production n'était concernée. Retirer ces `overrides` quand Jest et `swagger-jsdoc` auront mis leurs dépendances à jour.

## [1.7.3] - 2026-11-01

### Modifié

- Spécification OpenAPI pré-générée (`npm run generate:openapi` → `src/openapi.generated.json`) au lieu d'être construite au démarrage par `swagger-jsdoc`, qui devient une dépendance de développement. Un test vérifie que le fichier est à jour : relancer la commande après toute modification des annotations JSDoc de `src/routes`. La version de l'API n'y est pas figée : elle est lue dans `package.json` au démarrage.
- Téléchargements et sondes distantes : `axios` est remplacé par `fetch` (suivi des redirections, délai d'inactivité et délai total conservés, réponses en erreur abandonnées sans lecture).
- Les variables d'environnement `HTTP_PROXY` / `HTTPS_PROXY` ne sont plus lues par Node pour ces requêtes : il faut `--use-env-proxy` ou `NODE_USE_ENV_PROXY=1` exporté (sans effet dans `.env`, Node ≥ 22.21 ou ≥ 24). Bun les applique par défaut. Voir le README.
- Les erreurs de synchronisation indiquent leur cause : délai dépassé (inactivité ou durée totale, avec la valeur), cause réseau masquée par « fetch failed » (DNS, refus de connexion…). Une réponse 2xx sans corps est refusée au lieu de produire un fichier vide.
- Dépendances directes : `@yoch/frozenminisearch` 1.12.3, `express-rate-limit` 8.7.2 et `knip` 6.44.1. Les autres paquets étaient déjà à leur dernière version compatible.

### Corrigé

- Sonde distante : quand `HEAD` est refusé, la taille du fichier est lue dans le total de `Content-Range` de la réponse 206 au `Range: bytes=0-0`, et non plus dans son `Content-Length` (toujours 1). Sans `ETag` ni `Last-Modified`, une mise à jour du fichier distant passait inaperçue. Les fichiers concernés seront retéléchargés une fois.
- Téléchargement : la réception des en-têtes relance le délai d'inactivité, qui n'est plus consommé par l'attente des en-têtes avant le premier octet du corps.
- FrozenMiniSearch 1.12.3 rétablit l'ordre de visite des termes flous de la 1.12.1, que la 1.12.2 avait modifié. Identifiants, termes et scores inchangés ; l'ordre des résultats à score égal, l'ordre des `terms` et le libellé d'`autoSuggest` peuvent revenir à celui de la 1.12.1.

### Optimisations

- Dépendances de production : 134 → 82 paquets, `node_modules` de production 47,6 → 28,7 Mo (`axios`, `swagger-jsdoc`, `ajv`, `yaml`, `json-schema-ref-parser`, etc. retirés).
- Chargement de l'application : 418 → 207 modules, environ 450–775 ms → 150–290 ms, RSS −21 Mo et tas JS −10 Mo une fois les modules chargés. Débit et latence inchangés ; le RSS au plateau varie de ±30 Mo d'une exécution à l'autre selon le ramasse-miettes (médiane −10 % sur 3 passes).

## [1.7.2] - 2026-10-29

### Optimisations

- Recherche : remplacement des expressions régulières dynamiques dans `classifyNormalized` par une vérification par bornes de code caractère (`hasNormalizedWholeWord`) pour identifier les correspondances mot entier, éliminant les désoptimisations JIT (TS100058).
- Exécution binaire compilée / Bun AOT : possibilité de surcharger `DATA_DIR` et `VET_DATA_DIR` par variables d'environnement pour fonctionner dans des systèmes de fichiers virtuels ou distribués.

### Modifié

- Dépendances directes mises à jour : `@yoch/frozenminisearch` 1.12.2, `axios` 1.21.0 et `knip` 6.43.0.
- Dépendances transitives actualisées dans leurs plages semver (`qs` 6.17.1, `encodeurl` 2.0.1, `@types/node` 26.6.6, `swagger-ui-dist` 5.34.0, etc.).

### Sécurité

- Correctifs de sécurité des dépendances : `body-parser` 2.4.0 ([GHSA-27r3-jxmh-p828](https://github.com/advisories/GHSA-27r3-jxmh-p828)), `fast-uri` 3.1.9, `ip-address` 10.7.5 ([GHSA-rxp7-6hxx-x8q5](https://github.com/advisories/GHSA-rxp7-6hxx-x8q5)) et `zod` 4.6.7 ([GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5)).

## [1.7.1] - 2026-10-12

### Corrigé

- Recherche globale classée par qualité de correspondance avant pagination pour toutes les sources ; les critères dosage/forme/voie ne font plus passer une correspondance faible devant une forte à boost égal.
- Poids des champs effectivement transmis aux options de recherche FrozenMiniSearch, notamment pour privilégier la dénomination dans les listes classées par score.
- Critère de dosage : comparaison littérale des quantités écrites, sans calcul de concentration. Le boost est proportionnel aux quantités retrouvées, le moins de quantités en trop départage les égalités et `criteria_match.dosage` exige toutes les quantités. Masses, volumes, UI, pourcentages et concentrations `/ml` ne se confondent plus ; `100 000 UI`, `POUR CENT`, `unités` et `μg` sont lus ; les faux grammes de « gélules » ou « gouttes » et la tolérance absolue sur les faibles doses disparaissent. Mesure reproductible : `scripts/audit/audit-dosage-matching.js`.
- Paramètres de recherche répétés refusés en JSON avec HTTP 400 ; `q` limité à 512 caractères pour borner les allocations de recherche floue. Limite documentée dans OpenAPI.

## [1.7.0] - 2026-10-12

### Modifié

- FrozenMiniSearch mis à jour en 1.12.0. `/search` et la résolution des CIS de `/disponibilite/alerts?q=` ne demandent plus que les identifiants des correspondances (`matchIds()`), car leur fusion par CIS n'utilise pas le score. Les listes paginées, les ruptures et les recherches vétérinaires, triées par score, ne construisent plus les informations de correspondance (`matchInfo: false`). Réponses identiques ; pour `q=a`, `/search` alloue 23 Mo au lieu de 50 Mo.
- Qualité des correspondances (`match_quality`) calculée en comparant les libellés caractère par caractère, accents et casse repliés, sans créer de chaîne normalisée par résultat. Classement identique ; pour `q=a`, la recherche paginée sur les spécialités, présentations et compositions alloue 40 Mo au lieu de 66 Mo.

### Corrigé

- Textes BDPM et vétérinaires nettoyés au chargement, pour l'API comme pour l'index de recherche : `<br>` devient un saut de ligne, `<sup>6</sup>` devient `⁶`, les autres balises HTML sont supprimées, les entités sont décodées (`&amp;`, `&gt;`, `&RSQUO;`, y compris dans le dictionnaire ANMV), les caractères Windows-1252 mal décodés sont restitués (environ 65 000 apostrophes, puces et tirets dans les avis de la HAS), les `¿` identifiables sont remplacés (apostrophe d'élision, `œ`, puce, `>` des mutations), et les espaces parasites sont normalisés. Les apostrophes sont uniformisées en `'`.

## [1.6.1] - 2026-10-12

### Modifié

- FrozenMiniSearch mis à jour en 1.11.1 (correctifs de rétention mémoire : les index ne gardent plus les callbacks d'ingestion, un build échoué ne retient plus son corpus, le curseur de recherche ne garde plus son dernier préfixe ; recherche, API et format des index inchangés).

### Corrigé

- Pools de chaînes renouvelés à chaque génération BDPM et ANMV, sans conserver les valeurs des anciens corpus. Les chargements et téléchargements simultanés d'un même domaine partagent le travail en cours.
- Téléchargements, hashing et parsing CSV ferment les flux sur erreur, y compris les corps HTTP 4xx/5xx rejetés par Axios ; le téléchargement garde son délai d'inactivité et gagne un délai total de 10 minutes, et la sonde Range abandonne le corps après réception des headers. Le descripteur du header ANMV est fermé même si sa lecture échoue.
- Rafraîchissements programmés après la fin du cycle précédent ; durées des timers validées. `startServer()` retourne un handle avec `stop()` qui ferme le serveur, arrête les tâches et annule le chargement différé. Le MemoryStore du rate limiter est fermé avec le serveur HTTP.
- Le MemoryStore est aussi fermé quand `listen()` échoue au démarrage.
- Parsing CSV et XML borné sur les entrées anormales ; exemples d'erreurs XML et historique du sampler mémoire limités en taille, avec conservation des pics et compteurs globaux. L'intervalle du sampler refuse les débordements des timers Node.

### Ajouté

- Audit mémoire, mesures avant et après correction et scripts de reproduction locale dans `docs/AUDIT_MEMOIRE.md` et `scripts/memory/audit-*.js`.

## [1.6.0] - 2026-10-11

### Modifié

- Produits ANMV analysés avec `saxes` à la place de `@nodable/flexible-xml-parser`, retiré des dépendances. Avec le nouveau lecteur, le chargement vétérinaire passe d'environ 4,2 s à 1,4 s sous Node 24 ; la mémoire retenue après chargement est inchangée. Les valeurs du XML restent en texte : une quantité `8.0` n'est plus réécrite en `8`. Voir `docs/VET_XML_PARSER_PHASES.md`.
- Délai entre le chargement BDPM et le chargement vétérinaire (`VET_LOAD_DELAY_MS`) ramené de 5 à 2 s dans les configurations PM2 et `.env.example`.

### Corrigé

- Un produit vétérinaire au XML invalide est ignoré et signalé par un avertissement, au lieu d'interrompre tout le chargement ANMV.
- Temps d'attente vétérinaires de 0 (par exemple « lait : 0 heure ») : ils étaient ignorés car convertis en nombre, puis pris pour une valeur absente. `temps_attente` expose désormais ces 2 507 entrées ; 520 médicaments qui renvoyaient une liste vide en ont maintenant.
- Lecteur XML ANMV : évite les scans répétés du produit accumulé et les promesses par ligne. Sur les corpus mesurés sous Bun 1.4.3, le pic RSS médian au chargement passe de 466 à 338 Mio et la durée de 5,63 à 4,28 s ; les produits extraits sont identiques. Voir `docs/BUN_LOAD_MEMORY.md`.

## [1.5.3] - 2026-10-11

### Modifié

- PM2 lance Node avec `--max-semi-space-size=8` : la jeune génération V8 est plafonnée à 16 Mo au lieu d'un dimensionnement automatique (128 Mo mesurés sous Node 24). Pic RSS au chargement mesuré : environ 350 → 225 Mo, pour une durée de chargement inchangée. Prise en compte au prochain `pm2 startOrRestart ecosystem.config.js`.
- FrozenMiniSearch mis à jour en 1.11.0 (ajout de `searchPage()`, non utilisé ici ; `search()` et le format des index sont inchangés).

### Sécurité

- `xlsx` passe en 0.20.3, distribuée par le CDN SheetJS (le registre npm s'arrête à 0.18.5), et en `devDependencies` : seuls les scripts `audit:ansm-dispo` et `audit:ema-monitoring` l'utilisent. Corrige [GHSA-4r6h-8v6p-xvw6](https://github.com/advisories/GHSA-4r6h-8v6p-xvw6) et [GHSA-5pgg-2g8v-p4x9](https://github.com/advisories/GHSA-5pgg-2g8v-p4x9) ; `npm audit --omit=dev` ne signale plus de vulnérabilité.
- `npm run dev` utilise `node --watch` à la place de nodemon, retiré des dépendances avec sa chaîne `chokidar`/`braces` ([GHSA-vfj7-8cjw-p6xm](https://github.com/advisories/GHSA-vfj7-8cjw-p6xm)). Seuls les modules chargés par le serveur sont surveillés, et non plus les écritures dans `data/`.

## [1.5.2] - 2026-10-11

### Modifié

- FrozenMiniSearch mis à jour en 1.10.0 ; les recherches de liste BDPM et ANMV réutilisent les qualités et le total de la dernière requête pour sélectionner les pages suivantes avec `limit`, en conservant le classement qualité puis score et les totaux exacts. Le cache n'est créé que si une page suivante existe.
- Normalisation et expressions régulières de classement préparées une seule fois par requête.
- Express 5.3.0, express-rate-limit 8.7.1, fast-xml-parser 5.11.2, Knip 6.41.0 et Supertest 7.3.1 ; dépendances transitives actualisées dans leurs plages semver. Le runtime reste compatible avec Node.js 20.

### Ajouté

- Tests de pagination de recherche, benchmark reproductible (`npm run benchmark:search-pagination`) et documentation `docs/SEARCH_PAGINATION.md`.

## [1.5.1] - 2026-08-10

### Ajouté

- Paramètre `q` sur `GET /api/medicaments/disponibilite/alerts` : nom commercial, DCI, CIS ou CIP13, résolu comme `/search` via les index BDPM, puis projeté sur les alertes par CIS.
- Configuration PM2 optionnelle pour Bun (`ecosystem.bun.config.js`) ; la configuration Node reste celle par défaut.

### Modifié

- Dépendances npm mises à jour (`npm update`, `npm audit fix`).

## [1.5.0] - 2026-07-17

### Ajouté

- Routes BDPM disponibilités / alertes (`/disponibilite`, `/disponibilite/alerts`) et audit des fiches HTML ANSM (`npm run audit:ansm-fiches`).

### Modifié

- Dépendances mises à jour (`npm update`, dont knip 6).
- PM2 reste sur Node (tentative Bun annulée, pas de gain en prod).

## [1.4.0] - 2026-07-06

### Ajouté

- Critères structurés optionnels `dosage`, `forme` et `voie` sur `GET /api/medicaments/search` : ils réordonnent les résultats à l'intérieur d'un même niveau de `match_quality`, sans jamais filtrer ; chaque fiche indique les critères satisfaits dans `criteria_match`.

### Modifié

- Mémoire réduite au chargement et pendant la pagination de recherche : la recherche globale n'hydrate que la page demandée, le flux XML ANMV écarte les balises inutiles pendant la lecture, et l'usage mémoire est journalisé après chargement puis à +30 s, +2 min et +5 min. Option de mise au point `POST_LOAD_GC` (ignorée en production).

### Corrigé

- `source=auto` conserve les correspondances BDPM faibles au lieu de les écarter.
- Classement `exact` des recherches par code CIS ou CIP.

## [1.3.0] - 2026-07-05

### Ajouté

- Entrée publique side-effect-free via `src/index.js` (`main` npm) pour créer l'app Express et accéder aux façades BDPM/ANMV sans démarrer le serveur.
- Tests production grade sur l'entrée publique, le bootstrap serveur, le mapping ANMV, les erreurs HTTP, la config runtime et Swagger.

### Modifié

- `src/app.js` porte désormais la composition Express ; `src/server.js` ne gère plus que le bootstrap runtime (download, load, refresh, listen).
- Planchers `package.json` relevés sur les dépendances directes validées après `npm update`.
- `csv-parse` mis à jour en `7.0.1`.

### Corrigé

- Mapping des médicaments vétérinaires ANMV : les champs `num_amm`, `date_amm`, `titulaire`, `forme_pharmaceutique`, `statut_amm`, `codes_atcvet`, `especes` et `maj_rcp` ne peuvent plus être décalés par un constructeur positionnel.
- GTIN vétérinaires normalisés à 14 chiffres pour préserver les zéros initiaux après parsing XML.

## [1.2.5] - 2026-06-28

### Corrigé

- `corpusLightProfile` réaligné sur l'intention du profil allégé (7766624) : omet `statut_admin`, `date_declaration`, `agrement_collectivite` ; conserve `honoraires`, `indications` et l'index `indications` (le parsing reste sur le schéma gouv 13 colonnes).

## [1.2.4] - 2026-06-28

### Corrigé

- Schéma `CIS_CIP_bdpm.txt` restauré (13 colonnes gouv) : régression du commit « profil allégé » qui raccourcissait le schéma CSV et décalait `cip13`, les taux de remboursement et les prix.
- Version Swagger lue depuis `package.json` (plus de décalage avec la version npm).

### Ajouté

- `corpusLightProfile` : omission RAM / index sur champs lourds sans tronquer le parsing CSV (`CORPUS_LIGHT_PROFILE=true`, indépendant de `LOAD_HAS_AVIS`).
- `GET /config` : feature flags et limites runtime pour le debug.
- `bdpmInterning` : liste centralisée des champs internés, alignée sur `scripts/benchmark/analyze-interning-candidates.js`.
- Tests de non-régression CIP13 (`bdpmPresentationSchema`, `corpusLightProfile`, `bdpmInterning`) et scripts `analyze:interning` / `measure:bdpm-resident`.

### Modifié

- Interning présentations réaligné sur les nouveaux champs (`statut_admin`, `declaration`, `agrement_collectivite`) ; retrait de `indications`.
- Compositions et spécialités : interning étendu (`designation_element`, `reference_dosage`, `titulaire`, etc.) après mesures de cardinalité.

## [1.2.2] - 2026-06-23

### Modifié

- `@yoch/frozenminisearch` 1.6.0, `@nodable/flexible-xml-parser` 1.4.0.
- Script `analyze-vet-cache-size.js` : métriques index sans `_memoryBreakdown` (retiré en 1.6).
- Test équivalence `lien-rcp` : normalise les `++` ANMV (espaces doubles dans le XML source).

## [1.2.1] - 2026-06-07

### Modifié

- Index de recherche : `storeFields` vide par défaut — l’`id` document n’est plus dupliqué dans le store JSON (lookup inchangé via `corpus[res.id]`).

## [1.2.0] - 2026-05-29

### Ajouté

- Stockage corpus en tuples (`rowStore`, schémas centralisés) pour réduire l’empreinte mémoire BDPM et vétérinaire.
- Pagination des listes sans matérialiser tout le corpus (`listCorpusPage`, `listVetCorpusPage`).
- Script `analyze-bdpm-corpus-size.js` et tests unitaires `rowStore`.

### Modifié

- Index CIS/num sur indices de ligne plutôt que références objet.
- Chargement vétérinaire : écriture directe en tuples (sans objets intermédiaires).
- Recherche partagée via `corpusSearch` (matérialisation uniquement sur les hits).

## [1.1.0] - 2026-05-26

### Ajouté

- Format `markdown` et paramètre `detail=summary` sur `/api/medicaments/search` pour les agents LLM.
- Indication explicite lorsque les avis HAS sont absents (`LOAD_HAS_AVIS=false`).

### Modifié

- Optimisation mémoire de l’index de recherche (FrozenMiniSearch, `@yoch/minisearch`) rendue nécessaire par les fichiers XML vétérinaires volumineux.
- Réduction du pic mémoire au démarrage : chargement vétérinaire différé (15 s), chargement allégé et indexation en une seule passe.
- Pertinence des recherches multi-termes (tokenisation alignée sur MiniSearch, moindre influence des chiffres) et fallback BDPM → ANMV pour les requêtes vétérinaires.
- Fuzzy désactivé uniquement pour les termes commençant par un chiffre ; préfixe conservé pour les autres.
- Lookups liés aux médicaments vétérinaires en O(1).
- Vérification des mises à jour BDPM et vétérinaires espacée à 72 h.
- Retrait des fichiers BDPM volumineux du dépôt (téléchargement à l’installation).

### Corrigé

- Troncature sur l’endpoint de détail vétérinaire.

## [1.0.0] - 2025-07-07

API REST sur la base BDPM (projet d’origine de Mathieu Vedie, puis fork et évolutions maintenues sur ce dépôt).

[Non publié]: https://github.com/yoch/fr.gouv.medicaments.rest/compare/v1.10.0...HEAD
[1.10.0]: https://github.com/yoch/fr.gouv.medicaments.rest/compare/v1.9.1...v1.10.0
[1.9.1]: https://github.com/yoch/fr.gouv.medicaments.rest/compare/v1.9.0...v1.9.1
[1.9.0]: https://github.com/yoch/fr.gouv.medicaments.rest/compare/v1.8.0...v1.9.0
[1.8.0]: https://github.com/yoch/fr.gouv.medicaments.rest/compare/v1.7.3...v1.8.0
[1.7.3]: https://github.com/yoch/fr.gouv.medicaments.rest/compare/v1.7.2...v1.7.3
[1.7.2]: https://github.com/yoch/fr.gouv.medicaments.rest/compare/v1.7.1...v1.7.2
[1.7.1]: https://github.com/yoch/fr.gouv.medicaments.rest/compare/v1.7.0...v1.7.1
[1.7.0]: https://github.com/yoch/fr.gouv.medicaments.rest/compare/v1.6.1...v1.7.0
[1.6.1]: https://github.com/yoch/fr.gouv.medicaments.rest/compare/v1.6.0...v1.6.1
[1.6.0]: https://github.com/yoch/fr.gouv.medicaments.rest/compare/v1.5.3...v1.6.0
[1.5.3]: https://github.com/yoch/fr.gouv.medicaments.rest/compare/v1.5.2...v1.5.3
[1.5.2]: https://github.com/yoch/fr.gouv.medicaments.rest/compare/v1.5.1...v1.5.2
[1.5.1]: https://github.com/yoch/fr.gouv.medicaments.rest/compare/v1.5.0...v1.5.1
[1.5.0]: https://github.com/yoch/fr.gouv.medicaments.rest/compare/v1.4.0...v1.5.0
[1.4.0]: https://github.com/yoch/fr.gouv.medicaments.rest/compare/v1.3.0...v1.4.0
[1.3.0]: https://github.com/yoch/fr.gouv.medicaments.rest/compare/v1.2.5...v1.3.0
[1.2.5]: https://github.com/yoch/fr.gouv.medicaments.rest/compare/v1.2.4...v1.2.5
[1.2.4]: https://github.com/yoch/fr.gouv.medicaments.rest/compare/v1.2.2...v1.2.4
[1.2.2]: https://github.com/yoch/fr.gouv.medicaments.rest/compare/v1.2.1...v1.2.2
[1.2.1]: https://github.com/yoch/fr.gouv.medicaments.rest/compare/v1.2.0...v1.2.1
[1.2.0]: https://github.com/yoch/fr.gouv.medicaments.rest/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/yoch/fr.gouv.medicaments.rest/releases/tag/v1.1.0
[1.0.0]: https://github.com/yoch/fr.gouv.medicaments.rest/commit/716f95f
