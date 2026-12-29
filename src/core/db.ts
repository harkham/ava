// SQLite database (node:sqlite module built into Node, no native dependency). A single file: data/hive.db locally,
// /data/hive.db on the server (persistent volume).
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config } from '../config.ts';

// Each entry moves the database to the next version. Never change a migration that has already been applied: add a new
// one at the end.
const migrations: string[] = [
  `
  CREATE TABLE agent_settings (
    agent_id   TEXT PRIMARY KEY,
    enabled    INTEGER NOT NULL DEFAULT 0,   -- planification active
    schedule   TEXT,                         -- expression cron, ou NULL
    model      TEXT,
    effort     TEXT,
    task       TEXT,                         -- tâche donnée quand l'agent est lancé par la planification
    updated_at TEXT NOT NULL
  );

  CREATE TABLE runs (
    id                 INTEGER PRIMARY KEY AUTOINCREMENT,
    agent_id           TEXT NOT NULL,
    trigger            TEXT NOT NULL,        -- manuel | planifie | cli | test
    task               TEXT NOT NULL,
    dry_run            INTEGER NOT NULL DEFAULT 0,
    status             TEXT NOT NULL,        -- en_cours | termine | erreur | annule | interrompu
    result             TEXT,
    error              TEXT,
    input_tokens       INTEGER NOT NULL DEFAULT 0,
    output_tokens      INTEGER NOT NULL DEFAULT 0,
    cache_read_tokens  INTEGER NOT NULL DEFAULT 0,
    cache_write_tokens INTEGER NOT NULL DEFAULT 0,
    cost_usd           REAL NOT NULL DEFAULT 0,
    started_at         TEXT NOT NULL,
    ended_at           TEXT
  );
  CREATE INDEX runs_agent ON runs(agent_id, id DESC);

  -- Journal détaillé d'une exécution : requêtes envoyées à Claude, réponses, appels d'outils, logs.
  CREATE TABLE run_events (
    id     INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    at     TEXT NOT NULL,
    type   TEXT NOT NULL,
    title  TEXT NOT NULL,
    data   TEXT                              -- JSON
  );
  CREATE INDEX run_events_run ON run_events(run_id, id);

  -- Le carnet : mémoire libre, écrite par toi ou par les agents.
  CREATE TABLE notes (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    scope      TEXT NOT NULL DEFAULT 'global', -- 'global' (tous les agents) ou l'id d'un agent
    title      TEXT NOT NULL,
    content    TEXT NOT NULL DEFAULT '',
    author     TEXT NOT NULL DEFAULT 'moi',    -- 'moi' ou l'id de l'agent qui l'a écrite
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  -- État technique propre à chaque agent (dernier mail traité, date de la dernière synchro…).
  CREATE TABLE agent_state (
    agent_id   TEXT NOT NULL,
    key        TEXT NOT NULL,
    value      TEXT NOT NULL,                  -- JSON
    updated_at TEXT NOT NULL,
    PRIMARY KEY (agent_id, key)
  );

  -- Actions qu'un agent a demandées mais qui attendent ta décision.
  CREATE TABLE approvals (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id     INTEGER REFERENCES runs(id) ON DELETE SET NULL,
    agent_id   TEXT NOT NULL,
    tool       TEXT NOT NULL,
    input      TEXT NOT NULL,                  -- JSON
    summary    TEXT,                           -- phrase lisible fournie par l'outil (preview)
    status     TEXT NOT NULL DEFAULT 'en_attente', -- en_attente | acceptee | refusee | echec
    result     TEXT,
    created_at TEXT NOT NULL,
    decided_at TEXT
  );
  `,
  `
  -- Le coffre : secrets chiffrés (AES-256-GCM). Les valeurs ne sortent jamais vers l'interface ni vers Claude.
  CREATE TABLE secrets (
    name       TEXT PRIMARY KEY,
    iv         TEXT NOT NULL,
    tag        TEXT NOT NULL,
    data       TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  -- Serveurs MCP installés : chacun apporte des outils.
  CREATE TABLE mcp_servers (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    source     TEXT NOT NULL DEFAULT 'manuel',  -- id du catalogue, nom dans le registre MCP, ou « manuel »
    transport  TEXT NOT NULL,                   -- http | stdio
    url        TEXT,
    command    TEXT,
    args       TEXT NOT NULL DEFAULT '[]',      -- JSON
    headers    TEXT NOT NULL DEFAULT '{}',      -- JSON nom → modèle ({{secret:…}}, {{data}})
    env        TEXT NOT NULL DEFAULT '{}',      -- JSON nom → modèle
    tools      TEXT NOT NULL DEFAULT '[]',      -- JSON : outils annoncés par le serveur à la dernière connexion
    tools_at   TEXT,
    last_error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  -- Outils ajoutés à un agent depuis l'interface (en plus de ceux déclarés dans son agent.ts).
  CREATE TABLE agent_tools (
    agent_id TEXT NOT NULL,
    tool_key TEXT NOT NULL,                     -- pack:<pack>:<outil> ou mcp:<serveur>:<outil>
    access   TEXT NOT NULL,
    PRIMARY KEY (agent_id, tool_key)
  );
  `,
  `
  -- Notes épinglées : lues en entier par les agents à chaque exécution ; des autres, ils ne voient que le titre.
  -- Les notes déjà écrites par l'utilisateur restent lues en entier, comme avant.
  ALTER TABLE notes ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
  UPDATE notes SET pinned = 1 WHERE author = 'moi';
  `,
  `
  -- Une note peut être lue par plusieurs agents choisis. notes.scope vaut désormais 'global' (tous les agents)
  -- ou 'agents' (seulement ceux listés ici). Les notes réservées à un agent gardent cet agent.
  CREATE TABLE note_agents (
    note_id  INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    agent_id TEXT NOT NULL,
    PRIMARY KEY (note_id, agent_id)
  );
  INSERT INTO note_agents (note_id, agent_id) SELECT id, scope FROM notes WHERE scope <> 'global';
  UPDATE notes SET scope = 'agents' WHERE scope <> 'global';
  `,
  `
  -- Le chat : une conversation avec un agent (le chat principal, « hive »). history garde les messages au format de
  -- l'API (réflexions et résultats d'outils compris) : l'agent les reçoit tels quels au message suivant.
  CREATE TABLE conversations (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    agent_id   TEXT NOT NULL,
    title      TEXT NOT NULL,
    history    TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  -- Chaque message du chat est une exécution de l'agent. Une tâche confiée à un autre agent aussi : elle est
  -- rattachée à l'exécution qui l'a demandée.
  ALTER TABLE runs ADD COLUMN conversation_id INTEGER REFERENCES conversations(id) ON DELETE SET NULL;
  ALTER TABLE runs ADD COLUMN parent_run_id INTEGER REFERENCES runs(id) ON DELETE SET NULL;
  CREATE INDEX runs_conversation ON runs(conversation_id, id);
  CREATE INDEX runs_parent ON runs(parent_run_id);
  `,
  `
  -- Les appareils qui reçoivent les notifications (Web Push) : l'abonnement donné par le navigateur, et les sujets
  -- choisis sur cet appareil (validation, chat, erreur, agent).
  CREATE TABLE push_devices (
    id              TEXT PRIMARY KEY,           -- empreinte de l'endpoint
    endpoint        TEXT NOT NULL UNIQUE,
    p256dh          TEXT NOT NULL,
    auth            TEXT NOT NULL,
    label           TEXT NOT NULL,
    topics          TEXT NOT NULL,              -- JSON
    created_at      TEXT NOT NULL,
    last_success_at TEXT,
    last_error      TEXT
  );
  `,
  `
  -- Les fichiers joints à un message du chat. Le fichier est chez Anthropic (API Files) : Hive garde sa référence
  -- (file_id), de quoi l'afficher sous ton message, et le supprime avec la conversation.
  CREATE TABLE attachments (
    id         INTEGER PRIMARY KEY,
    run_id     INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    file_id    TEXT NOT NULL,
    name       TEXT NOT NULL,
    media_type TEXT NOT NULL,                  -- tel qu'envoyé à l'API (text/plain pour un .csv, un .md…)
    kind       TEXT NOT NULL,                  -- image ou document
    size       INTEGER NOT NULL,               -- octets
    created_at TEXT NOT NULL
  );
  CREATE INDEX attachments_run ON attachments(run_id);
  `,
  `
  -- Une conversation ouverte depuis un rapport (« Discuter ») : l'exécution dont elle parle. Son résultat est joint au
  -- message tant que la conversation n'a pas d'historique.
  ALTER TABLE conversations ADD COLUMN about_run_id INTEGER REFERENCES runs(id) ON DELETE SET NULL;
  `,
  `
  -- Lancer seulement s'il y a du nouveau : l'outil en lecture que Hive appelle lui-même à chaque échéance de la
  -- planification ({ tool, input }), et la dernière vérification (empreinte du résultat vu, ce qu'elle a fait).
  ALTER TABLE agent_settings ADD COLUMN watch TEXT;
  ALTER TABLE agent_settings ADD COLUMN watch_state TEXT;
  `,
  `
  -- Plafond de dépenses d'un agent, en dollars par mois (NULL : sans plafond). Au-delà, il ne travaille plus jusqu'au
  -- 1er du mois suivant.
  ALTER TABLE agent_settings ADD COLUMN monthly_budget REAL;
  `,
  `
  -- Lancé aussi après d'autres agents : [{ agent, when: termine | erreur | toujours }] (JSON).
  ALTER TABLE agent_settings ADD COLUMN after_runs TEXT;
  `,
  `
  -- Les questions qu'un agent te pose en cours d'exécution (outil demander) : il attend ta réponse.
  CREATE TABLE questions (
    id          INTEGER PRIMARY KEY,
    run_id      INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    agent_id    TEXT NOT NULL,
    question    TEXT NOT NULL,
    choices     TEXT,                          -- JSON : les réponses proposées, ou NULL
    answer      TEXT,
    status      TEXT NOT NULL,                 -- en_attente | repondue | expiree | annulee
    created_at  TEXT NOT NULL,
    answered_at TEXT
  );
  CREATE INDEX questions_status ON questions(status);
  `,
  `
  -- L'adresse secrète d'un agent (webhook) : l'empreinte de son jeton, jamais le jeton lui-même.
  CREATE TABLE agent_hooks (
    agent_id     TEXT PRIMARY KEY,
    token_hash   TEXT NOT NULL,
    created_at   TEXT NOT NULL,
    last_used_at TEXT
  );
  `,
  `
  -- La connexion à Hive : l'empreinte du mot de passe (scrypt) et les sessions ouvertes (l'empreinte de leur cookie).
  CREATE TABLE auth_password (
    id         INTEGER PRIMARY KEY CHECK (id = 1),
    hash       TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    user_agent TEXT
  );
  `,
  `
  -- Les scénarios : un but (la consigne principale) et des étapes, chacune un agent et sa consigne, lancées d'une traite.
  -- definition est du JSON : { steps: [{ id, agent, task }] }, l'ordre du tableau étant celui de l'exécution. Les liens
  -- entre étapes (branches, parallèle, boucles) s'y ajouteront, en désignant les étapes par leur id.
  -- Remplace « lancé aussi après un autre agent » : agent_settings.after_runs n'est plus lue.
  CREATE TABLE scenarios (
    id         INTEGER PRIMARY KEY,
    name       TEXT NOT NULL,
    goal       TEXT NOT NULL,
    definition TEXT NOT NULL,
    enabled    INTEGER NOT NULL DEFAULT 0,
    schedule   TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  -- Une exécution de scénario, avec le scénario tel qu'il était au lancement (le modifier ensuite ne la change pas).
  CREATE TABLE scenario_runs (
    id          INTEGER PRIMARY KEY,
    scenario_id INTEGER REFERENCES scenarios(id) ON DELETE SET NULL,
    name        TEXT NOT NULL,
    goal        TEXT NOT NULL,
    definition  TEXT NOT NULL,
    trigger     TEXT NOT NULL,                 -- manuel | planifie
    dry_run     INTEGER NOT NULL DEFAULT 0,
    status      TEXT NOT NULL,                 -- en_cours | termine | erreur | annule | interrompu
    error       TEXT,
    started_at  TEXT NOT NULL,
    ended_at    TEXT
  );
  CREATE INDEX scenario_runs_scenario ON scenario_runs(scenario_id);
  -- Chaque étape est une exécution normale de son agent : celle du scénario, et l'id de l'étape (une étape pourra en
  -- avoir plusieurs, dans une boucle).
  ALTER TABLE runs ADD COLUMN scenario_run_id INTEGER REFERENCES scenario_runs(id) ON DELETE SET NULL;
  ALTER TABLE runs ADD COLUMN scenario_step TEXT;
  CREATE INDEX runs_scenario ON runs(scenario_run_id);
  `,
  `
  -- Scénarios en graphe (definition.links : branches, parallèle, retours ; étapes « Demander » et « pour chaque »).
  -- Le plafond en dollars d'une exécution de scénario (NULL : sans plafond), copié dans chaque exécution.
  ALTER TABLE scenarios ADD COLUMN max_cost REAL;
  ALTER TABLE scenario_runs ADD COLUMN max_cost REAL;
  -- Où en est chaque étape (ignorée, choix, tours, éléments) et ce qui s'est passé : { steps, trace } (JSON).
  ALTER TABLE scenario_runs ADD COLUMN state TEXT;
  -- Pour chaque : l'élément de la liste traité par cette exécution (0, 1, 2…).
  ALTER TABLE runs ADD COLUMN scenario_item INTEGER;
  -- Une question d'une étape « Demander » : l'exécution de scénario qui attend ta réponse (run_id et agent_id sont
  -- ceux de l'étape d'avant, dont tu juges le résultat).
  ALTER TABLE questions ADD COLUMN scenario_run_id INTEGER REFERENCES scenario_runs(id) ON DELETE CASCADE;
  `,
  `
  -- L'envoi de mails (outil mail_envoyer) : tes comptes SMTP. Le mot de passe est dans le coffre
  -- (secret « mail.<id>.password »), jamais ici.
  CREATE TABLE mail_accounts (
    id           INTEGER PRIMARY KEY,
    label        TEXT NOT NULL,                 -- son nom, celui que l'agent donne pour choisir le compte
    from_address TEXT NOT NULL,
    from_name    TEXT,
    host         TEXT NOT NULL,
    port         INTEGER NOT NULL,
    security     TEXT NOT NULL,                 -- ssl (465) | starttls (587)
    username     TEXT NOT NULL,
    daily_limit  INTEGER NOT NULL DEFAULT 20,   -- mails par 24 heures, au plus
    created_at   TEXT NOT NULL
  );
  -- Chaque mail parti : la limite par jour, et ce qui a été envoyé (sans le texte).
  CREATE TABLE mail_sent (
    id          INTEGER PRIMARY KEY,
    account_id  INTEGER NOT NULL,
    run_id      INTEGER REFERENCES runs(id) ON DELETE SET NULL,
    recipients  TEXT NOT NULL,                  -- JSON : à, cc, cci
    subject     TEXT NOT NULL,
    attachments TEXT,                           -- JSON : les noms
    message_id  TEXT,
    sent_at     TEXT NOT NULL
  );
  CREATE INDEX mail_sent_account ON mail_sent(account_id, sent_at);
  -- Les documents que tu déposes pour qu'un agent puisse les joindre à un mail (désignés par leur nom).
  CREATE TABLE documents (
    id         INTEGER PRIMARY KEY,
    name       TEXT NOT NULL UNIQUE,
    media_type TEXT NOT NULL,
    size       INTEGER NOT NULL,
    data       BLOB NOT NULL,
    created_at TEXT NOT NULL
  );
  `,
  `
  -- Les fichiers d'une exécution : produits par l'agent (fichier_ecrire, pdf_creer) ou déposés au lancement. Éphémères :
  -- leur contenu est effacé à la fin (data NULL, purged_at), sauf tant qu'une demande d'accord en attente en a besoin.
  -- Dans un scénario, leur nom est unique pour toute l'exécution du scénario (« lettre (2).pdf »).
  CREATE TABLE run_files (
    id         INTEGER PRIMARY KEY,
    run_id     INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    name       TEXT NOT NULL,
    media_type TEXT NOT NULL,
    size       INTEGER NOT NULL,
    origin     TEXT NOT NULL,                 -- produit | depose
    data       BLOB,
    created_at TEXT NOT NULL,
    purged_at  TEXT
  );
  CREATE INDEX run_files_run ON run_files(run_id);
  -- Ce qu'une exécution peut voir, fixé à son lancement : ses fichiers, et ceux des étapes en amont dans un scénario.
  -- Gardé en base pour qu'une demande d'accord décidée plus tard (scénario fini, serveur redémarré) retrouve ses fichiers.
  CREATE TABLE run_file_access (
    run_id  INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    file_id INTEGER NOT NULL REFERENCES run_files(id) ON DELETE CASCADE,
    PRIMARY KEY (run_id, file_id)
  );
  `,
  // 19: a Google mail account (connected with OAuth, sending through the Gmail API) next to the SMTP accounts. It has
  // no server and no password: its SMTP columns keep fixed values, and its token is in the vault.
  `
  ALTER TABLE mail_accounts ADD COLUMN provider TEXT NOT NULL DEFAULT 'smtp'; -- smtp | google (ne change jamais)
  `,
  // 20: the Development section. Its settings (threshold of the Claude Code subscription, last known level), and the
  // servers reachable over SSH: the private key is in the vault (secret “serveur.<id>.cle”), never here.
  `
  CREATE TABLE dev_settings (
    key        TEXT PRIMARY KEY,
    value      TEXT NOT NULL,                  -- JSON
    updated_at TEXT NOT NULL
  );
  CREATE TABLE dev_servers (
    id         INTEGER PRIMARY KEY,
    name       TEXT NOT NULL UNIQUE,           -- le nom que l'agent donne pour choisir le serveur
    host       TEXT NOT NULL,
    port       INTEGER NOT NULL DEFAULT 22,
    username   TEXT NOT NULL,
    mode       TEXT NOT NULL DEFAULT 'accord', -- accord (chaque commande attend ta réponse) | auto
    public_key TEXT NOT NULL,                  -- à ajouter dans ~/.ssh/authorized_keys du serveur
    host_key   TEXT,                           -- empreinte SHA256 de la clé du serveur, retenue à la première connexion
    created_at TEXT NOT NULL
  );
  `,
  // 21: the project tickets (Development section): what Claude Code has to do, on a board.
  `
  CREATE TABLE dev_tickets (
    id          INTEGER PRIMARY KEY,
    agent_id    TEXT NOT NULL,                   -- le projet (agent au harnais Claude Code)
    titre       TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    statut      TEXT NOT NULL DEFAULT 'a_faire', -- a_faire | en_cours | bloque | a_valider | fini
    position    REAL NOT NULL,                   -- l'ordre dans sa colonne
    question    TEXT,                            -- bloqué : la question de Claude Code (ou ce qui a échoué)
    bilan       TEXT,                            -- ce que Claude Code a fait, au dernier passage
    branche     TEXT,                            -- la branche du dernier passage
    pr_url      TEXT,
    pr_numero   INTEGER,
    run_id      INTEGER REFERENCES runs(id) ON DELETE SET NULL, -- la dernière exécution qui l'a traité
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
  );
  CREATE INDEX dev_tickets_projet ON dev_tickets(agent_id, statut, position);
  `,
  // 22: the result of the project check (run by Hive after the work), on the ticket.
  `
  ALTER TABLE dev_tickets ADD COLUMN verification TEXT; -- JSON : commande, réussie ou non, code, durée, fin de la sortie
  `,
  // 23: the access of an SSH server: limited (a user without privileges) or full (passwordless sudo).
  `
  ALTER TABLE dev_servers ADD COLUMN acces TEXT NOT NULL DEFAULT 'limite'; -- limite | complet
  `,
  // 24: the notifications Hive has sent, to find them in Hive even if the phone did not show them.
  `
  CREATE TABLE notifications (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    topic      TEXT NOT NULL,              -- validation | chat | erreur | agent
    title      TEXT NOT NULL,
    body       TEXT NOT NULL,
    url        TEXT NOT NULL,
    sent       INTEGER NOT NULL DEFAULT 0, -- appareils dont le service de push a accepté l'envoi
    failed     INTEGER NOT NULL DEFAULT 0, -- appareils où l'envoi a échoué
    created_at TEXT NOT NULL,
    read_at    TEXT                        -- vue dans la page Notifications
  );
  `,
  // 25: the Development section removed (Claude Code, projects, tickets): its tickets and settings go. The SSH servers
  // stay (dev_servers), for the Servers package.
  `
  DROP TABLE dev_tickets;
  DROP TABLE dev_settings;
  `,
  // 26: each new upload authorization gets a distinct id, even for the same folder.
  `
  CREATE TABLE report_exports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    agent_id TEXT UNIQUE NOT NULL,
    account TEXT NOT NULL,
    folder_id TEXT NOT NULL,
    folder_name TEXT NOT NULL,
    last_run INTEGER REFERENCES runs(id) ON DELETE SET NULL,
    last_document TEXT,
    last_error TEXT
  );
  `,
  // 27: local search in the reports. FTS5 reads the text in runs, without a second copy of the reports.
  `
  CREATE VIEW reports AS
    SELECT id, agent_id, task, result FROM runs
    WHERE status = 'termine' AND trigger != 'chat' AND dry_run = 0 AND result IS NOT NULL AND result != '';
  CREATE VIRTUAL TABLE report_search USING fts5(
    agent_id, task, result, content='reports', content_rowid='id', tokenize='unicode61 remove_diacritics 2'
  );
  INSERT INTO report_search(report_search) VALUES ('rebuild');
  CREATE TRIGGER report_insert AFTER INSERT ON runs WHEN new.result IS NOT NULL BEGIN
    INSERT INTO report_search(rowid, agent_id, task, result) SELECT * FROM reports WHERE id = new.id;
  END;
  CREATE TRIGGER report_delete BEFORE DELETE ON runs WHEN old.result IS NOT NULL BEGIN
    INSERT INTO report_search(report_search, rowid, agent_id, task, result) SELECT 'delete', * FROM reports WHERE id = old.id;
  END;
  CREATE TRIGGER report_before BEFORE UPDATE OF status, trigger, dry_run, agent_id, task, result ON runs WHEN old.result IS NOT NULL BEGIN
    INSERT INTO report_search(report_search, rowid, agent_id, task, result) SELECT 'delete', * FROM reports WHERE id = old.id;
  END;
  CREATE TRIGGER report_after AFTER UPDATE OF status, trigger, dry_run, agent_id, task, result ON runs WHEN new.result IS NOT NULL BEGIN
    INSERT INTO report_search(rowid, agent_id, task, result) SELECT * FROM reports WHERE id = new.id;
  END;
  `,
  // 28: the scenario triggers (watching a tool, API key) and what started each run.
  `
  ALTER TABLE scenarios ADD COLUMN watch TEXT;           -- JSON : agent, outil, paramètres
  ALTER TABLE scenarios ADD COLUMN watch_state TEXT;     -- JSON : dernière vérification
  ALTER TABLE scenario_runs ADD COLUMN extra TEXT;       -- ce qui l'a déclenchée, donné aux premières étapes
  CREATE TABLE scenario_hooks (
    scenario_id  INTEGER PRIMARY KEY REFERENCES scenarios(id) ON DELETE CASCADE,
    token_hash   TEXT NOT NULL,
    created_at   TEXT NOT NULL,
    last_used_at TEXT
  );
  `,
  // 29: favorites, Hive settings (quiet hours for notifications, how long logs are kept), notifications held or
  // repeated, and the protection of an agent against instructions coming from outside.
  `
  CREATE TABLE favorites (
    kind TEXT NOT NULL,                                  -- agent | scenario
    id   TEXT NOT NULL,
    PRIMARY KEY (kind, id)
  );
  CREATE TABLE hive_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  ALTER TABLE notifications ADD COLUMN held INTEGER NOT NULL DEFAULT 0;    -- retenue pendant le silence, à résumer
  ALTER TABLE notifications ADD COLUMN repeats INTEGER NOT NULL DEFAULT 0; -- la même est revenue, sans nouvel envoi
  ALTER TABLE agent_settings ADD COLUMN guarded INTEGER NOT NULL DEFAULT 0;
  CREATE INDEX runs_started ON runs(started_at);
  `,
  // 30: several model providers. All the agents follow the general model, including those set by hand (an exception can
  // be set again on the agent's page). Attached files have a copy here, to follow a conversation that changes provider:
  // they cannot be downloaded again. Older ones have none (they are at Anthropic).
  `
  UPDATE agent_settings SET model = NULL;
  CREATE TABLE file_copies (
    file_id    TEXT PRIMARY KEY,               -- celui des messages et de attachments
    provider   TEXT NOT NULL,                  -- où file_id existe : anthropic, openai, ou hive (nulle part ailleurs qu'ici)
    name       TEXT NOT NULL,
    media_type TEXT NOT NULL,
    data       BLOB NOT NULL
  );
  CREATE TABLE file_twins (                    -- le même fichier, envoyé ensuite à un autre fournisseur
    file_id   TEXT NOT NULL REFERENCES file_copies(file_id) ON DELETE CASCADE,
    provider  TEXT NOT NULL,
    remote_id TEXT NOT NULL,
    PRIMARY KEY (file_id, provider)
  );
  `,
  // 31: organizing conversations, versions of the role and simulated tests.
  `
  ALTER TABLE conversations ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE conversations ADD COLUMN archived INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE role_versions (
    id INTEGER PRIMARY KEY, agent_id TEXT NOT NULL, content TEXT NOT NULL, replaced_at TEXT NOT NULL
  );
  CREATE INDEX versions_agent ON role_versions(agent_id, id);
  CREATE TABLE trials (
    run_id INTEGER PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
    source_id INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    batch INTEGER NOT NULL, variant INTEGER NOT NULL, role TEXT NOT NULL,
    model TEXT NOT NULL, rating INTEGER CHECK (rating BETWEEN 1 AND 5)
  );
  CREATE INDEX trials_source ON trials(source_id);
  CREATE INDEX runs_ended ON runs(ended_at);
  CREATE INDEX approvals_agent_decided ON approvals(agent_id, decided_at);
  `,
  `
  -- Until this version, an Ava whose language was never chosen spoke French. The default is now English: an installation
  -- already in use keeps French (knownLanguage, hive-settings.ts). A new database also goes through here, still empty.
  INSERT OR IGNORE INTO hive_settings (key, value)
  SELECT 'langue_d_origine', '"fr"'
  WHERE EXISTS (SELECT 1 FROM auth_password) OR EXISTS (SELECT 1 FROM runs) OR EXISTS (SELECT 1 FROM notes);
  `,
  `
  -- Whether outside content has entered a conversation (the protection of a guarded agent). Unknown for those that
  -- already exist: they count as exposed.
  ALTER TABLE conversations ADD COLUMN exposed INTEGER NOT NULL DEFAULT 1;
  `,
  `
  -- What each mail account may do: send (as before), read its emails (with its IMAP server for an SMTP account), and
  -- read the calendar (Google).
  ALTER TABLE mail_accounts ADD COLUMN can_send INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE mail_accounts ADD COLUMN can_read INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE mail_accounts ADD COLUMN can_calendar INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE mail_accounts ADD COLUMN imap_host TEXT;
  ALTER TABLE mail_accounts ADD COLUMN imap_port INTEGER;
  `,
  `
  -- The connections that are cut, and the scheduled agents paused because of them, or after several failures in a row
  -- (pauses.ts).
  CREATE TABLE outages (
    connection TEXT PRIMARY KEY,                -- model:anthropic, google-drive, mail:3, mcp:calendar
    message    TEXT NOT NULL,
    lost       INTEGER NOT NULL,                -- 1: access refused, only you can restore it; 0: no answer for now
    since      TEXT NOT NULL,
    notified   INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE agent_pauses (
    agent_id   TEXT PRIMARY KEY,
    connection TEXT,                            -- null: several failures in a row
    run_id     INTEGER,                         -- the run that failed, if there is one
    since      TEXT NOT NULL,
    missed     INTEGER NOT NULL DEFAULT 0,      -- the due times that went by
    ignored    INTEGER NOT NULL DEFAULT 0,      -- you asked the agent to work without this connection
    not_before TEXT                             -- a new try, but not before this time
  );
  `,
  `
  -- Agents that improve with your agreement (improvements.ts): what you thought of a run (bien, a_corriger), and the
  -- changes to its instructions an agent proposes, tried on past runs before you decide.
  ALTER TABLE runs ADD COLUMN opinion TEXT;
  CREATE TABLE improvements (
    id          INTEGER PRIMARY KEY,
    agent_id    TEXT NOT NULL,
    run_id      INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    previous_id INTEGER REFERENCES improvements(id) ON DELETE SET NULL, -- you asked for another version of this one
    comment     TEXT,                           -- your remark; null: after a failure, without a remark
    status      TEXT NOT NULL,                  -- running | proposed | none | failed | applied | dismissed | replaced
    explanation TEXT,
    role_before TEXT,
    role_after  TEXT,
    trials      TEXT NOT NULL DEFAULT '[]',     -- the runs that tried it (JSON: numbers)
    cost_usd    REAL NOT NULL DEFAULT 0,
    error       TEXT,
    created_at  TEXT NOT NULL,
    decided_at  TEXT
  );
  CREATE INDEX improvements_agent ON improvements(agent_id, status);
  `,
  `
  -- The message of the day (daily.ts). A conversation opened by answering it keeps the text you were reading. The
  -- devices already subscribed receive it: each one can turn it off in Settings.
  ALTER TABLE conversations ADD COLUMN about_day TEXT;
  UPDATE push_devices SET topics = json_insert(topics, '$[#]', 'daily') WHERE json_valid(topics) AND json_array_length(topics) > 0;
  `,
  `
  -- The calls Ava made and the SMS she sent (phone.ts). agent_id is null for a test started from Tools → Phone.
  CREATE TABLE phone_calls (
    id              INTEGER PRIMARY KEY,
    agent_id        TEXT,
    run_id          INTEGER REFERENCES runs(id) ON DELETE SET NULL,
    approval_id     INTEGER,
    number          TEXT NOT NULL,              -- +33612345678
    callee          TEXT NOT NULL,              -- who is called, in the words of the agent
    goal            TEXT NOT NULL,
    opening         TEXT NOT NULL,
    conversation_id TEXT,                       -- at ElevenLabs
    call_sid        TEXT,                       -- at Twilio
    status          TEXT NOT NULL,              -- starting | running | done | failed | unknown
    answer          TEXT,                       -- answered | voicemail | busy | no_answer | failed
    summary         TEXT,
    transcript      TEXT,                       -- JSON: who, text, at (seconds)
    seconds         INTEGER,
    voice_cost      REAL,                       -- ElevenLabs, in dollars
    line_cost       REAL,                       -- the phone network, known a little later
    error           TEXT,
    started_at      TEXT NOT NULL,
    ended_at        TEXT
  );
  CREATE TABLE sms_sent (
    id       INTEGER PRIMARY KEY,
    agent_id TEXT,
    run_id   INTEGER REFERENCES runs(id) ON DELETE SET NULL,
    number   TEXT NOT NULL,
    sender   TEXT NOT NULL,
    text     TEXT NOT NULL,
    parts    INTEGER NOT NULL,                  -- a long text is billed as several SMS
    sid      TEXT,                              -- at Twilio
    status   TEXT NOT NULL,                     -- sent | delivered | failed | unknown
    cost     REAL,                              -- in dollars, known a little later
    error    TEXT,
    sent_at  TEXT NOT NULL
  );
  `,
  `
  -- What Ava must remind you of (reminders.ts). The notification always goes out; channel is what is added to it.
  -- agent_id is null for a reminder written on its page. The devices already subscribed receive them: each one can turn
  -- them off in Settings.
  CREATE TABLE reminders (
    id          INTEGER PRIMARY KEY,
    agent_id    TEXT,
    text        TEXT NOT NULL,
    due_at      TEXT NOT NULL,
    channel     TEXT NOT NULL,                  -- notification | sms | call
    created_at  TEXT NOT NULL,
    notified_at TEXT,
    done_at     TEXT,                           -- the SMS or the call too, or nothing more to do
    problem     TEXT                            -- why the SMS or the call did not go out
  );
  UPDATE push_devices SET topics = json_insert(topics, '$[#]', 'reminder') WHERE json_valid(topics) AND json_array_length(topics) > 0;
  -- The call of a reminder: its report does not come back as a notification.
  ALTER TABLE phone_calls ADD COLUMN reminder_id INTEGER;
  -- A Google account whose events Ava may add and change (calendar.ts).
  ALTER TABLE mail_accounts ADD COLUMN can_events INTEGER NOT NULL DEFAULT 0;
  `,
  `
  -- The corrections you accepted, kept to be checked again (corrections.ts). Each one has its own copy of what the run
  -- had read: the detail of the logs is erased after a while (retention.ts).
  CREATE TABLE corrections (
    id             INTEGER PRIMARY KEY,
    agent_id       TEXT NOT NULL,
    run_id         INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    improvement_id INTEGER REFERENCES improvements(id) ON DELETE SET NULL,
    remark         TEXT NOT NULL,
    rule           TEXT,                        -- one sentence that can be checked by reading an answer
    recorded       TEXT NOT NULL,               -- JSON: the request of the run, with what its tools had returned
    wrong_answer   TEXT NOT NULL,
    right_answer   TEXT NOT NULL,
    status         TEXT NOT NULL,               -- checking | active | manual (nothing checks it: problem says why)
    problem        TEXT,
    told           INTEGER NOT NULL DEFAULT 0,  -- 1: you know that this mistake is back
    created_at     TEXT NOT NULL
  );
  CREATE INDEX corrections_agent ON corrections(agent_id, status);
  -- What the corrections give with certain instructions and a certain model: coming back to them finds the results again.
  CREATE TABLE correction_reviews (
    id             INTEGER PRIMARY KEY,
    agent_id       TEXT NOT NULL,
    improvement_id INTEGER REFERENCES improvements(id) ON DELETE SET NULL, -- the proposal that tried them
    role           TEXT NOT NULL,
    model          TEXT NOT NULL,
    status         TEXT NOT NULL,               -- running | done | stopped
    problem        TEXT,
    updated_at     TEXT NOT NULL
  );
  CREATE INDEX correction_reviews_agent ON correction_reviews(agent_id, model);
  CREATE TABLE correction_checks (
    review_id     INTEGER NOT NULL REFERENCES correction_reviews(id) ON DELETE CASCADE,
    correction_id INTEGER NOT NULL REFERENCES corrections(id) ON DELETE CASCADE,
    verdict       TEXT NOT NULL,                -- holds | broken | unstable | unsure | failed
    evidence      TEXT,                         -- the passage that breaks the rule; for failed, the error
    answer        TEXT,
    PRIMARY KEY (review_id, correction_id)
  );
  ALTER TABLE agent_settings ADD COLUMN check_corrections INTEGER NOT NULL DEFAULT 1;
  `,
  // 41: the model servers you connect (Ollama, OpenRouter…) and the models you chose there (model-servers.ts). Their key is
  // in the vault (secret “model.<id>.key”). Prices in dollars per million tokens; without one, a model is not offered.
  `
  CREATE TABLE model_servers (
    id         TEXT PRIMARY KEY,                 -- what comes before the colon in the name of its models
    name       TEXT NOT NULL,
    url        TEXT NOT NULL,                    -- without /v1
    ollama     INTEGER NOT NULL DEFAULT 0,       -- 1: it says what its models can do, and how much they can read
    prices_at  TEXT,                             -- when the prices of its list were last read
    created_at TEXT NOT NULL
  );
  CREATE TABLE server_models (
    server_id  TEXT NOT NULL REFERENCES model_servers(id) ON DELETE CASCADE,
    name       TEXT NOT NULL,
    input      REAL NOT NULL,
    output     REAL NOT NULL,
    cache_read REAL NOT NULL,
    listed     INTEGER NOT NULL DEFAULT 0,       -- 1: the price comes from the list of the server, and follows it
    context    INTEGER,                          -- tokens it can read at once; null: unknown
    max_output INTEGER,
    images     INTEGER,                          -- 1 | 0; null: unknown
    tools      INTEGER,                          -- the last try: 1 it used the tool, 0 it did not; null: never tried
    judge      TEXT,                             -- JSON: how well it checks corrections (judge-score.ts)
    created_at TEXT NOT NULL,
    PRIMARY KEY (server_id, name)
  );
  `,
];

let database: DatabaseSync | undefined;

export function db(): DatabaseSync {
  if (database) return database;
  fs.mkdirSync(config.dataDir, { recursive: true });
  database = openDatabase(path.join(config.dataDir, 'hive.db'));
  return database;
}

/** Opens a database and updates it, as at startup. Also used to test a backup restored elsewhere. */
export function openDatabase(file: string): DatabaseSync {
  const d = new DatabaseSync(file);
  d.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  migrate(d);
  return d;
}

function migrate(d: DatabaseSync): void {
  const row = d.prepare('PRAGMA user_version').get() as { user_version: number };
  for (let v = row.user_version; v < migrations.length; v++) {
    d.exec('BEGIN');
    try {
      d.exec(migrations[v]!);
      d.exec(`PRAGMA user_version = ${v + 1}`);
      d.exec('COMMIT');
    } catch (error) {
      d.exec('ROLLBACK');
      throw error;
    }
  }
}

export const now = (): string => new Date().toISOString();

export function parseJson<T = unknown>(text: unknown): T | undefined {
  if (typeof text !== 'string') return undefined;
  try {
    return JSON.parse(text) as T;
  } catch {
    return undefined;
  }
}
