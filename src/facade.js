/**
 * The adapter facade: the one seam that sees the exact request options the
 * provider will receive. It forwards every other adapter member bound to the
 * inner adapter. Marker mirrors the think-effort convention.
 */
export const FACADE = Symbol('dsh-auto-effort-think/adapter-facade');

const FORWARDED = [
  'providerInfo',
  'providerRetryPolicy',
  'imageRequestPricing',
  'imageRequestTarget',
  'listModels',
  'stream',
];

export const facades = new WeakMap();

/**
 * Build a forwarding facade over one adapter.
 * @param {object} inner the adapter a third party registered; never mutated
 * @param {object} deps { decorate(info, provider, model), translate(provider, model, options, info) }
 * @returns {object}
 */
export function adapterFacade(inner, deps) {
  const facade = {
    async resolveModel(provider, model, signal) {
      const info = await inner.resolveModel.call(inner, provider, model, signal);
      return deps.decorate(info, provider, model);
    },
    async prepareCall(provider, model, signal) {
      const prepared = await inner.prepareCall.call(inner, provider, model, signal);
      const info = deps.decorate(prepared.model, provider, model);
      return {
        model: info,
        stream: (options) => prepared.stream.call(prepared, deps.translate(provider, model, options, info)),
      };
    },
  };
  for (const member of FORWARDED) {
    const value = inner[member];
    if (typeof value !== 'function') continue;
    facade[member] = value.bind(inner);
  }
  Object.defineProperty(facade, FACADE, { value: true, enumerable: false });
  return facade;
}
