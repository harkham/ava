<p align="center">
  <img src="web/public/icons/icon-192.png" width="84" alt="">
</p>

<h1 align="center">Ava</h1>

<p align="center">
  <strong>Des agents IA qui travaillent pour toi, sur ton serveur, avec les modèles de Claude ou d'OpenAI.</strong>
</p>

<p align="center">
  <a href="https://github.com/harkham/ava/releases/latest"><img src="https://img.shields.io/github/v/release/harkham/ava?color=b7a4ff" alt="Dernière version"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/harkham/ava?color=78caff" alt="Licence MIT"></a>
</p>

<p align="center">
  <a href="#ce-que-fait-ava">Ce que fait Ava</a> ·
  <a href="#démarrer">Démarrer</a> ·
  <a href="#sécurité-et-données">Sécurité</a> ·
  <a href="#documentation">Documentation</a>
</p>

<p align="center">
  🇬🇧 <a href="README.md">English</a> · 🇫🇷 Français
  <br>
  <em>Ava parle français et anglais : la langue se choisit à la première connexion, puis dans Réglages → Ava → Langue.</em>
</p>

<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/chat.jpg">
    <img src="docs/demo.webp" alt="Vingt secondes avec Ava, en anglais : une question tapée dans le chat, l'agent des dépenses trouve les chiffres, Ava prépare un mail, et il part une fois accepté depuis le téléphone." width="900">
  </picture>
</p>

Ava est une plateforme d'agents IA auto-hébergée. Tu lui parles dans un chat, au clavier ou à la voix. Elle répond
directement ou confie la tâche à l'un de tes agents. Chaque agent a un rôle, des outils, un horaire et une mémoire. Tout
ce qu'il fait est écrit dans un journal, et les actions que tu veux contrôler attendent ton accord.

Tout tourne dans un seul processus Node avec une base SQLite. Il n'y a ni file de messages ni serveur de base de données
à administrer.

## Ce que fait Ava

### Discuter avec Ava

![La page Chat, en anglais : Ava a demandé les chiffres de novembre à l'agent des dépenses, puis préparé un mail qui attend ton accord sous sa réponse.](docs/chat.jpg)

Ava répond avec ton carnet et le web, sources citées, ou sollicite plusieurs agents et fait la synthèse. Tu peux joindre
des fichiers, dicter, ou tenir une vraie conversation vocale. Demande-lui « Crée-moi un agent qui… » : elle propose son
rôle, ses outils, son horaire et son plafond de dépenses. Rien n'est créé avant ton accord.

### Des agents qui travaillent seuls

![La page Agents, en anglais : chaque agent, son mode de lancement, sa dernière exécution, la prochaine et son modèle.](docs/agents.jpg)

Un agent se lance à la demande, selon un horaire, à l'appel d'un webhook, ou **seulement s'il y a du nouveau** : Ava le
vérifie elle-même sans appeler de modèle, donc sans coût. Chaque agent peut avoir son modèle et un plafond de dépenses
par mois. La bibliothèque propose des agents et des scénarios prêts à installer, comme un briefing du matin ou un bilan
de la semaine.

### Tu gardes la main

![La page À valider, en anglais : un scénario attend une réponse, et deux suppressions de notes attendent un accord, une par une ou ensemble.](docs/approvals.jpg)

Tu règles le niveau d'accès de chaque outil, agent par agent : lecture, écriture ou **avec ton accord**. Dans ce dernier
cas, l'action attend avec ses paramètres exacts et ne s'exécute que si tu l'acceptes. Plusieurs demandes d'un même
travail s'acceptent ensemble, après avoir vu la liste. La simulation lance un agent sans rien écrire.

### Les scénarios

![L'exécution d'un scénario sur son schéma, en anglais : deux étapes sont terminées, la troisième attend ta réponse.](docs/scenario.jpg)

Enchaîne des agents sur un schéma, avec des branches en parallèle, des boucles, une exécution par élément d'une liste et
des questions pour toi en cours de route. Si une étape échoue, tu reprends à cet endroit : les étapes réussies ne sont ni
refaites ni repayées.

### Chaque exécution, visible

![La page d'une exécution, en anglais : sa durée, ses tokens, son coût, puis la réponse finale de l'agent.](docs/run.jpg)

Chaque exécution garde sa tâche, sa réponse, sa durée, ses tokens, son coût et un journal tour par tour. Tu peux comparer
un rapport au précédent, laisser un retour que l'agent relira, ou essayer d'autres modèles sur les mêmes données dans le
laboratoire.

### Et aussi

- **Un carnet** : la mémoire commune de tes agents. Tu choisis qui lit chaque note.
- **Des outils** : le web, le mail (envoi et lecture), Google Agenda, Google Drive, les fichiers et les PDF, les serveurs
  SSH, et n'importe quel serveur MCP, dont tout le registre officiel.
- **Ton téléphone** : Ava s'installe comme une app (PWA), avec des notifications par sujet et des heures de silence.
- **Un calendrier et une page de dépenses** : ce qui a tourné, ce qui est prévu, et ce que coûte chaque agent.

<p align="center">
  <img src="docs/phone.jpg" alt="Ava sur un téléphone, en anglais : le tableau de bord en thème sombre, la page À valider en thème clair, et le calendrier avec la palette Catppuccin." width="840">
</p>

## Démarrer

Il te faut Docker et une clé API [Claude](https://platform.claude.com) ou
[OpenAI](https://platform.openai.com/api-keys) (un abonnement ChatGPT ne suffit pas). Dans un dossier vide :

```bash
curl -O https://raw.githubusercontent.com/harkham/ava/main/docker-compose.yml
docker compose up -d
docker compose logs ava
```

1. Ouvre http://localhost:3000.
2. Choisis la langue et un mot de passe. Ava demande le **code de première connexion**, écrit dans les journaux.
3. Colle ta clé API dans Réglages → Modèles et données.
4. Écris à Ava dans la page Chat.

Sans Docker, avec Node 24 et git : `git clone https://github.com/harkham/ava.git`, puis `npm ci` et `npm run dev` dans le
dossier.

Les horaires, les webhooks et les notifications du téléphone demandent qu'Ava tourne en continu, sur un serveur en HTTPS.
Le [guide d'installation](docs/installation.md) l'explique, avec Google Drive, le mail, l'agenda, la voix, les sauvegardes,
les mises à jour et les variables d'environnement.

## Sécurité et données

- **Tes données restent dans ton installation**, sauf ce que tes agents envoient au fournisseur du modèle et aux services
  que tu connectes.
- **Les clés et les jetons sont chiffrés** dans la base. Ils ne sont jamais renvoyés à l'interface ni montrés au modèle.
- **Une protection contre les consignes piégées**, agent par agent : après avoir lu un mail, une page web ou un document,
  il ne modifie plus rien sans ton accord.
- **Des sauvegardes chiffrées** partent chaque nuit dans ton Google Drive si tu les actives, avec une restauration
  d'essai chaque mois.

Pour signaler une faille : [SECURITY.md](SECURITY.md).

## Documentation

Les captures et le reste de la documentation sont en anglais :

- [Installation](docs/installation.md) : installer, connecter tes services, sauvegarder, mettre à jour, configurer
- [Fonctionnement](docs/how-it-works.md) : chaque fonction, ses règles et ses limites
- [Développement](docs/development.md) : les commandes, les harnais, l'organisation du code
- [Langues](docs/languages.md) : les traductions, et comment ajouter une langue
- [Déploiement](deploy/README.md) : Kubernetes (k3s)
- [Contribuer](CONTRIBUTING.md) et [versions](CHANGELOG.md)

## Licence

[MIT](LICENSE) : tu peux utiliser, modifier et partager Ava, à condition de garder la mention de copyright.

---

Identité visuelle inspirée de [Sillage](https://marlburrow.github.io/sillage/). Les captures montrent des données
inventées.
