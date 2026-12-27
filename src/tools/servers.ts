// The Servers pack: an agent runs commands over SSH on the servers declared in Tools → Servers. Each server has its
// mode. “With your approval”: each command is put to you as a question (notification and “Approvals”), the agent waits
// for your answer, then receives the output. Impossible where nobody can wait (the chat, a task handed over): the
// command is then refused. “Automatic”: it runs directly. In a simulation, nothing runs (“Write” level). The access of
// each server (limited, or full with sudo without a password) is told to the agent in serveurs_liste.
import { execute, listServers, serverNamed } from '../core/servers.ts';
import { defineTool, z } from '../sdk.ts';
import { t } from '../core/language.ts';

export const serversList = defineTool({
  name: 'serveurs_liste',
  description:
    'Lists the servers reachable over SSH (name, address, user, whether each command asks for the user’s approval, and the access: limited, or full with sudo without a password).',
  input: z.object({}),
  access: 'lecture',
  run: () => {
    const servers = listServers();
    if (servers.length === 0) return t('No servers: the user can add some in Tools → Servers.');
    return servers
      .map(
        (s) =>
          t('- {name}: {address} ({mode}; {access})', {
            name: s.name,
            address: `${s.username}@${s.host}${s.port === 22 ? '' : `:${s.port}`}`,
            mode: s.mode === 'accord' ? t('every command asks for their approval') : t('commands run directly'),
            access: s.acces === 'complet' ? t('full access: sudo -n, without a password') : t('limited access: no sudo'),
          }),
      )
      .join('\n');
  },
});

export const serverCommand = defineTool({
  name: 'serveur_commande',
  description:
    'Runs a shell command on a server over SSH and returns its output (exit code, stdout, stderr). One command at a time, non-interactive (no editor, nothing that waits for input). On a server with full access (see serveurs_liste), prefix what needs root with sudo -n; with limited access, no sudo. On a server “with approval”, the user receives the command and your reason, and decides: be precise and explain why.',
  input: z.object({
    serveur: z.string().min(1).describe('The name of the server (see serveurs_liste)'),
    commande: z.string().min(1).max(4000).describe('The shell command to run'),
    raison: z.string().min(1).max(300).describe('Why this command, in one sentence (shown to the user)'),
    delai_minutes: z.number().int().min(1).max(30).default(2).describe('Time limit, in minutes (2 by default)'),
  }),
  external: true,
  access: 'ecriture',
  acts: true,
  preview: ({ serveur: server, commande: command }) => t('On {server}: {command}', { server, command }),
  run: async ({ serveur: name, commande: command, raison: reason, delai_minutes: delayMinutes }, ctx) => {
    const server = serverNamed(name);
    if (!server) throw new Error(t('Unknown server: {name}. Servers: {servers}.', { name, servers: listServers().map((s) => s.name).join(', ') || t('none') }));
    if (server.mode === 'accord' && !ctx.approved) {
      if (!ctx.askUser) {
        throw new Error(
          t('{name} asks for the user’s approval for every command, which is not possible here (chat or a task handed over). Give them the command in your answer.', { name: server.name }),
        );
      }
      // Set before waiting: Ava's language can change between the question and the answer.
      const [accept, reject] = [t('Run'), t('Reject')];
      const response = await ctx.askUser(t('Run on {name} ({username}@{host})?\n\n{command}\n\nWhy: {reason}', { name: server.name, username: server.username, host: server.host, command, reason }), [accept, reject]);
      if (response === null) return t('No answer in time: the command was not run.');
      if (response !== accept) return response === reject ? t('The user refused. The command was not run.') : t('The user refused: “{answer}”. The command was not run.', { answer: response });
    }
    ctx.log(t('{name}: {text}', { name: server.name, text: command }));
    const output = await execute(server, command, { timeoutMs: delayMinutes * 60_000, signal: ctx.signal });
    return [
      output.interrupted ? t('Interrupted ({minutes} min limit exceeded, or run stopped).', { minutes: delayMinutes }) : t('Exit code: {code}', { code: output.code }),
      output.stdout.trim() ? t('stdout:\n{trimEnd}', { trimEnd: output.stdout.trimEnd() }) : t('stdout: (empty)'),
      output.stderr.trim() ? t('stderr:\n{trimEnd}', { trimEnd: output.stderr.trimEnd() }) : null,
    ]
      .filter(Boolean)
      .join('\n\n');
  },
});

export const serverTools = [serversList, serverCommand];
