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

import { appendFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { AUTO, classify, hasCode, resolveCallEffort, withAutoEffort } from './src/policy.js';
import { loadSamples, persistSamples } from './src/learn-store.js';
import { FACADE, adapterFacade, facades } from './src/facade.js';
import { repairHook } from './src/repair.js';
import { createStats } from './src/stats.js';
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

  // Diagnostic log is bounded: once it reaches the cap the previous file is
  // rotated to `.1` instead of being dropped, so the history across a restart
  // (`armed at` markers, one boot's worth of decisions) survives. One
  // generation is kept; older ones are overwritten by the next rotation.
  // Tracing is off by default, so this only acts on demand.
  const MAX_LOG_BYTES = 64 * 1024;
  const appendLog = (line) => {
    const path = debugPath();
    let size = 0;
    try { size = statSync(path).size; } catch { size = 0; }
    try {
      if (size >= MAX_LOG_BYTES) {
        try { renameSync(path, `${path}.1`); } catch { /* rotate is best effort */ }
        writeFileSync(path, line);
      } else {
        appendFileSync(path, line);
      }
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

  // `llm/adapters-updated` fires several times during boot; a repeated identical
  // self check only pads the log, so each distinct verdict is written once.
  const tracedOnce = new Set();
  const traceOnce = (key, message, ...rest) => {
    if (tracedOnce.has(key)) return;
    tracedOnce.add(key);
    trace(message, ...rest);
  };
  if (config.enabled === false) return;

  /** sessionId -> latest genuine user text (kind=user only). */
  const userText = new Map();

  /** sessionId -> subagent flag; a session header does not change, so the result is cacheable. */
  const subagentCache = new Map();

  /** Local learning samples (loaded from disk), pending per-turn sample not yet closed. */
  let samples = loadSamples(config.learnMaxSamples).samples;
  const pendingBySession = new Map();

  /** Close one pending sample: fold it into the local sample list and persist. */
  const flushSession = (sessionId) => {
    const pending = pendingBySession.get(sessionId);
    if (pending === undefined) return;
    pendingBySession.delete(sessionId);
    samples.push(pending);
    if (samples.length > config.learnMaxSamples) samples = samples.slice(-config.learnMaxSamples);
    persistSamples(samples, config.learnMaxSamples);
  };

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

  // Cache the latest genuine user text per session and close pending learning
  // samples around retries, errors, and new turns. Injected messages are ignored.
  ctx.on('session/event', (session, event) => {
    if (!event) return;
    const sessionId = sessionIdOf(session);
    if (sessionId === undefined) return;

    if (event.type === 'user/message') {
      const kind = event.data?.source?.kind;
      if (kind === 'retry') {
        // The user re-sent after the previous turn: mark the pending sample as retried.
        const pending = pendingBySession.get(sessionId);
        if (pending) pending.outcome.retry = true;
        return;
      }
      if (kind === 'user') {
        // New genuine turn: close the previous pending sample before caching new text.
        flushSession(sessionId);
        const text = extractUserText(event);
        if (text !== undefined) userText.set(sessionId, text);
      }
      return;
    }

    if (event.type === 'turn/end') {
      const pending = pendingBySession.get(sessionId);
      if (pending && event.data?.reason?.kind === 'error') pending.outcome.error = true;
      flushSession(sessionId);
    }
  });

  // A disposed session leaves no reusable state: drop its cached text, pending
  // sample and subagent verdict so the maps do not grow for every old session.
  ctx.on('session/disposed', (session) => {
    const id = sessionIdOf(session);
    if (id === undefined) return;
    userText.delete(id);
    pendingBySession.delete(id);
    subagentCache.delete(id);
  });

  // Recent decisions, served to the settings panel over the shared `/api`
  // bridge: the renderer cannot read host memory or the log file, so a counter
  // the host answers is the only way to show what the policy just decided.
  const stats = createStats();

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
        samples,
        maxTokens: options.maxTokens ?? options.maxOutputTokens,
        provider,
        model,
      }, config);
      trace(
        'translate %s/%s purpose=%s requested=%s max=%s sub=%s -> %s',
        provider, model, String(options.purpose ?? '-'),
        String(options.reasoningEffort), String(options.maxTokens ?? options.maxOutputTokens ?? '-'), String(subagent), String(level),
      );

      // Counting must never break a request: a thrown record would take the
      // whole translate hook down with it, so it stays best-effort.
      // Report what was actually put on the wire, not the raw decision: a
      // decision equal to the requested level is never sent, so reporting it
      // would read as "the plugin set high" when nothing changed.
      const applied = level !== undefined && level !== options.reasoningEffort ? level : undefined;
      try {
        stats.record({
          provider,
          model,
          purpose: options.purpose,
          requested: options.reasoningEffort,
          level: applied,
          max: options.maxTokens ?? options.maxOutputTokens,
          subagent: subagent === true,
        });
      } catch { /* statistics are optional */ }

      // Record a local learning sample for the main auto path only; cheap calls
      // and subagent turns are excluded. Outcome (retry/error) is filled back
      // from session events before the sample is closed.
      const learnable = config.learnEnabled !== false
        && subagent !== true
        && !(typeof options.purpose === 'string' && config.auxPurposes.includes(options.purpose))
        && options.reasoningEffort === AUTO
        && typeof text === 'string'
        && typeof sessionId === 'string';
      if (learnable && !pendingBySession.has(sessionId)) {
        const { level: rule, bucket } = classify(text);
        pendingBySession.set(sessionId, {
          ts: Date.now(),
          session: sessionId,
          bucket,
          len: text.length,
          code: hasCode(text),
          rule,
          sent: level,
          outcome: { retry: false, error: false },
        });
      }

      if (level === undefined || level === options.reasoningEffort) return options;
      return { ...options, reasoningEffort: level };
    },
  };

  /** Route registrations replaced by this plugin, so unload can put them back. */
  /** @type {Array<{route: string, facade: object, registration: object}>} */
  const installed = [];
  let repairArmed = false;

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
        traceOnce(`install/${route}`, 'install: wrapped route=%s', route);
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
        traceOnce('no-selection', 'self check: no default selection');
        return;
      }
      const info = await ctx.get('llm')?.resolveModelInfo?.(provider, model);
      const reasoning = info?.reasoning;
      const efforts = Array.isArray(reasoning?.efforts)
        ? reasoning.efforts.map((e) => (e !== null && typeof e === 'object' ? e.id : e))
        : [];
      const auto = resolveCallEffort({
        requested: 'auto', efforts: reasoning?.efforts, defaultEffort: reasoning?.defaultEffort, purpose: 'agent', samples,
        provider, model,
      }, config);
      const aux = resolveCallEffort({
        requested: 'auto', efforts: reasoning?.efforts, defaultEffort: reasoning?.defaultEffort, purpose: config.auxPurposes[0] ?? 'session-title',
        provider, model,
      }, config);
      traceOnce(`${provider}/${model}/${String(auto)}/${String(aux)}`,
        'self check: %s/%s efforts=[%s] default=%s auto=%s aux=%s',
        provider, model, efforts.join(' '), String(reasoning?.defaultEffort), String(auto), String(aux));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      traceOnce(`fail/${message}`, 'self check failed: %s', message);
    }
  };

  /**
   * Serve the decision snapshot on the shared `/api` bridge.
   *
   * Optional by design: a deployment without the connection service (or an
   * older host without that exact-route registry) simply has no stats panel,
   * and the settings form keeps working.
   */
  const installStatsRoute = () => {
    // `ctx.get` returns undefined here: the plugin is applied before the host
    // provides `connection`, so the bridge has to be awaited. `ctx.inject`
    // runs the callback once the service exists, and never if it does not.
    ctx.inject(['connection'], (scope) => {
      const probe = [];
      for (const name of ['connection', 'webServer', 'llm']) {
        try {
          const value = scope.get(name);
          probe.push(`${name}=${value === undefined
            ? 'undefined'
            : `${typeof value}${typeof value?.fetch?.register === 'function' ? '+fetch.register' : ''}${typeof value?.register === 'function' ? '+register' : ''}`}`);
        } catch (error) {
          probe.push(`${name}=throws:${error instanceof Error ? error.message : String(error)}`);
        }
      }
      appendLog(`[auto-effort-think] services: ${probe.join(' | ')}\n`);

      const register = scope.connection?.fetch?.register;
      if (typeof register !== 'function') {
        appendLog('[auto-effort-think] stats route: connection.fetch.register unavailable\n');
        return;
      }
      try {
        scope.effect(() => register.call(scope.connection.fetch, {
          path: '/api/auto-effort-think/stats',
          methods: ['GET', 'HEAD'],
          requestBody: 'buffered',
          // `anonymous` on purpose: the panel runs inside the desktop renderer,
          // where a request may reach the bridge without a page cookie, and the
          // payload is a read-only count of level names. The webserver still
          // applies its loopback / trusted-host / same-origin checks before any
          // handler runs, so a wider network reader cannot reach it.
          auth: 'anonymous',
          fetch: () => new Response(JSON.stringify(stats.snapshot()), {
            headers: {
              'content-type': 'application/json; charset=utf-8',
              'cache-control': 'no-store',
            },
          }),
        }), 'auto-effort-think: stats route');
        appendLog('[auto-effort-think] stats route: registered at /api/auto-effort-think/stats (auth=anonymous)\n');
      } catch (error) {
        appendLog(`[auto-effort-think] stats route: register failed ${error instanceof Error ? error.message : String(error)}\n`);
      }
    });
  };

  installStatsRoute();
  install();
  void selfCheck();
  ctx.on('llm/adapters-updated', () => {
    install();
    void selfCheck();
  });

  // Recovery for prompt-style tool calling: a provider that misses a
  // `<tool_call>` block the model wrote after a preamble leaks the block as
  // assistant text. The documented `llm/stream` waterfall is the one seam that
  // can repair it without touching the adapter, the request, or the tool loop.
  ctx.on('llm/stream', (options, next) => {
    if (config.repairToolCalls === false) return next();
    // One unconditional line per process: the only way to prove the waterfall
    // really reaches this plugin without turning on the full trace.
    if (!repairArmed) {
      repairArmed = true;
      appendLog(`[auto-effort-think] repair: llm/stream armed at ${new Date().toISOString()} provider=${String(options?.provider ?? '-')} model=${String(options?.model ?? '-')}\n`);
    }
    // Reach the downstream chain exactly once: a second `next()` would replay it.
    const source = next();
    try {
      // Repair verdicts go to the log unconditionally (they are rare and short);
      // stderr only when full tracing is on.
      return repairHook(source, options, (message) => {
        appendLog(`[auto-effort-think] ${message}\n`);
        trace(message);
      });
    } catch (error) {
      ctx.logger?.warn?.('[auto-effort-think] tool-call repair skipped', error);
      return source;
    }
  });
  ctx.on('loader/volatile-update', () => {
    config = readConfig(rawConfig);
    samples = loadSamples(config.learnMaxSamples).samples;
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
