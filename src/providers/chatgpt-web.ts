/**
 * ChatGPT usage via a chatgpt.com browser session.
 *
 * Two steps, because the site's own API is bearer-authenticated even though the
 * *login* is a cookie:
 *   1. `GET /api/auth/session` with the partition's cookies, which hands back a
 *      short-lived `accessToken` (and, on some accounts, the account id).
 *   2. that token, as `Authorization: Bearer`, against a usage endpoint.
 *
 * Step 2 is the honest problem in this file. **No documented endpoint reports
 * the ChatGPT chat allowance.** The one endpoint we have verified —
 * `/backend-api/wham/usage` — reports the *Codex* allowance (BUILD_LOG,
 * 2026-09-08). So this provider tries a list of candidates in order, takes the
 * first that yields a bucket **with a percentage in it**, and if none does it reports
 * `endpoint-changed` naming the paths it tried. Candidates learned by watching
 * the real site (`endpoint-discovery.ts`) come first, because they are evidence
 * rather than guesses.
 *
 * The access token is held in a local variable for the length of one poll and is
 * never stored, logged or returned.
 */
import { isRecord, usageShapeLines } from '../core/usage-shape';
import { parseChatGptUsage } from '../core/buckets';
import { isWindowKind } from '../core/usage';
import { sanitizePaths } from './endpoint-discovery';
import {
  authMemory,
  classifyHttp,
  describeResponse,
  describeThrow,
  errorMessage,
  failure,
  httpFailure,
  parseJson,
  topLevelKeys,
  DEFAULT_TIMEOUT_MS,
  NEEDS_APP_SESSION,
  type HttpResponse,
  type PartitionSession,
  type ProviderResult,
  type SessionSource,
  type UsageProvider
} from './types';

export const CHATGPT_WEB_ID = 'chatgpt-web';
export const CHATGPT_WEB_LABEL = 'chatgpt.com login';
export const CHATGPT_WEB_PARTITION = 'persist:chatgpt';

export const CHATGPT_ORIGIN = 'https://chatgpt.com';
export const CHATGPT_SESSION_URL = `${CHATGPT_ORIGIN}/api/auth/session`;
/**
 * The second opinion for `isAuthenticated`, and only for it.
 *
 * `/api/auth/session` is NextAuth's endpoint and OpenAI has reshaped it before.
 * A logged-out browser gets `{}` there — and so would a logged-in one if the
 * token moved to a different key, which is indistinguishable from the outside.
 * That ambiguity is expensive: it is exactly the state in which the login window
 * never closes and the tray keeps saying "login needed" to an owner who is
 * demonstrably logged in (his report, 2026-09-08). So a 200 without a token is
 * followed by one request to `/backend-api/me`, and a 200 there that
 * identifies an *account* settles it (`identifiesAccount`: a real email, or an
 * id that is not an anonymous visitor's — chatgpt.com answers logged-out
 * browsers there too).
 *
 * The values are tested, never kept: they are the owner's identity, and nothing
 * in Walder needs it.
 */
export const CHATGPT_ME_URL = `${CHATGPT_ORIGIN}/backend-api/me`;

/**
 * Fallback candidates, tried after anything discovery has learned.
 *
 * Stored as paths, not URLs, and joined onto `CHATGPT_ORIGIN` at request time:
 * the same rule the discovered ones follow, so no stored string can ever send a
 * bearer token to another host.
 */
export const CHATGPT_CANDIDATE_PATHS: readonly string[] = [
  '/backend-api/wham/usage',
  '/backend-api/conversation_limit',
  '/backend-api/models'
];

export const LOGGED_OUT_MESSAGE = 'not logged in to chatgpt.com';

/** `isAuthenticated`'s detail when the partition holds no chatgpt.com cookie at all. */
export const NO_COOKIE_DETAIL = 'no chatgpt.com cookie';

/** Timeout for `isAuthenticated`; the login window asks every 2 s. */
export const AUTH_CHECK_TIMEOUT_MS = 5_000;

/**
 * The whole candidate walk's budget, and how many candidates it may try.
 *
 * Both bounds exist for the same reason: the walk is a *search*, and a search
 * with no ceiling is what turns one poll into an hour of requests. With ten
 * discovered paths plus three built-ins and a 15 s timeout each, an endpoint
 * that hangs would have kept the poller busy for three minutes and hammered the
 * owner's account on every tick. Five candidates inside 45 s, then report what
 * was tried; the next poll walks the same list again (the last success is
 * remembered and goes first, and at most two discovered paths get a slot).
 */
export const CHATGPT_CANDIDATE_BUDGET_MS = 45_000;
export const CHATGPT_MAX_CANDIDATES = 5;

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/**
 * Pull the bearer token, and an account id if one is offered, out of the session
 * response. Nothing else in that payload is read: it also carries the owner's
 * name, email and picture.
 */
export function parseSession(json: unknown): { accessToken: string; accountId: string | null } | null {
  if (!isRecord(json)) return null;
  const accessToken = nonEmptyString(json['accessToken']);
  if (accessToken === null) return null;

  let accountId: string | null = null;
  const account = json['account'];
  if (isRecord(account)) {
    accountId = nonEmptyString(account['account_id']) ?? nonEmptyString(account['accountId']);
    // Some responses nest it one deeper, under `account.account.id`.
    if (accountId === null) {
      const inner = account['account'];
      if (isRecord(inner)) accountId = nonEmptyString(inner['id']);
    }
  }
  return { accountId, accessToken };
}

/**
 * The candidate list for this poll: the last path that worked, then discovered
 * paths, then the built-in fallbacks — deduped, order-preserving, and at most
 * `CHATGPT_MAX_CANDIDATES` long with every built-in always in it.
 *
 * `sanitizePaths` is what makes a stored string safe to concatenate onto the
 * origin: it drops anything that is not a plain, query-free, non
 * protocol-relative path. Without it `//evil.example/usage` would build
 * `https://chatgpt.com//evil.example/usage` and a stored `?token=…` would be
 * replayed on every poll.
 */
export function candidatePaths(
  discovered: readonly string[],
  lastGood: string | null = null
): string[] {
  const clean = sanitizePaths([...(lastGood === null ? [] : [lastGood]), ...discovered]);
  // Capped at CHATGPT_MAX_CANDIDATES with the built-ins reserved inside the
  // cap: five discovered paths used to fill the whole budget, so the walk never
  // reached /backend-api/wham/usage (audit, 2026-11-13). Only non-built-ins
  // count against the discovered slots: a store of [wham, models, x] must
  // still try x (audit, 2026-11-13). The walk order of `clean` is kept, so the
  // remembered path still goes first.
  const extras = clean
    .filter((p) => !CHATGPT_CANDIDATE_PATHS.includes(p))
    .slice(0, Math.max(0, CHATGPT_MAX_CANDIDATES - CHATGPT_CANDIDATE_PATHS.length));
  // Within the cap by construction: at most two extras plus the three
  // built-ins. sanitizePaths only dedupes here, the paths are already clean.
  return sanitizePaths([
    ...clean.filter((p) => CHATGPT_CANDIDATE_PATHS.includes(p) || extras.includes(p)),
    ...CHATGPT_CANDIDATE_PATHS
  ]);
}

/**
 * The id prefix chatgpt.com gives a visitor who is **not** logged in.
 *
 * ChatGPT can be used without an account, and since it can, `/backend-api/me`
 * answers *every* browser with a 200 and a user-shaped body: a logged-out
 * visitor gets an `id` beginning `ua-` and an empty `email` (probed from a
 * fresh, never-logged-in partition, 2026-10-06; key names and the prefix only).
 */
export const ANONYMOUS_ID_PREFIX = 'ua-';

/**
 * Does a `/backend-api/me` body identify an **account**, not just a visitor?
 *
 * An email that looks like one (it has an `@`), or an id that is not an
 * anonymous visitor's. Before 0.2.8 QA this was "an `id` or an `email` is
 * there", and an anonymous visitor's `ua-` id passed it: the login window
 * asked two seconds after opening, heard yes, and closed itself before the
 * owner could type anything, and the tray said "Logged in" over a partition
 * that had never been signed in to (owner report, 2026-10-06; Windows QA
 * finding F23, where the same partition's session endpoint answered only a
 * `WARNING_BANNER` — what a logged-out browser gets there).
 *
 * The values are tested, never kept or logged: the prefix of the id and
 * whether the email has an `@` are all that is read. An empty object, one
 * carrying only feature flags, an anonymous id with an empty email — none of
 * them is a login.
 */
export function identifiesAccount(json: unknown): boolean {
  if (!isRecord(json)) return false;
  const email = nonEmptyString(json['email']);
  if (email?.includes('@')) return true;
  const id = nonEmptyString(json['id']);
  return id !== null && !id.startsWith(ANONYMOUS_ID_PREFIX);
}

export interface ChatGptWebDeps {
  /** `null` outside Electron — the probe script has no cookie jar. */
  readonly session: SessionSource;
  /** Paths learned by `endpoint-discovery`, from the settings store. */
  readonly discoveredPaths?: () => readonly string[];
  /** Told which path finally worked, so the caller can note it. */
  readonly onEndpointFound?: (path: string) => void;
  readonly onUnexpectedShape?: (keys: string[]) => void;
  /**
   * Called with the sorted top-level keys of the *winning* candidate payload —
   * the one that actually produced buckets. Not called for a candidate that
   * was tried and skipped: those keys describe an endpoint that did not
   * answer, and dumping them would just be more of the walker's own guesswork
   * re-logged.
   */
  readonly onUsageKeys?: (keys: string[]) => void;
  /**
   * The developer's values dump, exactly as `claude-web.ts` has it: the raw
   * winning payload's structure with its numbers, strings reduced to lengths.
   * Dev-only and gated by the caller leaving this `undefined` (see
   * `provider-chains.ts`); it exists because the `credits` and `spend_control`
   * blocks were only ever seen through fixtures, never on the owner's account.
   */
  readonly onUsageShape?: (lines: string[]) => void;
  /** Injected monotonic-ish clock, so the walk's budget is testable. */
  readonly clock?: () => number;
}

export function createChatGptWebProvider(deps: ChatGptWebDeps): UsageProvider {
  const clock = deps.clock ?? ((): number => Date.now());
  /** The last authentication verdict, for the tray — see `authMemory`. */
  const auth = authMemory(clock);
  const remember = auth.remember;
  /**
   * The path that last yielded buckets, tried first next time.
   *
   * Held in the provider (not only in the settings store) so the memory also
   * works for a caller that persists nothing — `scripts/probe.ts`, the tests —
   * and so a successful poll cannot be followed by a walk that starts again
   * from the built-ins.
   */
  let lastGood: string | null = null;

  /** Whether the partition holds any chatgpt.com cookie; see `isAvailable`. */
  async function hasCookie(session: PartitionSession): Promise<boolean> {
    try {
      return (await session.cookies({ url: CHATGPT_ORIGIN })).length > 0;
    } catch {
      return false;
    }
  }

  return {
    id: CHATGPT_WEB_ID,
    service: 'chatgpt',
    label: CHATGPT_WEB_LABEL,

    /**
     * Any cookie for chatgpt.com. Deliberately looser than the claude.ai check
     * (which names `sessionKey`): OpenAI has renamed its session cookie more
     * than once, and a login the provider refuses to even try is invisible to
     * the owner.
     */
    async isAvailable(): Promise<boolean> {
      const session = deps.session();
      return session !== null && (await hasCookie(session));
    },

    /**
     * A real, authenticated chatgpt.com session: `GET /api/auth/session` answers
     * 200 with a non-empty `accessToken` — or, failing that,
     * `GET /backend-api/me` answers 200 identifying an account (`identifiesAccount`).
     *
     * The login window waits for exactly this, and the looseness of
     * `isAvailable` above is why it cannot wait for that instead: chatgpt.com
     * sets `oai-did` and friends on the login page itself, so "has a cookie" is
     * true the moment the window opens.
     *
     * The fallback covers the shape risk. `{}` from the session endpoint means
     * "logged out" *today*; if OpenAI renames `accessToken` it will mean "logged
     * out" for a logged-in owner, and the symptom is precisely what was reported
     * on 2026-09-08 — the login goes through, the window stays, the tray says
     * login needed. Skipped after a 401 or 403, which is an unambiguous answer
     * and would only double the traffic while the window polls every 2 s, and
     * after a 429, which asks for less traffic.
     *
     * **An empty cookie jar is answered without asking the site.** "Has a
     * cookie" cannot prove a login (above), but "has no cookie at all" does
     * prove the absence of one — no request from this partition can carry a
     * session it does not hold. That is the state right after Accounts ▸
     * ChatGPT ▸ Log out, and asking anyway is what put `Logged in (checked …)`
     * back on the tray a second after the logout (0.2.8 QA, 4.11-line): the
     * poll the logout set off could no longer use this provider and fell back
     * to the Codex CLI, while this check, run at the same moment, still came
     * back yes. Whatever said yes, the request itself also refills the jar with
     * the cookies chatgpt.com hands every visitor, so after one such check the
     * jar is no longer empty and the next poll would try this provider again.
     * Deciding on the jar first means a logout is answered as one, the line
     * reads `Not logged in — last check: no chatgpt.com cookie`, and nothing
     * goes over the wire for an account that was just signed out of.
     */
    async isAuthenticated(): Promise<boolean> {
      const session = deps.session();
      if (session === null) return remember(false, NEEDS_APP_SESSION, true);
      if (!(await hasCookie(session))) return remember(false, NO_COOKIE_DETAIL);

      let response: HttpResponse;
      try {
        response = await session.http(CHATGPT_SESSION_URL, {
          headers: { Accept: 'application/json' },
          timeoutMs: AUTH_CHECK_TIMEOUT_MS
        });
      } catch (error) {
        return remember(false, describeThrow(error), true);
      }

      if (response.status === 200 && classifyHttp(response) === null) {
        if (parseSession(parseJson(response.body)) !== null) return remember(true, '');
      } else if (classifyHttp(response) === 'rate-limited') {
        // No fallback after a 429 (audit P5): a second request would double the
        // traffic to a host that has just asked for less. Recorded as a failed
        // check, not a logout: a 429 says nothing about the session.
        return remember(false, `HTTP ${response.status}`, true, true);
      } else if (response.status === 401 || response.status === 403) {
        return remember(false, `HTTP ${response.status}`);
      }
      const reason =
        response.status === 200 && classifyHttp(response) === null
          ? 'no access token'
          : describeResponse(response);

      try {
        const me = await session.http(CHATGPT_ME_URL, {
          headers: { Accept: 'application/json' },
          timeoutMs: AUTH_CHECK_TIMEOUT_MS
        });
        if (
          me.status === 200 &&
          classifyHttp(me) === null &&
          identifiesAccount(parseJson(me.body))
        ) {
          return remember(true, '');
        }
      } catch {
        // The fallback failing tells us nothing new; the first answer stands.
      }
      return remember(false, reason);
    },

    lastCheck: auth.lastCheck,
    forgetCheck: auth.forgetCheck,

    async fetch(now: Date): Promise<ProviderResult> {
      const session = deps.session();
      if (session === null) {
        return failure(CHATGPT_WEB_ID, 'unavailable', NEEDS_APP_SESSION);
      }

      try {
        /* ---- step 1: the cookie-authenticated session endpoint ---------- */
        const sessionResponse = await session.http(CHATGPT_SESSION_URL, {
          headers: { Accept: 'application/json' }
        });
        const problem = classifyHttp(sessionResponse);
        if (problem === 'auth-needed') {
          return httpFailure(CHATGPT_WEB_ID, 'auth-needed', LOGGED_OUT_MESSAGE, sessionResponse);
        }
        if (problem === 'rate-limited') {
          return httpFailure(
            CHATGPT_WEB_ID,
            'rate-limited',
            'chatgpt.com asked us to slow down',
            sessionResponse
          );
        }
        if (problem !== null) {
          return httpFailure(
            CHATGPT_WEB_ID,
            problem,
            `the chatgpt.com session endpoint answered ${sessionResponse.status}`,
            sessionResponse
          );
        }

        const sessionJson = parseJson(sessionResponse.body);
        const credentials = parseSession(sessionJson);
        if (credentials === null) {
          // An empty `{}` is what a logged-out browser gets here, so this is
          // "log in", not "the endpoint moved".
          const keys = topLevelKeys(sessionJson);
          deps.onUnexpectedShape?.(keys);
          return failure(CHATGPT_WEB_ID, 'auth-needed', LOGGED_OUT_MESSAGE);
        }

        /* ---- step 2: whichever usage endpoint answers ------------------- */
        const authHeaders: Record<string, string> = {
          Authorization: `Bearer ${credentials.accessToken}`,
          Accept: 'application/json'
        };
        if (credentials.accountId !== null) {
          authHeaders['ChatGPT-Account-Id'] = credentials.accountId;
        }

        const paths = candidatePaths(deps.discoveredPaths?.() ?? [], lastGood);
        const deadline = clock() + CHATGPT_CANDIDATE_BUDGET_MS;
        const tried: string[] = [];
        let ranOut = false;

        for (const path of paths) {
          // Each request also gets no more than the budget that is left, so a
          // single hung candidate cannot overrun the whole walk's ceiling.
          const remaining = deadline - clock();
          if (remaining <= 0) {
            ranOut = true;
            break;
          }
          tried.push(path);
          let response: HttpResponse;
          try {
            response = await session.http(`${CHATGPT_ORIGIN}${path}`, {
              headers: authHeaders,
              timeoutMs: Math.min(DEFAULT_TIMEOUT_MS, remaining)
            });
          } catch {
            // One dead candidate must not end the search.
            continue;
          }
          const candidateProblem = classifyHttp(response);
          // A 429 is the account telling us to slow down, not a wrong path:
          // walking on spends more requests and ends as endpoint-changed,
          // which does not back off and drops the last good numbers
          // (audit, 2026-11-13). Return before `lastGood` is cleared.
          if (candidateProblem === 'rate-limited') {
            return httpFailure(
              CHATGPT_WEB_ID,
              'rate-limited',
              'chatgpt.com asked us to slow down',
              response
            );
          }
          // auth-needed stays a `continue`: a 403 on a guessed path is not a
          // logout when the session endpoint just issued a token.
          if (candidateProblem !== null) continue;

          const json = parseJson(response.body);
          if (json === null) continue;
          const buckets = parseChatGptUsage(json, now);
          /*
           * A candidate has to produce at least one row with a **number** to
           * count as the usage endpoint, not merely a non-empty parse.
           *
           * 0.2.6 on the owner's Mac (2026-09-21): `/backend-api/models` had
           * been promoted to the front of the discovered list, the walker
           * mined four numberless rows out of its model presets, and this loop
           * read "four buckets" as success — so it never reached
           * `/backend-api/wham/usage`, the endpoint that actually reports the
           * Codex allowance, and the card showed `ChatGPT 0 … 3` at `?` all
           * day. The walker no longer emits those rows (`core/buckets.ts`),
           * and this is the same rule stated where the *choice between
           * endpoints* is made, so a future numberless shape cannot win here
           * either.
           *
           * Treated exactly like an empty parse: try the next candidate, and
           * report `endpoint-changed` only when every one of them fails.
           *
           * "A number" is read off *windows* only. A credits balance and a
           * spend cap have no denominator and legitimately carry `pct: null`
           * (`parseCodexCredits`), and an account whose whole answer is a
           * credit pool is a real answer — so a row that is not a window
           * counts on its own. What does not count is a window with no
           * percentage in it, which is the shape a guessing walker produces.
           */
          if (
            !buckets.some((bucket) => bucket.pct !== null || !isWindowKind(bucket.kind))
          ) {
            continue;
          }

          lastGood = path;
          deps.onEndpointFound?.(path);
          deps.onUsageKeys?.(topLevelKeys(json).sort());
          if (deps.onUsageShape !== undefined) deps.onUsageShape(usageShapeLines(json));
          return { buckets, status: 'ok', via: CHATGPT_WEB_ID };
        }

        // The path that worked last time evidently does not any more.
        lastGood = null;
        const ceiling = ranOut ? ', and ran out of time' : '';
        return failure(
          CHATGPT_WEB_ID,
          'endpoint-changed',
          `no chatgpt.com endpoint reported usage; tried ${tried.join(', ')}${ceiling}`
        );
      } catch (error) {
        return failure(CHATGPT_WEB_ID, 'error', errorMessage(error));
      }
    }
  };
}
