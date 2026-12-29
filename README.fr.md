<p align="center">
  <img src="web/public/icons/icon-192.png" width="84" alt="">
</p>

<h1 align="center">Ava</h1>

<p align="center">
  <strong>Des agents IA qui travaillent pour toi, sur ton serveur, avec les modèles de Claude, d'OpenAI ou les tiens.</strong>
</p>

<p align="center">
  <a href="https://github.com/harkham/ava/releases/latest"><img src="https://img.shields.io/github/v/release/harkham/ava?color=b7a4ff" alt="Dernière version"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/harkham/ava?color=78caff" alt="Licence MIT"></a>
</p>

<p align="center">
  <a href="https://harkham.github.io/ava/fr/">Site</a> ·
  <a href="#pourquoi-ava">Pourquoi Ava</a> ·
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

## Pourquoi Ava

**Corrige un agent, et vois la différence avant d'accepter.** Un agent qui travaille seul se trompe parfois. Quand un
assistant retient seulement ta remarque, tu découvres la fois suivante s'il a compris. Ava te le montre d'abord :

![Un changement proposé, en anglais : la ligne ajoutée aux instructions de l'agent, les boutons pour décider, puis ses réponses avant et après.](docs/improvement.jpg)

1. **Tu dis ce qui ne va pas**, en une phrase, sous le rapport.
2. **L'agent corrige ses propres instructions**, en changeant le moins possible. Tu vois quelles lignes changent.
3. **Ava les essaie sur des exécutions passées** : celle que tu as corrigée, puis une autre, pour vérifier que ce qui
   marchait marche encore. Elle prend la dernière que tu as jugée bonne, s'il y en a une. Elle utilise les données
   enregistrées à l'époque : rien n'est envoyé ni modifié.
4. **Tu compares les réponses avant et après**, puis tu acceptes ou non. Les instructions précédentes sont gardées, et tu
   peux y revenir.
5. **Ava garde la correction** : elle la revérifie quand les instructions ou le modèle de l'agent changent, et te prévient
   si l'erreur est de retour.

Après trois échecs de suite, l'agent cherche la cause tout seul. Ces essais et ces vérifications sont facturés comme le
reste de son travail, dans la limite de son plafond par mois :
[comment ça marche](docs/how-it-works.md#when-an-agent-improves) (en anglais).

**Donne à un agent un modèle qui tourne sur ta machine.** Relie [Ollama](https://ollama.com) ou
[LM Studio](https://lmstudio.ai), et ce que lit cet agent ne part plus chez un fournisseur d'IA. Tu choisis agent par
agent : ton modèle vérifie tes serveurs gratuitement, Claude ou OpenAI fait le travail difficile. Et tu sais si le modèle
est à la hauteur : Ava l'essaie sur une petite tâche, le laboratoire le compare aux autres sur tes exécutions passées, et
tes corrections sont revérifiées quand un agent change de modèle. Les modèles d'OpenRouter ou de DeepSeek marchent aussi.
Seuls Claude et OpenAI cherchent sur le web. [Relier un modèle](docs/installation.fr.md#un-modèle-sur-ta-machine)

**Choisis ce que chaque agent sait.** La mémoire de tes agents est un carnet que tu lis et que tu corriges. Pour chaque
note, tu choisis qui la reçoit. Les autres ne savent même pas qu'elle existe : un mail piégé ne peut pas faire dire à
l'agent Mail une note sur tes comptes qu'il n'a jamais reçue. [Le carnet](docs/how-it-works.md#the-notebook) (en anglais)

**Au réveil, des demandes plutôt que des refus.** Un agent qui a besoin de ton accord à 3 h du matin laisse une demande qui
n'expire pas. Tu l'acceptes le matin, et Ava exécute exactement ce que tu as lu.

### Et les autres outils ?

Ils sont bons, chacun à sa façon :

- **ChatGPT Dots**, si tu veux ne rien installer, payer un prix fixe, et donner un navigateur à ton agent. Tu ne peux pas
  voir ou corriger un souvenir précis.
- **OpenClaw**, si tu veux lui parler depuis WhatsApp, Signal ou Discord. Par défaut, une demande d'accord expire au bout
  de 30 minutes.
- **Hermes Agent**, si tu vis dans un terminal, ou si tu veux des dizaines de fournisseurs de modèles. Par défaut, il écrit
  librement sa mémoire et ses compétences.
- **n8n**, si tu relies beaucoup d'applications avec des étapes fixes, ou si tu travailles en équipe. Pour tester un
  changement, tu prépares toi-même les exemples.
- **Ava**, si tes agents travaillent quand tu ne regardes pas, et que tu veux vérifier leur travail, le corriger et le
  comprendre.

Lu dans leur documentation le 29 décembre 2026 : [la comparaison complète et ses sources](docs/comparison.md) (en anglais).

## Ce que fait Ava

### Discuter avec Ava

![La page Chat, en anglais : Ava a demandé les chiffres de novembre à l'agent des dépenses, puis préparé un mail qui attend ton accord sous sa réponse.](docs/chat.jpg)

Ava répond avec ton carnet et le web, sources citées, ou sollicite plusieurs agents et fait la synthèse. Tu peux joindre
des fichiers, dicter, ou tenir une vraie conversation vocale, qui peut commencer dès l'ouverture de l'application sur un
téléphone Android. Demande-lui « Crée-moi un agent qui… » : elle propose son rôle, ses outils, son horaire et son plafond
de dépenses ; « décale les actualités à 8 h », et elle montre ce qui changerait. Rien ne se fait avant ton accord.
Dis « Rappelle-moi de… » : la notification arrive à l'heure dite, avec un SMS ou un appel sur ton téléphone si tu le
demandes. Sur Android, partage une page, une photo ou un fichier vers Ava depuis n'importe quelle application : il
attend dans le champ du message, avec ce que tu veux en faire.

### Des agents qui travaillent seuls

![La page Agents, en anglais : chaque agent, son mode de lancement, sa dernière exécution, la prochaine et son modèle.](docs/agents.jpg)

Un agent se lance à la demande, selon un horaire, à l'appel d'un webhook, ou **seulement s'il y a du nouveau** : Ava le
vérifie elle-même sans appeler de modèle, donc sans coût. Chaque agent peut avoir son modèle et un plafond de dépenses
par mois. La bibliothèque propose des agents prêts à installer, comme un briefing du matin ou un bilan de la semaine.

Un agent n'échoue pas en silence. Si un service dont il a besoin est coupé, Ava le met en pause avant qu'il ne tourne pour
rien, t'envoie une seule notification avec un bouton pour reconnecter, puis lui fait rattraper ce qu'il a manqué.

### Une fois par jour, l'essentiel

![Le message du jour, en anglais : une question, un changement proposé et deux suppressions à décider sur place, et un champ pour répondre à Ava.](docs/daily.jpg)

Chaque matin, Ava envoie un seul message : ce qui est nouveau, ce qui attend ta décision et ce qui est prévu. Tu décides
sur place et tu lui réponds en bas de la page. Il est écrit sans appeler de modèle, donc sans coût. Si elle n'a rien à
dire, elle se tait.

### Des appels et des SMS, en ton nom

![Le compte rendu d'un appel, en anglais : Ava a réservé une table au restaurant, avec un résumé, le but de l'appel et ce qui s'est dit.](docs/call.jpg)

Demande à Ava de réserver une table ou de déplacer un rendez-vous : elle appelle avec une voix naturelle, puis t'écrit un
compte rendu. Tu choisis ses premiers mots, qui disent à la personne qu'une IA appelle pour toi. Là où le pays le permet,
un SMS part sous ton nom. **Chaque appel et chaque SMS attend ton accord**, avec le numéro et de quoi il s'agit. Tu choisis
aussi les pays qu'elle peut appeler et un budget par mois, et personne ne peut l'appeler.

Si tu préfères, le demander toi-même dans le chat suffit. Enregistre ton numéro et tes contacts, écris « Envoie-moi un
SMS » ou « Appelle Camille et dis que j'aurai dix minutes de retard », et ça part au bout de 5 secondes, sauf si tu
annules. Un agent programmé, ou une conversation qui a lu une page web ou un email, attend toujours ton accord. Deux autres
options vont plus loin : tous les appels du chat partent ainsi, même vers un numéro qu'Ava a trouvé sur le web, et les SMS
vers ton propre numéro partent tout seuls, pour un résumé du jour ou une alerte.

Il te faut tes propres comptes [ElevenLabs](https://elevenlabs.io) et [Twilio](https://www.twilio.com), qui te facturent
directement : [comment les relier](docs/installation.fr.md#appels-et-sms).

### Tu gardes la main

![La page À valider, en anglais : un agent attend une réponse, et deux suppressions de notes attendent un accord, une par une ou ensemble.](docs/approvals.jpg)

Tu règles le niveau d'accès de chaque outil, agent par agent : lecture, écriture ou **avec ton accord**. Dans ce dernier
cas, l'action attend avec ses paramètres exacts et ne s'exécute que si tu l'acceptes. Plusieurs demandes d'un même
travail s'acceptent ensemble, après avoir vu la liste. La simulation lance un agent sans rien écrire.

### Chaque exécution, visible

![La page d'une exécution, en anglais : sa durée, ses tokens, son coût, puis la réponse finale de l'agent.](docs/run.jpg)

Chaque exécution garde sa tâche, sa réponse, sa durée, ses tokens, son coût et un journal tour par tour. Tu peux comparer
un rapport au précédent, dire ce que l'agent devrait mieux faire, ou essayer d'autres modèles sur les mêmes données dans
le laboratoire.

### Et aussi

- **Un carnet** : la mémoire commune de tes agents. Tu choisis qui lit chaque note.
- **Des outils** : le web, le mail (envoi et lecture), Google Agenda (lire, et ajouter ou déplacer un événement avec ton
  accord), Google Drive, les fichiers et les PDF, les serveurs SSH, et n'importe quel serveur MCP, dont tout le registre
  officiel.
- **Des modèles** : Claude, OpenAI, un modèle sur ta machine ou un autre service, pour chaque agent.
- **Ton téléphone** : Ava s'installe comme une app (PWA), avec des notifications par sujet et des heures de silence.
- **Un calendrier et une page de dépenses** : ce qui a tourné, ce qui est prévu, et ce que coûte chaque agent.

<p align="center">
  <img src="docs/phone.jpg" alt="Ava sur un téléphone, en anglais : le tableau de bord en thème sombre, la page À valider en thème clair, et le calendrier avec la palette Catppuccin." width="840">
</p>

## Démarrer

Il te faut Docker et une clé API [Claude](https://platform.claude.com) ou
[OpenAI](https://platform.openai.com/api-keys) (un abonnement ChatGPT ne suffit pas), ou
[un modèle sur ta machine](docs/installation.fr.md#un-modèle-sur-ta-machine), sans recherche web. Dans un dossier vide :

```bash
curl -O https://raw.githubusercontent.com/harkham/ava/main/docker-compose.yml
docker compose up -d
docker compose logs ava
```

1. Ouvre http://localhost:3000.
2. Choisis la langue et un mot de passe. Ava demande le **code de première connexion**, écrit dans les journaux.
3. Suis les trois premières étapes : la clé API, ton téléphone, et un premier agent qui suit l'actualité de tes sujets.
4. Écris à Ava dans la page Chat.

Sans Docker, avec Node 24 et git : `git clone https://github.com/harkham/ava.git`, puis `npm ci` et `npm run dev` dans le
dossier.

Les horaires demandent qu'Ava tourne en continu, et les notifications du téléphone une adresse en HTTPS : privée avec
Tailscale, ou un serveur avec un domaine. Le [guide d'installation](docs/installation.fr.md#une-adresse-en-https) explique les
deux, avec Google Drive, le mail, l'agenda, les appels et les SMS, la voix, les sauvegardes, les mises à jour et les
variables d'environnement.

## Sécurité et données

- **Tes données restent dans ton installation**, sauf ce que tes agents envoient au fournisseur du modèle et aux services
  que tu connectes. Avec un modèle sur ta machine, il n'y a pas de fournisseur.
- **Les clés et les jetons sont chiffrés** dans la base. Ils ne sont jamais renvoyés à l'interface ni montrés au modèle.
- **Une protection contre les consignes piégées**, agent par agent : après avoir lu un mail, une page web ou un document,
  il ne modifie plus rien sans ton accord.
- **Des sauvegardes chiffrées** partent chaque nuit dans ton Google Drive si tu les actives, avec une restauration
  d'essai chaque mois.

Pour signaler une faille : [SECURITY.md](SECURITY.md).

## Documentation

Le guide d'installation est en français. Les captures et le reste de la documentation sont en anglais :

- [Installation](docs/installation.fr.md) : installer, connecter tes services, sauvegarder, mettre à jour, configurer
- [Fonctionnement](docs/how-it-works.md) : chaque fonction, ses règles et ses limites
- [Comparaison](docs/comparison.md) : Ava à côté de ChatGPT Dots, OpenClaw, Hermes Agent et n8n, avec les sources
- [Développement](docs/development.md) : les commandes, les harnais, l'organisation du code
- [Langues](docs/languages.md) : les traductions, et comment ajouter une langue
- [Déploiement](deploy/README.md) : Kubernetes (k3s)
- [Contribuer](CONTRIBUTING.md) et [versions](CHANGELOG.md)

## Licence

[MIT](LICENSE) : tu peux utiliser, modifier et partager Ava, à condition de garder la mention de copyright.

---

Identité visuelle inspirée de [Sillage](https://marlburrow.github.io/sillage/). Les captures montrent des données
inventées.
