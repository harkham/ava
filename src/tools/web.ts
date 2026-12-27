// The web: searching and reading pages. These are “server” tools: the Claude API does the search and reads the page,
// and the result arrives directly in Claude's response. Ava calls no site (nothing to open in the server's
// NetworkPolicy) and has nothing to run.
//
// Cost: $10 per 1,000 searches (1 cent each), plus the tokens of the results read. Reading a page is not billed on top
// of its tokens.
// Security: web_fetch only reads addresses already in the conversation (given by you or found by a search). A page may
// contain malicious instructions: an agent that reads the web keeps its sensitive actions “with your approval”.
import { defineServerTool, type BetaToolUnion } from '../sdk.ts';

// The versions with “dynamic filtering” (Claude sorts the results with a little code before reading them: more precise,
// fewer tokens; here for web_fetch only, see webSearch) exist on Opus, Sonnet and Fable. Haiku keeps the basic
// versions.
const dynamicFiltering = (model: string) => !model.includes('haiku');

// Search: direct calls only. Without allowed_callers, web_search_20260209 is reserved for code execution; when an
// agent's instructions ask for a direct call, the model then sometimes sends a malformed input ({ params: { query } }),
// refused by the API (invalid_tool_input), and all the searches of the request are lost.
export const webSearch = defineServerTool({
  name: 'web_search',
  description: 'Web search, run by the model’s API (up to 5 searches per request, 1 cent each).',
  definition: (model): BetaToolUnion =>
    dynamicFiltering(model)
      ? { type: 'web_search_20260209', name: 'web_search', max_uses: 5, allowed_callers: ['direct'] }
      : { type: 'web_search_20250305', name: 'web_search', max_uses: 5 },
});

export const webFetch = defineServerTool({
  name: 'web_fetch',
  description:
    'Reads a web page or a PDF whose address is already in the conversation, run by the model’s API (up to 10 pages per request, 20,000 tokens per page).',
  definition: (model): BetaToolUnion =>
    dynamicFiltering(model)
      ? { type: 'web_fetch_20260209', name: 'web_fetch', max_uses: 10, max_content_tokens: 20_000 }
      : { type: 'web_fetch_20250910', name: 'web_fetch', max_uses: 10, max_content_tokens: 20_000 },
});

export const webTools = [webSearch, webFetch];
