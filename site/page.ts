// The website of Ava, one page in two languages: each text is written once in English and once in French, side by side,
// so that one never changes without the other. It follows a day of Ava, and its sky goes from night to day and back
// (style.css). `npm run site:build` writes it to site/dist (scripts/site.ts).
//
// Everything said here must be true of the released version: docs/how-it-works.md is the reference.

export const LANGUAGES = ['en', 'fr'] as const;
export type SiteLanguage = (typeof LANGUAGES)[number];

export const ADDRESS = 'https://harkham.github.io/ava/';
const REPOSITORY = 'https://github.com/harkham/ava';
const DOCS = `${REPOSITORY}/blob/main/docs`;

/** The commands of the README's quick start: test/site.test.ts checks that they are the same. */
export const COMMANDS = [
  'curl -O https://raw.githubusercontent.com/harkham/ava/main/docker-compose.yml',
  'docker compose up -d',
  'docker compose logs ava',
];

/** The call of the demo, second by second. */
const SAID: Array<[at: number, who: 'ava' | 'them', en: string, fr: string]> = [
  [0, 'ava', 'Hello, I am Ava, Alex’s AI assistant. I would like to book a table for this Friday.', 'Bonjour, je suis Ava, l’assistante IA d’Alex. Je voudrais réserver une table pour vendredi.'],
  [7, 'them', 'Hello! For how many people, and at what time?', 'Bonjour ! Pour combien de personnes, et à quelle heure ?'],
  [11, 'ava', 'Four people, at 8 pm, please.', 'Quatre personnes, à 20 h, s’il vous plaît.'],
  [15, 'them', 'At 8 we are full, I am afraid. I still have a table at 8:30.', 'À 20 h, nous sommes complets. Il me reste une table à 20 h 30.'],
  [21, 'ava', '8:30 is fine. Could it be on the terrace?', '20 h 30, c’est parfait. Serait-ce possible en terrasse ?'],
  [26, 'them', 'Yes, no problem. Under what name?', 'Oui, sans problème. À quel nom ?'],
  [30, 'ava', 'Under the name Alex. So that is Friday at 8:30 pm, four people, on the terrace. Thank you, have a good day!', 'Au nom d’Alex. Donc vendredi à 20 h 30, quatre personnes, en terrasse. Merci, bonne journée !'],
];

/** An invented number, in the range that French films use. It never breaks in two. */
const NUMBER = '+33 1 99 00 12 34'.replaceAll(' ', '\u00a0');

const clock = (seconds: number) => `0:${String(seconds).padStart(2, '0')}`;

const LOGO = `<svg class="logo" viewBox="0 4 32 24" aria-hidden="true"><path d="M0 27 10 5h5L5 27zM10 5h5l9 22h-5z" fill="#b7a4ff"/><path d="M19 27 27 5h5l-8 22z" fill="#78caff"/></svg>`;

export function page(language: SiteLanguage): string {
  // French puts a space that does not break before its double punctuation marks.
  const t = (en: string, fr: string) => (language === 'fr' ? fr.replace(/ ([:;?!»])/g, '\u00a0$1').replace(/« /g, '«\u00a0') : en);
  /** From this page to the files at the root of the site. */
  const root = language === 'en' ? '' : '../';
  const other = language === 'en' ? { href: 'fr/', lang: 'fr', name: 'Français' } : { href: '../', lang: 'en', name: 'English' };
  const readme = language === 'en' ? 'README.md' : 'README.fr.md';
  const image = (name: string, width: number, height: number, alt: string) =>
    `<img src="${root}images/${name}.webp" width="${width}" height="${height}" alt="${alt}" loading="lazy" decoding="async">`;
  /** A screen of the computer, and that of the phone where the first one would be too small to read. */
  const screens = (name: string, width: number, height: number, alt: string) =>
    `<picture><source media="(max-width: 720px)" srcset="${root}images/${name}-phone.webp" width="780" height="1688">${image(name, width, height, alt)}</picture>`;
  const hour = (time: string) => `<time class="hour" datetime="${time}">${time}</time>`;

  const title = t('Ava: AI agents on your own server', 'Ava : des agents IA sur ton propre serveur');
  const description = t(
    'Self-hosted AI agents that work all day and wait for your approval before they act. Chat, voice, schedules, calls. With Claude or OpenAI models. Open source.',
    'Des agents IA auto-hébergés qui travaillent toute la journée et attendent ton accord avant d’agir. Chat, voix, horaires, appels. Avec les modèles de Claude ou d’OpenAI. Open source.',
  );
  const address = language === 'en' ? ADDRESS : `${ADDRESS}fr/`;

  return `<!doctype html>
<html lang="${language}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self'; style-src 'self'; font-src 'self'; script-src 'self'; base-uri 'none'; form-action 'none'">
<title>${title}</title>
<meta name="description" content="${description}">
<link rel="canonical" href="${address}">
<link rel="alternate" hreflang="en" href="${ADDRESS}">
<link rel="alternate" hreflang="fr" href="${ADDRESS}fr/">
<link rel="alternate" hreflang="x-default" href="${ADDRESS}">
<meta property="og:type" content="website">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${description}">
<meta property="og:url" content="${address}">
<meta property="og:image" content="${ADDRESS}images/social-preview.jpg">
<meta name="twitter:card" content="summary_large_image">
<meta name="theme-color" content="#0a0d20">
<link rel="icon" href="${root}favicon.svg" type="image/svg+xml">
<link rel="preload" href="${root}fonts/archivo.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="${root}style.css">
<script src="${root}page.js"></script>
</head>
<body>
<a class="skip" href="#day">${t('Skip to the content', 'Aller au contenu')}</a>

<div class="night">
<header class="top wrap">
  <a class="brand" href="#top" id="top">${LOGO}Ava</a>
  <nav aria-label="${t('Main', 'Principale')}">
    <a href="${REPOSITORY}/blob/main/${readme}#documentation">Documentation</a>
    <a href="${REPOSITORY}">GitHub</a>
    <a href="${other.href}" lang="${other.lang}" hreflang="${other.lang}">${other.name}</a>
  </nav>
</header>

<main id="day">
<section class="hero wrap">
  <div class="pitch">
    <h1><span>${t('Ava works all day.', 'Ava travaille toute la journée.')}</span> <span>${t('You say yes or no.', 'Toi, tu dis oui ou non.')}</span></h1>
    <p class="lede">${t(
      'AI agents on your own server, with Claude or OpenAI models. They search, write, keep watch and even make phone calls. What you want to control waits for your answer.',
      'Des agents IA sur ton propre serveur, avec les modèles de Claude ou d’OpenAI. Ils cherchent, écrivent, surveillent et passent même des appels. Ce que tu veux contrôler attend ta réponse.',
    )}</p>
    <p class="actions"><a class="button" href="#install">${t('Install Ava', 'Installer Ava')}</a> <a class="quiet" href="${REPOSITORY}">${t('Read the code', 'Lire le code')}</a></p>
  </div>

  <div class="try">
    <div class="request" id="request">
      <div class="pane ask">
        <p class="who"><strong>Ava</strong> ${t('requests', 'demande')} <code>phone_call</code></p>
        <h2>${t(`Call The Blue Olive at ${NUMBER}, for 5 minutes at most`, `Appeler L’Olive bleue au ${NUMBER}, pendant 5 minutes au plus`)}</h2>
        <dl>
          <dt>${t('Purpose', 'But de l’appel')}</dt>
          <dd>${t('Book a table for four this Friday at 8 pm, under the name Alex. Between 7:30 and 9 pm is fine too. On the terrace if possible.', 'Réserver une table pour quatre vendredi à 20 h, au nom d’Alex. Entre 19 h 30 et 21 h, ça va aussi. En terrasse si possible.')}</dd>
          <dt>${t('First words', 'Premiers mots')}</dt>
          <dd>${t('“Hello, I am Ava, Alex’s AI assistant.”', '« Bonjour, je suis Ava, l’assistante IA d’Alex. »')}</dd>
        </dl>
        <p class="decide"><button type="button" class="button" data-do="accept">${t('Accept and run', 'Accepter et exécuter')}</button> <button type="button" class="outline" data-do="decline">${t('Decline', 'Refuser')}</button></p>
      </div>
      <div class="pane call" tabindex="-1" aria-label="${t('The call', 'L’appel')}">
        <p class="who"><strong>${t('The Blue Olive', 'L’Olive bleue')}</strong> <span class="timer" aria-hidden="true">0:41</span></p>
        <ol class="said" role="log">
          ${SAID.map(([at, who, en, fr]) => `<li class="${who}" data-at="${at}"><span>${who === 'ava' ? 'Ava' : t('The restaurant', 'Le restaurant')}, ${clock(at)}</span>${t(en, fr)}</li>`).join('\n          ')}
        </ol>
        <div class="report" role="status">
          <p><strong>${t('The table is booked: Friday at 8:30 pm, for four people, on the terrace.', 'La table est réservée : vendredi à 20 h 30, pour quatre personnes, en terrasse.')}</strong> ${t('8 pm was full.', 'À 20 h, c’était complet.')}</p>
          <p class="cost">${t('41 seconds on the phone, $0.08', '41 secondes au téléphone, 0,08 $')} <button type="button" class="again" data-do="again">${t('Start again', 'Recommencer')}</button></p>
        </div>
      </div>
      <div class="pane declined" tabindex="-1">
        <h2>${t('Declined. Ava called no one.', 'Refusé. Ava n’a appelé personne.')}</h2>
        <p>${t('Your decision is in the log. You could also have told her why: she would take it into account next time.', 'Ta décision est dans le journal. Tu aurais aussi pu lui dire pourquoi : elle en tiendrait compte la prochaine fois.')}</p>
        <p class="decide"><button type="button" class="outline" data-do="again">${t('Ask me again', 'Redemande-moi')}</button></p>
      </div>
    </div>
    <p class="aside">${t('Go on, decide. This is a demo: nobody gets called.', 'Vas-y, décide. C’est une démo : personne n’est appelé.')}</p>
  </div>
</section>

<section class="entry small wrap">
  ${hour('03:00')}
  <div class="text">
    <h2>${t('The backup leaves while you sleep', 'La sauvegarde part pendant que tu dors')}</h2>
    <p>${t(
      'Once you turn it on, an encrypted copy of everything goes to your Google Drive every night. On the 1st of each month, Ava restores one in a temporary folder, to be sure it would work.',
      'Une fois activée, une copie chiffrée de tout part chaque nuit sur ton Google Drive. Le 1er de chaque mois, Ava en restaure une dans un dossier temporaire, pour être sûre que ça marcherait.',
    )}</p>
  </div>
</section>
</div>

<div class="sky dawn" aria-hidden="true"></div>

<div class="daylight">
<section class="entry news wrap">
  <div class="text">
    ${hour('07:00')}
    <h2>${t('An agent has already read the web for you', 'Un agent a déjà lu le web pour toi')}</h2>
    <p>${t(
      'Each agent has a role, tools, a schedule and a memory. This one gathers the news on your topics. Another only wakes up when there is something new: Ava looks for it without calling a model, so looking costs nothing.',
      'Chaque agent a un rôle, des outils, un horaire et une mémoire. Celui-ci rassemble les actualités de tes sujets. Un autre ne se réveille que s’il y a du nouveau : Ava le vérifie sans appeler de modèle, donc sans coût.',
    )}</p>
    <p>${t('Every run is kept: what it did at each step, how long it took, what it cost.', 'Chaque exécution est gardée : ce qui a été fait à chaque étape, sa durée, son coût.')}</p>
  </div>
  <div class="shot bleed">${screens('run', 1920, 1200, t('The page of a run: started by the schedule at 7:00, 1 min 36 s, $0.16, then five news items with their sources.', 'La page d’une exécution, en anglais : lancée par l’horaire à 7 h, 1 min 36 s, 0,16 $, puis cinq actualités avec leurs sources.'))}</div>
</section>

<section class="entry morning wrap">
  <div class="phone">${image('daily', 780, 1688, t('The message of the day on a phone: a question to answer and a proposed change to decide on, with a box to answer Ava.', 'Le message du jour sur un téléphone, en anglais : une question, un changement proposé à décider, et un champ pour répondre à Ava.'))}</div>
  <div class="text">
    ${hour('07:30')}
    <h2>${t('One message to start the day', 'Un seul message pour commencer la journée')}</h2>
    <p>${t(
      'What is new, what waits for your decision, what comes next. You decide on the spot, from your phone, and answer Ava at the bottom. With nothing to say, she stays quiet.',
      'Ce qui est nouveau, ce qui attend ta décision, ce qui est prévu. Tu décides sur place, depuis ton téléphone, et tu réponds à Ava en bas de la page. Si elle n’a rien à dire, elle se tait.',
    )}</p>
  </div>
</section>

<section class="entry chat wrap">
  <div class="text">
    ${hour('10:20')}
    <h2>${t('You ask, and she finds who knows', 'Tu demandes, elle trouve qui sait')}</h2>
    <p>${t(
      'Ava answers from your notebook and the web, with her sources, or hands the question to one of your agents. Here, Spending has the figures.',
      'Ava répond avec ton carnet et le web, sources citées, ou confie la question à l’un de tes agents. Ici, c’est l’agent des dépenses qui a les chiffres.',
    )}</p>
    <p>${t('Then she writes the email. It is ready, attachment included, and it stays there until you accept it.', 'Puis elle écrit le mail. Il est prêt, pièce jointe comprise, et il reste là tant que tu ne l’as pas accepté.')}</p>
    <p>${t(
      'Say “Create an agent that…” and she proposes its role, its tools, its schedule and its spending cap. That waits for your yes too.',
      'Dis « Crée-moi un agent qui… » : elle propose son rôle, ses outils, son horaire et son plafond de dépenses. Ça aussi attend ton oui.',
    )}</p>
  </div>
  <div class="shot">${screens('chat', 1260, 1605, t('The chat: the November figures by category, then an email to Camille with its exact content and two buttons, Accept and run, and Decline.', 'Le chat, en anglais : les chiffres de novembre par catégorie, puis un mail pour Camille avec son contenu exact et deux boutons, accepter ou refuser.'))}</div>
</section>

<section class="entry voice-of wrap">
  ${hour('12:40')}
  <h2 class="quote">${t('“Hello, I am Ava, Alex’s AI assistant.”', '« Bonjour, je suis Ava, l’assistante IA d’Alex. »')}</h2>
  <div class="columns">
    <p>${t(
      'She calls to book a table or move an appointment, then writes you a report with everything that was said. You choose her first words, which tell the person that an AI is calling.',
      'Elle appelle pour réserver une table ou déplacer un rendez-vous, puis t’écrit un compte rendu avec tout ce qui s’est dit. Tu choisis ses premiers mots, qui disent à la personne que c’est une IA qui appelle.',
    )}</p>
    <p>${t(
      'Each call and each SMS waits for your approval, unless you decide otherwise, within the countries and the monthly budget you set. It needs your own ElevenLabs and Twilio accounts.',
      'Chaque appel et chaque SMS attend ton accord, sauf si tu en décides autrement, dans les pays et le budget mensuel que tu fixes. Il te faut tes propres comptes ElevenLabs et Twilio.',
    )}</p>
  </div>
</section>

<section class="entry outage wrap">
  <div class="text">
    ${hour('15:10')}
    <h2>${t('A connection drops. Nothing is lost.', 'Une connexion tombe. Rien n’est perdu.')}</h2>
    <p>${t(
      'Ava checks the services her scheduled agents need. If one is cut, she pauses those agents before they run for nothing, and tells you once.',
      'Ava vérifie les services dont ses agents programmés ont besoin. Si l’un est coupé, elle met ces agents en pause avant qu’ils ne tournent pour rien, et te prévient une seule fois.',
    )}</p>
  </div>
  <ol class="line">
    <li class="cut"><time datetime="15:10">15:10</time> <strong>${t('Google Drive is cut', 'Google Drive est coupé')}</strong> ${t('The agents that need it are paused. The others carry on.', 'Les agents qui en ont besoin sont en pause. Les autres continuent.')}</li>
    <li class="paused"><time datetime="15:11">15:11</time> <strong>${t('One notification', 'Une seule notification')}</strong> ${t('With a button to reconnect.', 'Avec un bouton pour reconnecter.')}</li>
    <li class="back"><time datetime="17:02">17:02</time> <strong>${t('You reconnect', 'Tu reconnectes')}</strong> ${t('Each agent does the work it missed, once.', 'Chaque agent rattrape ce qu’il a manqué, une fois.')}</li>
  </ol>
</section>
</div>

<div class="sky dusk" aria-hidden="true"></div>

<div class="night">
<section class="entry improve wrap">
  <div class="text">
    ${hour('18:30')}
    <h2>${t('Say what was wrong. The agent proposes a fix.', 'Dis ce qui n’allait pas. L’agent propose une correction.')}</h2>
    <p>${t(
      'It proposes a change to its own instructions, tries it on past runs, and shows you the answers before and after. You apply it, or not.',
      'Il propose un changement de ses propres instructions, l’essaie sur des exécutions passées, et te montre les réponses avant et après. Tu l’appliques, ou pas.',
    )}</p>
  </div>
  <dl class="change">
    <dt>${t('You, about the news of the day', 'Toi, sur les actualités du jour')}</dt>
    <dd class="remark">${t('No “nothing notable” point: four points are enough.', 'Pas de point « rien à signaler » : quatre points suffisent.')}</dd>
    <dt>${t('The line it wants to add to its instructions', 'La ligne qu’il veut ajouter à ses instructions')}</dt>
    <dd class="added">${t('One point per topic that has something new, with its source. Leave the other topics out, without mentioning them.', 'Un point par sujet qui a du nouveau, avec sa source. Laisse les autres sujets de côté, sans les mentionner.')}</dd>
  </dl>
</section>

<section class="entry aloud wrap">
  <div class="phone">${image('speaking', 780, 1688, t('The voice conversation on a phone: Ava is saying how much was spent going out in November.', 'La conversation vocale sur un téléphone, en anglais : Ava dit combien ont coûté les sorties de novembre.'))}</div>
  <div class="text">
    ${hour('20:10')}
    <h2>${t('Hands full? Talk to her.', 'Les mains prises ? Parle-lui.')}</h2>
    <p>${t(
      'A real conversation, out loud: she listens, hands the work to the right agent, and tells you the answer. On an Android phone, it can start as soon as you open the app.',
      'Une vraie conversation, à voix haute : elle écoute, confie le travail au bon agent et te dit la réponse. Sur un téléphone Android, elle peut commencer dès l’ouverture de l’application.',
    )}</p>
  </div>
</section>

<section class="entry small wrap">
  ${hour('22:00')}
  <div class="text">
    <h2>${t('She keeps it for tomorrow', 'Elle garde ça pour demain')}</h2>
    <p>${t(
      'During the quiet hours you choose, notifications wait until morning. Only the reminders you asked for still ring.',
      'Pendant les heures de silence que tu choisis, les notifications attendent le matin. Seuls les rappels que tu as demandés sonnent encore.',
    )}</p>
  </div>
</section>

<section class="reach wrap">
  <h2>${t('What you can put in her hands', 'Ce que tu peux lui confier')}</h2>
  <p class="list">${t(
    'The web, your email, Google Calendar, Google Drive, files and PDFs, your SSH servers, a notebook your agents share, and any MCP server.',
    'Le web, tes mails, Google Agenda, Google Drive, des fichiers et des PDF, tes serveurs SSH, un carnet que tes agents partagent, et n’importe quel serveur MCP.',
  )}</p>
  <div class="columns">
    <div>
      <h3>${t('You set the limits', 'Tu fixes les limites')}</h3>
      <p>${t(
        'Agent by agent and tool by tool: read, write, or with your approval. Each agent can have a monthly spending cap.',
        'Agent par agent, outil par outil : lecture, écriture, ou avec ton accord. Chaque agent peut avoir un plafond de dépenses par mois.',
      )}</p>
    </div>
    <div>
      <h3>${t('A trap in an email stays a sentence', 'Un piège dans un mail reste une phrase')}</h3>
      <p>${t(
        'Once a protected agent has read an email, a web page or a document, it can no longer change anything without your approval.',
        'Dès qu’un agent protégé a lu un mail, une page web ou un document, il ne peut plus rien modifier sans ton accord.',
      )}</p>
    </div>
    <div>
      <h3>${t('It stays at your place', 'Ça reste chez toi')}</h3>
      <p>${t(
        'One process and one SQLite file, on your machine. Your keys are encrypted and never shown to the model. Only what your agents send to the model and to the services you connect goes out.',
        'Un processus et un fichier SQLite, sur ta machine. Tes clés sont chiffrées et jamais montrées au modèle. Seul sort ce que tes agents envoient au modèle et aux services que tu relies.',
      )}</p>
    </div>
  </div>
</section>

<section class="install wrap" id="install">
  <h2>${t('Start tonight', 'Commence ce soir')}</h2>
  <div class="steps">
    <p>${t(
      'You need Docker, and an API key from <a href="https://platform.claude.com">Claude</a> or <a href="https://platform.openai.com/api-keys">OpenAI</a>. In an empty folder:',
      'Il te faut Docker et une clé API <a href="https://platform.claude.com">Claude</a> ou <a href="https://platform.openai.com/api-keys">OpenAI</a>. Dans un dossier vide :',
    )}</p>
    <div class="terminal">
      <pre tabindex="0" aria-label="${t('Commands', 'Commandes')}"><code id="commands">${COMMANDS.join('\n')}</code></pre>
      <button type="button" class="outline" data-copy="commands" data-done="${t('Copied', 'Copié')}">${t('Copy', 'Copier')}</button>
    </div>
    <ol>
      <li>${t('Open <strong>http://localhost:3000</strong> and choose a password, with the code printed by the last command.', 'Ouvre <strong>http://localhost:3000</strong> et choisis un mot de passe, avec le code affiché par la dernière commande.')}</li>
      <li>${t('Paste your API key.', 'Colle ta clé API.')}</li>
      <li>${t('Give your first agent a few topics. You read its first report on the same page.', 'Donne quelques sujets à ton premier agent. Tu lis son premier rapport sur la même page.')}</li>
    </ol>
    <p><a href="${DOCS}/${t('installation.md', 'installation.fr.md')}">${t('The installation guide', 'Le guide d’installation')}</a> ${t('covers your phone, a server, backups and updates.', 'couvre le téléphone, un serveur, les sauvegardes et les mises à jour.')}</p>
  </div>
  <aside>
    <h3>${t('Good to know first', 'À savoir avant')}</h3>
    <ul>
      <li>${t('Ava is made for one person: one password, no accounts.', 'Ava est faite pour une seule personne : un mot de passe, pas de comptes.')}</li>
      <li>${t('Ava is free. You pay the model provider for what you use, and a ChatGPT subscription is not enough.', 'Ava est gratuite. Tu paies au fournisseur du modèle ce que tu consommes, et un abonnement ChatGPT ne suffit pas.')}</li>
      <li>${t('The project is young. It is not at version 1.0 yet, and it changes quickly.', 'Le projet est jeune. Il n’est pas encore en version 1.0, et il change vite.')}</li>
      <li>${t('She speaks English and French.', 'Elle parle français et anglais.')}</li>
    </ul>
  </aside>
</section>
</main>

<footer class="wrap">
  <p class="brand">${LOGO}Ava</p>
  <nav aria-label="${t('More', 'Plus')}">
    <a href="${REPOSITORY}">GitHub</a>
    <a href="${DOCS}/how-it-works.md">${t('How it works', 'Comment ça marche')}</a>
    <a href="${REPOSITORY}/blob/main/CHANGELOG.md">${t('Changelog', 'Nouveautés')}</a>
    <a href="${REPOSITORY}/blob/main/SECURITY.md">${t('Security', 'Sécurité')}</a>
    <a href="${REPOSITORY}/blob/main/LICENSE">${t('MIT license', 'Licence MIT')}</a>
  </nav>
  <p>${t('The screens show made-up data.', 'Les écrans, en anglais, montrent des données inventées.')}</p>
</footer>
</div>
</body>
</html>
`;
}
