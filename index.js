/**
 * Host half of `dsh-auto-effort-think` — local-first, rule-based automatic thinking
 * depth for DeepSeek Harness.
 *
 * <h2>What this half does</h2>
 *
 * 1. Reads the cached latest genuine user text for a session, classifies its
 *    difficulty with local rules (no extra judge request), and resolves the
 *    effort inside the adapter facade — the one seam that sees the exact
 *    options the provider will receive.
 * 2. Clamps every level to the model's declared vocabulary; a model that
 *    declares no depth leaves the request untouched.
 * 3. Cheap host-owned calls (session title / compaction / auto-review) drop to
 *    the aux level; subagent calls inherit their own selection; an explicit
 *    user pick passes through untouched.
 *
 * It deliberately does NOT wrap the followup/steer flow, build a message queue,
 * or persist any `auto` mask: that was the failure mode of the old
 * `dsh-auto-effort`. This bundle only decorates the adapter registry.
 *
 * @module dsh-auto-effort-think/host-plugin
 */

import { appendFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { resolveCallEffort, withAutoEffort } from './src/policy.js';
import { FACADE, adapterFacade, facades } from './src/facade.js';
import { Config, readConfig } from './src/config.js';

export { Config, readConfig };

/**
 * Pull the genuine user text out of a `user/message` event.
 * System-reminder / time-context / memory-snapshot / skill-instruction events
 * are injected messages and must NOT be used to classify difficulty.
 * @param {object} event
 * @returns {string|undefined}
 */
function extractUserText(event) {
  const data = event && typeof event === 'object' ? event.data : undefined;
  if (data === null || typeof data !== 'object') return undefined;
  if (data.source?.kind !== 'user') return undefined;
  const content = Array.isArray(data.content) ? data.content : [];
  const parts = content
    .filter((b) => b && typeof b === 'object' && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text);
  const text = parts.join('\n').trim();
  return text === '' ? undefined : text;
}

/**
 * Plugin body.
 * @param {import('@deepseek-ai/cordis').Context} ctx the owning Host context.
 * @param {object} [rawConfig] this row's config from the profile patch.
 */
export function apply(ctx, rawConfig) {
  let config = readConfig(rawConfig);

  const debugPath = () => {
    const home = typeof process.env.DSH_HOME === 'string' && process.env.DSH_HOME !== ''
      ? process.env.DSH_HOME
      : join(homedir(), '.dsh');
    const profile = typeof process.env.DSH_PROFILE === 'string' && process.env.DSH_PROFILE !== ''
      ? process.env.DSH_PROFILE
      : 'desktop';
    return join(home, 'profiles', profile, 'data', 'auto-effort-think-debug.log');
  };

  // Diagnostic log is bounded: once it reaches the cap it is reset instead of
  // growing without limit. Tracing is off by default, so this only acts on demand.
  const MAX_LOG_BYTES = 64 * 1024;
  const appendLog = (line) => {
    const path = debugPath();
    let size = 0;
    try { size = statSync(path).size; } catch { size = 0; }
    try {
      if (size >= MAX_LOG_BYTES) writeFileSync(path, line);
      else appendFileSync(path, line);
    } catch {
      /* a trace must never break the turn */
    }
  };

  const trace = (message, ...rest) => {
    if (config.trace !== true) return;
    let index = 0;
    const text = String(message).replace(/%s/g, () => String(rest[index++]));
    const line = `[auto-effort-think] ${text} ${rest.slice(index).map(String).join(' ')}\n`;
    try {
      process.stderr.write(line);
    } catch {
      /* a trace must never break the turn */
    }
    appendLog(line);
  };
  trace('apply: enabled=%s', config.enabled);
  if (config.enabled === false) return;

  /** sessionId -> latest genuine user text (kind=user only). */
  const userText = new Map();

  /** sessionId -> subagent flag; a session header does not change, so the result is cacheable. */
  const subagentCache = new Map();

  /** Session identity of one live Session. */
  const sessionIdOf = (session) => {
    const id = session?.id ?? session?.header?.id;
    return typeof id === 'string' && id !== '' ? id : undefined;
  };

  /** Whether one request belongs to a subagent session. */
  const isSubagentSession = (sessionId) => {
    if (typeof sessionId !== 'string' || sessionId === '') return false;
    const cached = subagentCache.get(sessionId);
    if (cached !== undefined) return cached;
    let result = false;
    try {
      const agent = ctx.get('agents')?.get?.(sessionId);
      const header = agent?.session?.header;
      if (header !== null && typeof header === 'object') {
        result = header.origin === 'subagent'
          || (typeof header.delegationDepth === 'number' && header.delegationDepth > 0);
      }
    } catch {
      result = false;
    }
    subagentCache.set(sessionId, result);
    return result;
  };

  // Cache the latest genuine user text per session. Injected messages are ignored.
  ctx.on('session/event', (session, event) => {
    if (!event || event.type !== 'user/message') return;
    const sessionId = sessionIdOf(session);
    if (sessionId === undefined) return;
    const text = extractUserText(event);
    if (text !== undefined) userText.set(sessionId, text);
  });

  const policyDeps = {
    decorate(info) {
      return withAutoEffort(info);
    },
    translate(provider, model, options, info) {
      if (config.enabled === false) return options;
      if (options === null || typeof options !== 'object') return options;
      const reasoning = info && typeof info === 'object' ? info.reasoning : undefined;
      const sessionId = options.sessionId;
      const subagent = isSubagentSession(sessionId);
      const text = typeof sessionId === 'string' ? userText.get(sessionId) : undefined;
      const level = resolveCallEffort({
        requested: options.reasoningEffort,
        purpose: options.purpose,
        isSubagent: subagent,
        efforts: reasoning && typeof reasoning === 'object' ? reasoning.efforts : undefined,
        defaultEffort: reasoning && typeof reasoning === 'object' ? reasoning.defaultEffort : undefined,
        text,
      }, config);
      trace(
        'translate %s/%s purpose=%s requested=%s sub=%s -> %s',
        provider, model, String(options.purpose ?? '-'),
        String(options.reasoningEffort), String(subagent), String(level),
      );
      if (level === undefined || level === options.reasoningEffort) return options;
      return { ...options, reasoningEffort: level };
    },
  };

  /** Route registrations replaced by this plugin, so unload can put them back. */
  /** @type {Array<{route: string, facade: object, registration: object}>} */
  const installed = [];

  const install = () => {
    const llm = ctx.get('llm');
    const adapters = llm?.adapters;
    if (adapters === undefined || typeof adapters.get !== 'function' || typeof adapters.set !== 'function') return;
    for (const [route, registration] of [...adapters]) {
      const inner = registration?.adapter;
      if (inner === null || inner === undefined || inner[FACADE] === true) continue;
      let facade = facades.get(inner);
      if (facade === undefined) {
        facade = adapterFacade(inner, policyDeps);
        facades.set(inner, facade);
      }
      try {
        adapters.set(route, { ...registration, adapter: facade });
        installed.push({ route, facade, registration });
        trace('install: wrapped route=%s', route);
      } catch (error) {
        ctx.logger?.warn?.('[auto-effort-think] could not wrap adapter for route %s', route, error);
      }
    }
  };

  /**
   * Boot-time self check (trace only): report the model's advertised vocabulary
   * and what the policy resolves, without sending a model request.
   */
  const selfCheck = async () => {
    if (config.trace !== true) return;
    try {
      const selection = ctx.get('agentDefaultModel')?.currentSelection?.();
      const provider = selection?.provider;
      const model = selection?.model;
      if (typeof provider !== 'string' || typeof model !== 'string') {
        trace('self check: no default selection');
        return;
      }
      const info = await ctx.get('llm')?.resolveModelInfo?.(provider, model);
      const reasoning = info?.reasoning;
      const efforts = Array.isArray(reasoning?.efforts)
        ? reasoning.efforts.map((e) => (e !== null && typeof e === 'object' ? e.id : e))
        : [];
      const auto = resolveCallEffort({
        requested: 'auto', efforts: reasoning?.efforts, defaultEffort: reasoning?.defaultEffort, purpose: 'agent',
      }, config);
      const aux = resolveCallEffort({
        requested: 'auto', efforts: reasoning?.efforts, defaultEffort: reasoning?.defaultEffort, purpose: config.auxPurposes[0] ?? 'session-title',
      }, config);
      trace('self check: %s/%s efforts=[%s] default=%s auto=%s aux=%s',
        provider, model, efforts.join(' '), String(reasoning?.defaultEffort), String(auto), String(aux));
    } catch (error) {
      trace('self check failed: %s', error instanceof Error ? error.message : String(error));
    }
  };

  install();
  void selfCheck();
  ctx.on('llm/adapters-updated', () => {
    install();
    void selfCheck();
  });
  ctx.on('loader/volatile-update', () => {
    config = readConfig(rawConfig);
  });

  // Unload: restore every registry entry this bundle replaced.
  ctx.effect(() => () => {
    const llm = ctx.get('llm');
    const adapters = llm?.adapters;
    for (const { route, facade, registration } of installed) {
      try {
        if (adapters?.get?.(route)?.adapter === facade) adapters.set(route, registration);
      } catch {
        /* a torn-down registry is already gone */
      }
    }
    installed.length = 0;
  }, 'auto-effort-think: adapters');
}
