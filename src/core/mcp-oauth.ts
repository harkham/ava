// OAuth connection to the remote MCP servers that require it (or offer it, like Runalyze). The MCP SDK handles the
// protocol (discovery, PKCE, code exchange, refresh); Ava gives it places to store things: the application's ID and
// secret, and the tokens, in the vault (mcp.<id>.oauth.*, deleted with the server); the PKCE verifier in memory, under
// the “state”, single-use and for 10 minutes. The flow: “Connect with OAuth” in Tools → the service's consent page →
// back to /api/oauth/mcp/callback (behind the sign-in, like Google) → tokens saved. After that, each connection sends
// the token and refreshes it by itself.
import crypto from 'node:crypto';
import { auth, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import { config } from '../config.ts';
import { deleteSecret, getSecret, setSecret } from './vault.ts';
import { t } from './language.ts';

export const oauthRedirectUri = (): string => `${config.publicUrl}/api/oauth/mcp/callback`;

const keys = (serverId: string) => ({ client: `mcp.${serverId}.oauth.client`, tokens: `mcp.${serverId}.oauth.tokens` });
const read = <T>(name: string): T | undefined => {
  const value = getSecret(name);
  return value ? (JSON.parse(value) as T) : undefined;
};

/**
 * OAuth is enabled for this server as soon as an application is saved for it (typed in, or registered automatically).
 */
export function usesOAuth(serverId: string): boolean {
  return !!getSecret(keys(serverId).client);
}

export function oauthStatus(serverId: string) {
  const client = read<OAuthClientInformationMixed>(keys(serverId).client);
  return {
    configured: !!client,
    clientId: client?.client_id ?? null,
    connected: !!getSecret(keys(serverId).tokens),
    redirectUri: oauthRedirectUri(),
  };
}

/** The ID and secret given by the service (e.g. Runalyze, MCP menu). A new application forgets the tokens. */
export function saveOAuthClient(serverId: string, clientId: string, clientSecret?: string): void {
  setSecret(keys(serverId).client, JSON.stringify({ client_id: clientId, ...(clientSecret ? { client_secret: clientSecret } : {}) }));
  deleteSecret(keys(serverId).tokens);
}

export function disconnectOAuth(serverId: string): void {
  deleteSecret(keys(serverId).tokens);
}

// ---- Authorizations in progress: state → server and PKCE verifier
const pending = new Map<string, { serverId: string; verifier?: string; expires: number }>();

/**
 * The provider that the SDK queries. Three uses:
 * - “fond” (a connection for an agent): tokens sent and refreshed, but never a redirect: if the user's consent is
 *   needed, the connection fails with a clear message;
 * - “depart” (“Connect with OAuth” button): opens an authorization, whose address is handed to the interface;
 * - “retour” (callback address): exchanges the code with the verifier kept for this state.
 */
class HiveOAuthProvider implements OAuthClientProvider {
  authorizationUrl?: URL;
  private startedState?: string;
  private readonly serverId: string;
  private readonly mode: 'fond' | 'depart' | 'retour';
  private readonly verifier?: string;

  constructor(serverId: string, mode: 'fond' | 'depart' | 'retour', verifier?: string) {
    this.serverId = serverId;
    this.mode = mode;
    this.verifier = verifier;
  }

  // Always defined: without a callback address, the SDK would try an exchange without a browser (client_credentials).
  get redirectUrl(): string {
    return oauthRedirectUri();
  }

  get clientMetadata(): OAuthClientMetadata {
    // For the services that register applications by themselves (dynamic registration).
    return {
      client_name: 'Ava',
      redirect_uris: [oauthRedirectUri()],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    };
  }

  state(): string {
    const state = crypto.randomBytes(16).toString('hex');
    if (this.mode === 'depart') {
      this.startedState = state;
      pending.set(state, { serverId: this.serverId, expires: Date.now() + 10 * 60_000 });
    }
    return state;
  }

  clientInformation(): OAuthClientInformationMixed | undefined {
    return read<OAuthClientInformationMixed>(keys(this.serverId).client);
  }

  saveClientInformation(info: OAuthClientInformationMixed): void {
    setSecret(keys(this.serverId).client, JSON.stringify(info));
  }

  tokens(): OAuthTokens | undefined {
    return read<OAuthTokens>(keys(this.serverId).tokens);
  }

  saveTokens(tokens: OAuthTokens): void {
    setSecret(keys(this.serverId).tokens, JSON.stringify(tokens));
  }

  saveCodeVerifier(verifier: string): void {
    const entry = this.startedState ? pending.get(this.startedState) : undefined;
    if (entry) entry.verifier = verifier;
  }

  codeVerifier(): string {
    if (!this.verifier) throw new Error(t('No authorization in progress for this server: click “Connect” again.'));
    return this.verifier;
  }

  redirectToAuthorization(url: URL): void {
    if (this.mode !== 'depart') {
      throw new Error(t('OAuth connection needed: Tools → this server → “Connect with OAuth”.'));
    }
    this.authorizationUrl = url;
  }

  // The SDK calls it when the service refuses the tokens, or the application itself. The tokens are forgotten, never
  // the ID and secret typed in by the user (who changes them if they are wrong).
  invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery'): void {
    if (scope === 'all' || scope === 'tokens') deleteSecret(keys(this.serverId).tokens);
  }
}

/** The provider for ordinary connections (agents, refreshing the tools), or nothing if OAuth is not enabled. */
export function backgroundProvider(serverId: string): OAuthClientProvider | undefined {
  return usesOAuth(serverId) ? new HiveOAuthProvider(serverId, 'fond') : undefined;
}

/** “Connect with OAuth” button: the address of the service's consent page, or null if the tokens kept are enough. */
export async function startOAuth(serverId: string, serverUrl: string, fetchFn?: typeof fetch): Promise<string | null> {
  const provider = new HiveOAuthProvider(serverId, 'depart');
  let result;
  try {
    result = await auth(provider, { serverUrl, ...(fetchFn ? { fetchFn } : {}) });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // Without a saved application, the SDK tries automatic registration, which many services do not have.
    throw new Error(
      usesOAuth(serverId)
        ? message
        : t('This service does not register apps automatically: enter the ID and secret it gives you, then reconnect. ({message})', { message }),
    );
  }
  return result === 'REDIRECT' && provider.authorizationUrl ? provider.authorizationUrl.toString() : null;
}

/**
 * Back from the service: exchanges the code. A state that is unknown, expired or already used is refused before any
 * call.
 */
export async function finishOAuth(
  state: string,
  code: string,
  serverUrlOf: (serverId: string) => string | undefined,
  fetchFn?: typeof fetch,
): Promise<string> {
  const entry = pending.get(state);
  pending.delete(state);
  if (!entry || entry.expires < Date.now() || !entry.verifier) throw new Error(t('Authorization expired or unknown: start the connection again.'));
  const serverUrl = serverUrlOf(entry.serverId);
  if (!serverUrl) throw new Error(t('This MCP server no longer exists.'));
  await auth(new HiveOAuthProvider(entry.serverId, 'retour', entry.verifier), {
    serverUrl,
    authorizationCode: code,
    ...(fetchFn ? { fetchFn } : {}),
  });
  return entry.serverId;
}
