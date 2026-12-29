# Installer Ava

🇬🇧 [English](installation.md) · 🇫🇷 Français

- [Lancer Ava sur ta machine](#lancer-ava-sur-ta-machine)
- [Avec Docker](#avec-docker)
- [Une adresse en HTTPS](#une-adresse-en-https)
- [Se connecter](#se-connecter)
- [Premiers réglages](#premiers-réglages)
- [Connecter tes services](#connecter-tes-services)
- [Sur un serveur](#sur-un-serveur)
- [Sauvegardes](#sauvegardes)
- [Mettre à jour](#mettre-à-jour)
- [Configuration](#configuration)
- [Venir de Hive](#venir-de-hive)

## Lancer Ava sur ta machine

Il te faut :
- Node 24 et git ;
- une clé API Claude (créée dans la [console Claude](https://platform.claude.com)) ou OpenAI (sur
  [platform.openai.com](https://platform.openai.com/api-keys) ; un abonnement ChatGPT ne suffit pas). Sans clé, Ava
  fonctionne aussi avec [un modèle sur ta machine](#un-modèle-sur-ta-machine), mais sans recherche web.

```bash
git clone https://github.com/harkham/ava.git
cd ava
npm ci
npm run dev
```

L'interface s'ouvre sur http://localhost:5173 et l'API tourne sur le port 3000. Les données vont dans `data/`.

## Avec Docker

L'image est publiée à chaque version, pour les machines Intel, AMD et ARM (un Raspberry Pi avec un système 64 bits, par
exemple). Il te faut Docker 25 ou plus récent, avec Compose 2.24 ou plus récent, et rien d'autre. Dans un dossier vide :

```bash
curl -O https://raw.githubusercontent.com/harkham/ava/main/docker-compose.yml
docker compose up -d
docker compose logs ava
```

L'interface s'ouvre sur http://localhost:3000, et les journaux donnent le code de première connexion (voir plus bas).
Tout ce qu'Ava sait est dans le volume `ava-data`.

Les réglages vont dans un fichier `.env`, dans le même dossier : les variables de [Configuration](#configuration), et
celles-ci.

| Variable | Rôle | Par défaut |
|---|---|---|
| `HIVE_URL` | l'adresse affichée par ton navigateur, la seule que l'interface accepte | `http://localhost:3000` |
| `AVA_LISTEN` | où Ava écoute sur la machine : `0.0.0.0:3000` l'ouvre à ton réseau local, sans chiffrement | `127.0.0.1:3000` |
| `AVA_VERSION` | une version fixe, comme `0.5` ou `0.5.0` | `latest` |

Commandes utiles :
- garder une copie de la clé du coffre, créée avec ta première clé API : `docker compose exec ava cat /data/vault.key` ;
- mot de passe oublié : `docker compose exec ava node src/forgot-password.ts`, ouvre Ava, puis `docker compose logs ava`
  donne le nouveau code ;
- repartir de zéro : `docker compose down -v` **supprime toutes les données d'Ava**.

## Une adresse en HTTPS

Au départ, Ava ne répond que sur la machine où elle tourne. Un téléphone a besoin d'une adresse en `https` : sans elle,
les navigateurs refusent les notifications et l'installation de l'application. Il y a deux façons d'en avoir une, et les
deux changent `HIVE_URL`, la seule adresse que l'interface accepte ensuite. Ouvre Ava à la nouvelle et connecte-toi de
nouveau.

**Pour tes appareils seulement, avec [Tailscale](https://tailscale.com/download)** : un réseau privé entre ton ordinateur
et ton téléphone, gratuit pour un usage personnel. Rien n'est ouvert sur internet, mais Ava ne répond que si l'ordinateur
est allumé, et les webhooks venus de l'extérieur ne peuvent pas l'atteindre.

1. Installe Tailscale sur les deux, avec le même compte.
2. Sur l'ordinateur, donne à Ava une adresse sur ce réseau. La commande l'affiche, et peut d'abord te demander
   d'autoriser le HTTPS :

   ```bash
   tailscale serve --bg 3000
   ```

3. Dis-le à Ava, avec l'adresse affichée :

   ```bash
   echo 'HIVE_URL=https://my-computer.my-network.ts.net' >> .env
   docker compose up -d
   ```

**Avec un domaine, sur un serveur** : Ava répond de partout, et s'occupe du certificat avec
[Caddy](https://caddyserver.com). Fais pointer le domaine vers le serveur, ouvre les ports 80 et 443, puis :

```bash
echo 'HIVE_URL=https://ava.example.org' >> .env
docker compose --profile https up -d
```

Si tu as déjà un reverse proxy, n'utilise pas ce profil et fais pointer ton proxy vers `127.0.0.1:3000`.

**Sans Docker**, `npm run dev` ne répond que sur `localhost`. Mets `HIVE_URL` dans `.env`, puis lance `npm run build` et
`npm start`, qui sert Ava sur le port 3000.

## Se connecter

La première fois, Ava te demande de choisir sa langue, l'anglais ou le français, et un mot de passe d'au moins
12 caractères. Il lui faut pour cela le **code de première connexion**, affiché dans le terminal (avec Docker, dans
`docker compose logs ava`) :

```
[sign-in] No password yet. First sign-in code: ABCD-EFGH-JKLM (it changes at every restart).
```

Cette ligne est en anglais tant que tu n'as pas choisi la langue. Elle dit qu'il n'y a pas encore de mot de passe, donne
le code, et prévient qu'il change à chaque redémarrage. Seul quelqu'un qui a accès au serveur peut donc choisir le mot de
passe.

- Une session dure 30 jours.
- Réglages → Sécurité permet de changer le mot de passe ou de déconnecter tes autres appareils.
- **Mot de passe oublié** : lance `npm run forgot-password` là où sont les données. Sur Kubernetes, c'est
  `kubectl -n <namespace> exec deploy/hive -- node src/forgot-password.ts`. Ouvre ensuite Ava : un nouveau code apparaît
  dans les journaux.

## Premiers réglages

Après ta première connexion, Ava s'ouvre sur trois étapes. Tu peux sauter chacune d'elles, ou partir avec « Finir plus
tard » : Aujourd'hui garde la liste de ce qui reste à faire, avec la [sauvegarde de chaque nuit](#sauvegardes).

1. **La clé API** : colle-la, et Ava la vérifie avec un appel gratuit, puis la chiffre dans le coffre. La vérification
   passe même sans crédit sur ton compte, alors que tes agents en ont besoin pour travailler.
2. **Ton téléphone** : scanne le code pour y ouvrir Ava, puis autorise les notifications. Sur une machine sans
   [adresse en HTTPS](#une-adresse-en-https), cette étape dit comment en avoir une.
3. **Un premier agent** : écris tes sujets et choisis une heure. L'agent fait tout de suite sa première veille, et tu la
   lis sur la même page.

Ensuite, quand tu veux :
1. **Change la clé** dans Réglages → Modèles et données, sur la ligne de son fournisseur. Tu peux aussi la mettre dans
   `.env` (`ANTHROPIC_API_KEY` ou `OPENAI_API_KEY`, voir `.env.example`), mais celle des Réglages passe avant. Avec les
   deux clés, tu choisis le modèle général au même endroit.
2. **Parle à Ava** dans la page Chat.
3. **Crée un agent** depuis la Bibliothèque, en le décrivant à Ava, ou depuis Agents → Nouvel agent, avec :
   - un nom, et un identifiant qui ne change plus ensuite ;
   - une description, qui dit à Ava quand lui confier une tâche ;
   - un harnais (« Modèle », le standard, pour commencer) ;
   - un rôle.

   Puis, sur sa page, règle ses outils (onglet Outils), son horaire et son modèle (onglet Réglages).
4. **Écris dans le carnet** ce que tes agents doivent savoir : tes préférences, tes règles, des informations pratiques.

### Un modèle sur ta machine

Tes agents peuvent utiliser un modèle qui tourne chez toi, ou celui d'un autre service (OpenRouter, DeepSeek…). Relie-le à
la première étape, ou dans Réglages → Modèles et données → Un autre serveur.

1. Installe un modèle qui sait se servir d'outils, dans Ollama ou LM Studio, et règle sa longueur de contexte à 32 000 ou
   plus : au départ, Ollama donne à ses modèles trop peu à lire pour un agent.
2. Dans Ava, choisis le programme et vérifie l'adresse. Avec Docker, ta machine s'appelle `host.docker.internal`, et pas
   `localhost`. Si Ollama tourne sous Linux, mets `OLLAMA_HOST=0.0.0.0` pour que le conteneur puisse le joindre, et ferme
   son port à l'extérieur.
3. Ajoute le modèle, dis ce qu'il te coûte, puis **essaie**-le : Ava dit s'il peut travailler pour un agent.

Ces modèles n'ont pas la recherche web. Les agents qui en ont besoin, comme la veille, demandent une clé Claude ou OpenAI.
[Ce qui change avec ces modèles](how-it-works.md#models-from-another-server) (en anglais).

## Connecter tes services

Tout ceci est facultatif. Ajoute chaque service quand tu en as besoin.

### Google Drive

Ava parle directement à l'API de Google avec ton propre client OAuth : tes fichiers ne passent par aucun tiers.

1. Dans la console Google Cloud, active l'API Google Drive pour un projet. Active aussi l'API Google Sheets pour les
   feuilles de calcul, l'API Gmail pour envoyer ou lire des mails avec un compte Google, et l'API Google Calendar pour
   l'agenda.
2. Dans Google Auth Platform, configure l'écran de consentement OAuth (type « Externe ») et ajoute ton adresse comme
   utilisateur test.
3. Crée un ID client OAuth de type « Application Web », avec l'URI de redirection affichée dans Ava (`HIVE_URL` +
   `/api/oauth/google/callback`).
4. Colle l'ID et le code secret dans Outils → Google Drive, puis clique sur « Connecter Google Drive ».
5. Passe l'application en production : en mode test, Google coupe l'accès tous les 7 jours. Google te demande d'abord de
   remplir l'onglet Branding :
   - page d'accueil : `HIVE_URL/` ;
   - règles de confidentialité : `HIVE_URL/privacy`, une page publique d'Ava qui dit ce qu'elle fait des données de
     Google ;
   - domaine autorisé : celui de `HIVE_URL`.

   Va ensuite dans Audience → « Publier l'application ». Pour un usage personnel, l'écran « Google n'a pas validé cette
   application » est normal : clique sur « Paramètres avancés », puis continue. Une fois l'application publiée, reconnecte
   ce que tu avais déjà connecté : un accès donné en mode test s'arrête quand même au bout de 7 jours.

Pour limiter les agents à un dossier, colle le lien de ce dossier dans Outils → Google Drive.

### Mail

Les comptes se règlent dans Outils → Mail.
- **Un compte Google** se relie en un clic, avec le client OAuth créé plus haut et l'API Gmail activée. Il n'y a pas de
  mot de passe. Tu coches ce qu'Ava peut faire (envoyer des mails, les lire, et utiliser [l'agenda](#google-agenda)), puis
  tu acceptes la même chose chez Google. Ava ne peut jamais modifier ni supprimer tes mails.
- **Un compte SMTP** a besoin de son serveur (port 465 ou 587), de son identifiant et de son mot de passe, qui est rangé
  dans le coffre. Pour qu'Ava lise aussi ses mails, ajoute son serveur IMAP (port 993). Gmail en SMTP demande un mot de
  passe d'application.

« Envoyer un test » et « Tester la lecture » vérifient tout de suite que le compte marche. Par défaut, chaque mail attend
ton accord dans « À valider ». Active ensuite les outils de lecture dans l'onglet Outils d'un agent, avec sa protection :
un mail peut contenir des phrases écrites pour le manipuler.

### Appels et SMS

Ava appelle avec [ElevenLabs](https://elevenlabs.io) (la voix et la conversation) et [Twilio](https://www.twilio.com) (le
numéro, le réseau téléphonique et les SMS). Les deux services sont payants, et te facturent directement.

**Pour les appels :**

1. Chez Twilio, achète un numéro qui peut passer des appels vocaux. Beaucoup de pays demandent d'abord une pièce
   d'identité et une adresse.
2. Chez ElevenLabs, relie ce numéro (Agents → Phone Numbers → Import from Twilio). **Ne lui donne pas d'agent** : ceux
   qui appellent le numéro lui parleraient.
3. Chez ElevenLabs, ajoute à tes voix une voix qui parle ta langue, puis crée une clé API avec deux droits seulement :
   « Écrire » (Write) pour ElevenAgents et « Lire » (Read) pour Voix (Voices). Ajoute « Text to Speech » si cette voix
   doit aussi [lire les réponses d'Ava](#voix) dans le chat.
4. Dans Outils → Téléphone, colle la clé, puis choisis le numéro, la voix, les premiers mots de chaque appel et les pays
   qu'Ava peut appeler.

**Pour qu'on te rappelle sur ton propre téléphone**, une fois le numéro relié : dans Twilio, crée un TwiML Bin, avec le
numéro Twilio d'abord, puis le tien :

```xml
<Response><Dial callerId="+33199001234"><Number>+33639981234</Number></Dial></Response>
```

Puis, sur la page du numéro Twilio, choisis ce TwiML Bin pour « A call comes in ». Dans certains pays, un numéro affiché
aux gens que tu appelles doit pouvoir recevoir leur appel. Ton téléphone affiche le numéro Twilio, pas celui de la
personne qui appelle : Twilio peut refuser de transférer un appel sous un numéro qui n'est pas à toi. Le numéro de cette
personne est dans le journal des appels de Twilio.

**Pour les SMS :** chez Twilio, à la page « API keys & auth tokens », crée une clé API limitée (« Restricted ») avec ces
seuls droits : Messaging → Messages (read, list, create) et Voice → Calls (read). N'utilise jamais l'Auth Token du compte.
Colle ensuite la clé dans Outils → Téléphone. L'expéditeur est un nom de 11 caractères au plus, là où le pays le permet,
ou un de tes numéros Twilio qui peut envoyer des SMS. La même clé dit à Ava ce que chaque appel a coûté.

« M'appeler » et « M'envoyer un SMS » vérifient que tout marche, sur ton propre téléphone. Active ensuite le pack
Téléphone dans l'onglet Outils d'un agent. [Ce qu'Ava peut et ne peut pas en faire](how-it-works.md#calls-and-sms) (en
anglais).

Par défaut, chaque appel et chaque SMS attend ton accord. Dans Outils → Téléphone, tu peux enregistrer ton propre numéro
et tes contacts, et laisser partir sans accord ce que tu demandes toi-même dans le chat, tous les appels du chat, ou les
SMS vers ton propre numéro. Avant de le faire, lis
[ce à quoi chaque option te fait renoncer](how-it-works.md#calls-and-sms) (en anglais) et vérifie les règles de ton pays :
certains n'autorisent les appels automatisés que depuis certains numéros.

### Google Agenda

Avec le client OAuth créé plus haut et l'API Google Calendar activée, ouvre Outils → Google Agenda et ajoute un compte
Google, ou autorise l'agenda pour un compte qui envoie déjà des mails. Ava lit les agendas affichés dans ton Google
Agenda.

Pour qu'elle puisse ajouter et modifier des événements, clique sur « Autoriser les modifications » et accepte chez Google.
Active ensuite `calendar_create` et `calendar_update` dans l'onglet Outils de l'agent, Ava par exemple. Chaque
modification attend ton accord, et Ava ne supprime jamais un événement.

### Voix

Ava lit ses réponses avec les voix **Chirp 3 HD** de Google, dans sa langue :
1. dans la console Google Cloud, active l'API Cloud Text-to-Speech. La facturation doit être activée, mais le premier
   million de caractères de chaque mois est gratuit ;
2. crée une clé API limitée à cette API ;
3. colle-la dans Réglages → Ava → Voix.

Sans clé, une des voix de l'appareil lit les réponses.

**Avec une voix d'[ElevenLabs](https://elevenlabs.io)** à la place, facturée à chaque phrase (environ 0,04 $ les
1 000 caractères) :
1. crée une clé API avec deux droits, « Text to Speech » et « Lire » (Read) pour Voix (Voices), ou ajoute le premier à la
   clé des [appels](#appels-et-sms) : Ava utilise la même clé pour les deux ;
2. colle-la dans Réglages → Ava → Voix, sauf si elle est déjà dans Outils → Téléphone ;
3. choisis la voix dans la liste, clique sur « Écouter », et fixe le budget par mois. Avec l'offre gratuite, ElevenLabs
   refuse ici les voix de sa bibliothèque, même si les appels en utilisent une : prends une voix par défaut, ou une offre
   payante.

### Notifications sur ton téléphone

Les notifications demandent [une adresse en HTTPS](#une-adresse-en-https). Dans Réglages → Notifications → « Ajouter un
téléphone », scanne le code avec ton téléphone, connecte-toi, puis :
- **sur Android**, dans Chrome : « Installer », puis « Autoriser les notifications » ;
- **sur un iPhone**, dans Safari : Partager, « Sur l'écran d'accueil », puis ouvre Ava depuis son icône, connecte-toi
  encore une fois et autorise les notifications à cet endroit.

Tu choisis ensuite les sujets sur le téléphone, dans Réglages → Notifications.

Une fois installée sur Android, Ava est aussi dans la liste « Partager » des autres applications. Si l'application était
déjà installée avant la mise à jour qui ajoute cette fonction, Chrome la montre au bout d'un jour ou deux ; retirer
l'application et l'installer de nouveau la montre tout de suite.

### Tes serveurs SSH

Dans Outils → Serveurs, ajoute un serveur : Ava crée sa clé, que tu installes chez un utilisateur dédié de ce serveur
(jamais ton compte personnel). Tu choisis son accès (limité, ou complet avec sudo sans mot de passe) et si chaque commande
attend ton accord. Les agents qui ont le pack Serveurs peuvent alors y lancer des commandes.

## Sur un serveur

Les horaires et les webhooks demandent qu'Ava tourne en continu, sur un serveur. Le plus simple est
[Docker avec un domaine](#une-adresse-en-https).

### Avec Kubernetes (k3s)

C'est l'installation outillée. Les détails sont dans [deploy/README.md](../deploy/README.md) (en anglais).

1. **Prépare le serveur** une fois : k3s, Docker, un registre local, cert-manager, ton domaine, et les ports 80 et 443.
2. **Une seule fois**, crée :
   - le namespace ;
   - ta configuration, à partir de `deploy/example/` (domaine, authentification facultative) ;
   - le Secret qui contient la clé du coffre.
3. **Lance `deploy/deploy.sh`** depuis ta machine. Il construit l'image sur le serveur, puis déploie Ava. Donne-lui ton
   serveur et ta configuration dans `deploy/config.env`, copié depuis `deploy/config.env.example`.
4. **Choisis le mot de passe** avec le code affiché dans les journaux du pod.
5. **Refais les réglages** : le coffre du serveur n'est pas celui de ta machine.

À chaque nouvelle version, relance `deploy/deploy.sh`.

### Sans Docker ni Kubernetes

```bash
git clone https://github.com/harkham/ava.git && cd ava
npm ci
npm run build
HIVE_URL=https://ava.example.org npm start
```

`npm start` sert l'API et l'interface construite sur `127.0.0.1:3000` (voir `PORT` et `HOST`). Deux choses ne sont pas
fournies avec Ava, et restent à ta charge :
- **un reverse proxy en HTTPS** pour ton domaine, devant Ava : la connexion à Google, les notifications du téléphone et le
  cookie sécurisé en ont besoin ;
- **un service** qui garde le processus en marche.

> [!IMPORTANT]
> Garde une copie de la clé du coffre (`HIVE_VAULT_KEY`, ou le fichier `data/vault.key`) ailleurs que sur le serveur :
> sans elle, les secrets et les sauvegardes sont perdus. Sur Kubernetes, elle est dans le Secret `hive-env`
> (`kubectl -n <namespace> get secret hive-env -o jsonpath='{.data.HIVE_VAULT_KEY}' | base64 -d`).

## Sauvegardes

Dans Réglages → Modèles et données → Sauvegarde, colle le lien d'un dossier de ton Google Drive (Ava doit être connectée
à Drive). Chaque nuit à 3 h, et quand tu cliques sur « Sauvegarder maintenant », Ava y envoie un fichier nommé
`hive-sauvegarde-YYYY-MM-DD_HHhMM.enc`, avec la date et l'heure (`src/core/backup.ts`).

- **Ce qui est gardé** :
  - une copie cohérente de la base, prise sans arrêter Ava : réglages, carnet, conversations, historique et coffre ;
  - les agents (`data/agents/`) ;
  - le dossier partagé (`data/fichiers/`).

  Les caches sont laissés de côté.
- **Chiffrement** : AES-256-GCM, avec une clé dérivée de celle du coffre. Google ne peut donc pas lire la sauvegarde.
- **Rotation** : Ava garde les 7 dernières sauvegardes, puis la plus récente de chaque semaine pendant 4 semaines.
- **En cas d'échec** : après une coupure du réseau ou une panne de Google, Ava réessaie jusqu'à cinq fois, jusque vers
  6 h 50. Tu reçois une notification si le dernier essai échoue, ou tout de suite si Google refuse l'accès. Sans
  sauvegarde réussie pendant deux jours, Aujourd'hui affiche une alerte que tu ne peux pas masquer.
- **Restauration d'essai** : le 1er du mois à 5 h, ou avec « Essayer la restauration », Ava télécharge la dernière
  sauvegarde, la restaure dans un dossier temporaire, vérifie la base, les agents et chaque secret du coffre, puis
  supprime le tout. Ton Ava ne change pas. Tu reçois une notification si l'essai échoue.

### Restaurer

1. Télécharge la sauvegarde depuis Drive, puis, dans un clone du dépôt (avec Node 24, après `npm ci`), lance
   `HIVE_VAULT_KEY=… npm run restore -- hive-sauvegarde-….enc ./data-restored`. Remplace les points de suspension par la
   clé et le nom du fichier, ou écris `HIVE_VAULT_KEY=$(cat data/vault.key)` pour la clé. La commande vérifie la base et
   le coffre, et te laisse un dossier avec `hive.db`, `agents/` et `fichiers/`. Pour y jeter un œil d'abord, démarre Ava
   dessus : `DATA_DIR=./data-restored`, avec la même clé. Ses agents planifiés se lanceraient : fais un essai court.
2. Arrête Ava et remplace, dans son dossier de données :
   - `hive.db`, en supprimant aussi `hive.db-wal` et `hive.db-shm` ;
   - `agents/` ;
   - `fichiers/`.

   Redémarre-la ensuite avec la même clé du coffre. Sur Kubernetes :
   - lance `kubectl -n <namespace> scale deploy/hive --replicas=0` ;
   - remplace les fichiers du volume `hive-data`, par exemple avec un pod temporaire qui le monte et `kubectl cp` ;
   - redémarre avec `--replicas=1`. Le Secret `hive-env` doit garder la même `HIVE_VAULT_KEY`.

   Avec Docker, copie `data-restored` à côté de `docker-compose.yml`, puis lance ceci dans ce dossier. Les données du
   volume `ava-data` sont **remplacées** :

   ```bash
   docker compose stop ava
   docker run --rm -v ava-data:/data -v "$PWD/data-restored:/restored:ro" alpine \
     sh -c 'cd /data && rm -rf hive.db* agents fichiers && cp -r /restored/. . && chown -R 1000:1000 .'
   docker compose up -d
   ```

L'image Docker ne contient pas la commande de l'étape 1, d'où le clone, qui peut être sur une autre machine. La clé est celle
que donne `docker compose exec ava cat /data/vault.key`.

**Sur une nouvelle machine**, installe d'abord Ava et donne-lui l'ancienne clé du coffre : `HIVE_VAULT_KEY=…` dans `.env`.
Après la restauration, choisis de nouveau le dossier de sauvegarde dans Réglages : une sauvegarde ne contient pas ce choix.

## Mettre à jour

- **Avec Docker** : `docker compose pull && docker compose up -d` (ajoute `--profile https` aux deux si tu l'utilises).
- **Sur ta machine** : `git pull && npm ci`, puis relance `npm run dev`.
- **Sur Kubernetes** : relance `deploy/deploy.sh`.
- **Sans Docker ni Kubernetes** : `git pull && npm ci && npm run build`, puis redémarre `npm start`.

La base se met à jour toute seule au démarrage. La barre latérale et les réglages affichent la version publiée et le
commit dont elle est issue.

**Savoir quand** : une fois par jour, Ava demande à GitHub le numéro de la dernière version. Si elle est plus récente que
la sienne, Aujourd'hui le dit jusqu'à ce que tu masques l'annonce, avec des liens vers les nouveautés et vers cette
section, et le numéro reste à côté de la version. La demande n'envoie rien sur toi ni sur ton installation, et rien ne
s'installe jamais tout seul. Pour ne plus le demander : Réglages → Modèles et données → Nouvelles versions.

## Configuration

Les réglages se font dans l'interface. Quelques variables d'environnement les complètent, dans `.env` (voir
`.env.example`) ou dans l'environnement du processus :

| Variable | Rôle | Par défaut |
|---|---|---|
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` | clés API Claude et OpenAI, si elles ne sont pas saisies dans Réglages | (aucune) |
| `HIVE_VAULT_KEY` | clé du coffre, 32 octets en base64 (`openssl rand -base64 32`) | `data/vault.key` |
| `HIVE_URL` | adresse publique de l'interface : redirections OAuth, cookie `Secure` en https, seule origine acceptée pour les modifications | `http://localhost:5173` |
| `PORT`, `HOST` | où l'API écoute | `3000`, `127.0.0.1` |
| `DATA_DIR` | dossier des données | `./data` |
| `FUSEAU` | fuseau horaire des horaires | `Europe/Paris` |
| `HIVE_PUSH_CONTACT` | contact (`mailto:` ou `https:`) donné au service qui livre les notifications du téléphone | une adresse neutre qui ne dit rien de toi |
| `HIVE_EDITION_CODE` | `1` : le code des harnais se modifie depuis l'interface (Instructions → Avancé). `npm run dev` l'active ; en production, le code vient du dépôt | (désactivé) |

Ce que contient `data/` :
- `hive.db`, `agents/` et `fichiers/` : tes données, tes agents et le dossier partagé, compris dans les sauvegardes ;
- `vault.key` : gardes-en une copie ailleurs si la clé n'est pas dans `HIVE_VAULT_KEY` (les sauvegardes ne la
  contiennent pas) ;
- `sauvegarde.json` : le dossier de sauvegarde choisi et le résultat des dernières sauvegardes (absent des sauvegardes
  aussi) ;
- `registre-mcp.db` : le cache du registre MCP, reconstruit chaque nuit ;
- `home/`, avec Docker et Kubernetes : le cache npm des serveurs MCP.

## Venir de Hive

Ava s'appelait Hive et reprend ton installation. Garde le dossier des données et la clé du coffre. La base `hive.db`, les
variables `HIVE_*`, les sessions, l'identifiant `hive` du chat et les ressources Kubernetes gardent leur nom, par
compatibilité. Le premier démarrage met à jour le nom d'origine de l'agent du chat et sa phrase d'ouverture. Ses autres
instructions et tes conversations restent telles quelles.

Pour mettre à jour ton clone, lance `git remote set-url origin https://github.com/harkham/ava.git`, ou utilise l'adresse
SSH `git@github.com:harkham/ava.git`.

L'historique du dépôt est reparti de zéro à la version 0.3.2 : `git pull` échoue donc sur un clone plus ancien. Lance ceci
une fois, puis mets à jour comme d'habitude. Les modifications que tu as faites dans le code sont perdues. `data/` et ton
`.env` restent tels quels :

```bash
git fetch origin && git checkout main && git reset --hard origin/main
```
