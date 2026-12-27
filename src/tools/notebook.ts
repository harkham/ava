// Tools to read and write in the notebook (the free-form memory shared with you). Writing a new note is free; changing
// or deleting an existing note needs your approval.
import { defineTool, z, type ToolContext } from '../sdk.ts';
import type { Note } from '../core/types.ts';
import { t } from '../core/language.ts';

const summary = (n: Note, ctx: ToolContext) => ({
  id: n.id,
  titre: n.title,
  lue_par: ctx.notes.where(n),
  auteur: n.author === 'moi' ? t('user') : n.author,
  epinglee: n.pinned,
  maj: n.updated_at.slice(0, 10),
});

export const notebookSearch = defineTool({
  name: 'carnet_chercher',
  description:
    'Searches the notebook (notes from the user and the agents) for notes whose title or content contains the given text. Returns up to 20 notes (id, title, excerpt).',
  input: z.object({ texte: z.string().describe('Word or phrase to look for (case-insensitive)') }),
  access: 'lecture',
  run: ({ texte: text }, ctx) => {
    const notes = ctx.notes.search(text);
    if (notes.length === 0) return t('No notes found.');
    return notes.map((n) => ({ ...summary(n, ctx), extrait: n.content.slice(0, 300) }));
  },
});

export const notebookRead = defineTool({
  name: 'carnet_lire',
  description: 'Reads a full note from the notebook by its id.',
  input: z.object({ id: z.number().int().describe('Id of the note') }),
  access: 'lecture',
  run: ({ id }, ctx) => {
    const note = ctx.notes.get(id);
    if (!note) throw new Error(t('Note #{id} not found', { id }));
    return { ...summary(note, ctx), contenu: note.content };
  },
});

export const notebookWrite = defineTool({
  name: 'carnet_ecrire',
  description:
    'Adds a new note to the notebook. Scope “agent”: visible only to you in your next runs. Scope “global”: visible to all agents. In later runs, only its title will appear in the notebook (the user can pin it so that it is read in full): give it an explicit title. Write short, factual notes, dated if useful.',
  input: z.object({
    titre: z.string().describe('Short title'),
    contenu: z.string().describe('Content in Markdown'),
    portee: z.enum(['agent', 'global']).describe('“agent”: for you only; “global”: for all agents'),
  }),
  access: 'ecriture',
  run: ({ titre: title, contenu: content, portee: scope }, ctx) => {
    const note = ctx.notes.create({ title, content, scope });
    return t('Note #{id} created.', { id: note.id });
  },
});

export const notebookEdit = defineTool({
  name: 'carnet_modifier',
  description: 'Replaces the title and/or content of an existing note in the notebook.',
  input: z.object({
    id: z.number().int(),
    titre: z.string().optional().describe('New title (optional)'),
    contenu: z.string().optional().describe('New full content (optional)'),
  }),
  access: 'ecriture',
  preview: ({ id, titre: title }, ctx) => {
    const note = ctx.notes.get(id);
    if (!note) throw new Error(t('Note #{id} not found', { id }));
    return t('Edit note #{id} “{title}”{extra}', { id, title: note.title, extra: title && title !== note.title ? t(' (new title: “{title}”)', { title }) : '' });
  },
  run: ({ id, titre: title, contenu: content }, ctx) => {
    ctx.notes.update(id, { title, content });
    return t('Note #{id} edited.', { id });
  },
});

export const notebookDelete = defineTool({
  name: 'carnet_supprimer',
  description: 'Deletes a note from the notebook.',
  input: z.object({ id: z.number().int(), raison: z.string().describe('Why delete it (shown to the user)') }),
  access: 'ecriture',
  preview: ({ id, raison: reason }, ctx) => {
    const note = ctx.notes.get(id);
    if (!note) throw new Error(t('Note #{id} not found', { id }));
    return t('Delete note #{id} “{title}”: {reason}', { id, title: note.title, reason });
  },
  run: ({ id }, ctx) => {
    ctx.notes.remove(id);
    return t('Note #{id} deleted.', { id });
  },
});

export const notebookTools = [notebookSearch, notebookRead, notebookWrite, notebookEdit, notebookDelete];
