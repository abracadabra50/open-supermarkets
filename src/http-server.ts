#!/usr/bin/env node

import http from 'node:http';
import { URL } from 'node:url';
import {
  MissingCapabilityError,
  MissingExtraError,
  UnknownProviderError,
  checkAccess,
  createProvider,
  type Need,
} from './providers/registry';
import type { FullGroceryProvider, SearchOptions } from './providers/types';
import { STORES_NEED, parseStoreId, parseStoreSearch, searchNeeds } from './stores';

type FavouritesProvider = FullGroceryProvider & {
  getFavourites?: (options?: SearchOptions) => Promise<unknown[]>;
  searchFavourites?: (query: string, options?: SearchOptions) => Promise<unknown[]>;
};

// SUPERMARKET_* preferred; GROC_* still honoured for pre-3.0 setups.
const host = parseHost(process.env.SUPERMARKET_API_HOST || process.env.GROC_API_HOST || '127.0.0.1');
const port = parsePort(process.env.SUPERMARKET_API_PORT || process.env.GROC_API_PORT || '7876');
const defaultProvider = process.env.SUPERMARKET_PROVIDER || process.env.GROC_PROVIDER || 'sainsburys';
const apiToken = process.env.SUPERMARKET_API_TOKEN || process.env.GROC_API_TOKEN;

function parseHost(value: string): string {
  // Resolve localhost ourselves so DNS/hosts configuration cannot expose HTTP.
  if (value === 'localhost') return '127.0.0.1';
  if (value === '127.0.0.1' || value === '::1') return value;
  throw new Error(
    'SUPERMARKET_API_HOST (or GROC_API_HOST) must be 127.0.0.1, ::1, or localhost. ' +
    'For remote access, use a TLS proxy on the same host forwarding to loopback; see docs/API.md.'
  );
}

function parsePort(value: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw new Error(`Invalid SUPERMARKET_API_PORT: ${value}`);
  }
  return parsed;
}

function parsePositiveInt(value: string | null, name: string, defaultValue: number): number {
  if (value === null || value === '') return defaultValue;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`${name} must be a positive integer, got "${value}"`);
  }
  return parsed;
}

/** What each route needs from a provider; eligibility comes from the manifest. */
export const ROUTES: Record<string, Need> = {
  '/search': { capability: 'search' },
  '/stores': STORES_NEED,
  '/add': { capability: 'basket' },
  '/remove': { capability: 'basket' },
  '/update': { capability: 'basket' },
  '/basket': { capability: 'basket' },
  '/favourites': { capability: 'search', extra: 'favourites' },
  '/favorites': { capability: 'search', extra: 'favourites' },
  '/fav-search': { capability: 'search', extra: 'favourites' },
  '/favorite-search': { capability: 'search', extra: 'favourites' },
};

/**
 * Check the route against the manifest, then load the provider. Unknown ids
 * are a 400 and unsupported operations a 501, both before any provider code
 * loads. The login itself is left to the provider, as before.
 */
async function getProvider(url: URL, needs: Need[]): Promise<FullGroceryProvider> {
  const providerName = url.searchParams.get('provider') || defaultProvider;
  try {
    for (const need of needs) checkAccess(providerName, need);
  } catch (err: any) {
    if (err instanceof UnknownProviderError) throw Object.assign(err, { statusCode: 400 });
    if (err instanceof MissingCapabilityError || err instanceof MissingExtraError) {
      throw Object.assign(err, { statusCode: 501 });
    }
    throw err;
  }
  const provider = (await createProvider(providerName)) as FullGroceryProvider;
  // amend=1 opts in to writes that edit an upcoming order in amend mode (Tesco).
  provider.allowOrderAmend?.(['1', 'true'].includes(url.searchParams.get('amend') || ''));
  return provider;
}

function sendJson(res: http.ServerResponse, status: number, data: unknown): void {
  const body = JSON.stringify(data, null, 2);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(body);
}

function requireQuery(url: URL, name: string): string {
  const value = url.searchParams.get(name);
  if (!value) throw Object.assign(new Error(`Missing query parameter: ${name}`), { statusCode: 400 });
  return value;
}

function checkAuth(req: http.IncomingMessage, required = false): boolean {
  if (!apiToken) return !required;
  return req.headers.authorization === `Bearer ${apiToken}`;
}

async function handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const url = new URL(req.url || '/', `http://${req.headers.host || `${host}:${port}`}`);
  const mutation = ['/add', '/remove', '/update'].includes(url.pathname);

  // An explicit bearer credential is required for writes, even on loopback.
  // Browsers cannot attach it via navigations or cross-site HTML forms, and
  // this server does not enable CORS for scripted cross-origin requests.
  if (!checkAuth(req, mutation)) {
    return sendJson(res, 401, { error: 'Unauthorized' });
  }

  const allowedMethod = mutation ? 'POST' : 'GET';
  if (req.method !== allowedMethod) {
    res.setHeader('Allow', allowedMethod);
    return sendJson(res, 405, { error: 'Method not allowed' });
  }

  if (url.pathname === '/' || url.pathname === '/health') {
    return sendJson(res, 200, {
      ok: true,
      provider: url.searchParams.get('provider') || defaultProvider,
      endpoints: [
        '/search?q=&store=',
        '/stores?q=&postcode=&lat=&lng=&mode=',
        'POST /add?id=&qty=',
        'POST /remove?id=',
        'POST /update?id=&qty=',
        '/basket',
        '/favourites',
        '/fav-search?q='
      ],
    });
  }

  const need = ROUTES[url.pathname];
  if (!need) return sendJson(res, 404, { error: 'Not found' });
  // Store input is validated, and a store-scoped search also checked for the
  // `stores` capability, before provider code loads.
  const storeId = url.pathname === '/search' ? parseStoreId(url.searchParams.get('store') ?? undefined) : undefined;
  const storeOptions = url.pathname === '/stores'
    ? parseStoreSearch({
        query: url.searchParams.get('q') ?? undefined,
        postcode: url.searchParams.get('postcode') ?? undefined,
        latitude: url.searchParams.get('lat') ?? undefined,
        longitude: url.searchParams.get('lng') ?? undefined,
        mode: url.searchParams.get('mode') ?? undefined,
        limit: url.searchParams.get('limit') ?? undefined,
      })
    : undefined;
  const provider = await getProvider(url, searchNeeds(need, storeId));

  if (url.pathname === '/search') {
    const q = requireQuery(url, 'q');
    const limit = parsePositiveInt(url.searchParams.get('limit'), 'limit', 24);
    const products = await provider.search(q, { limit, storeId });
    return sendJson(res, 200, storeId ? { store_id: storeId, products } : { products });
  }

  if (url.pathname === '/stores' && storeOptions) {
    if (typeof provider.listStores !== 'function') {
      return sendJson(res, 501, { error: `${provider.name} declares "stores" but does not implement listStores` });
    }
    const stores = (await provider.listStores(storeOptions)).slice(0, storeOptions.limit);
    return sendJson(res, 200, { provider: provider.name, stores });
  }

  if (url.pathname === '/add') {
    const id = url.searchParams.get('id') || url.searchParams.get('q');
    if (!id) throw Object.assign(new Error('Missing query parameter: id'), { statusCode: 400 });
    const qty = parsePositiveInt(url.searchParams.get('qty'), 'qty', 1);
    await provider.addToBasket(id, qty);
    return sendJson(res, 200, { ok: true, provider: provider.name, product_id: id, quantity: qty });
  }

  if (url.pathname === '/remove') {
    const id = url.searchParams.get('id') || url.searchParams.get('q');
    if (!id) throw Object.assign(new Error('Missing query parameter: id'), { statusCode: 400 });
    await provider.removeFromBasket(id);
    return sendJson(res, 200, { ok: true, provider: provider.name, item_id: id });
  }

  if (url.pathname === '/update') {
    const id = url.searchParams.get('id') || url.searchParams.get('q');
    if (!id) throw Object.assign(new Error('Missing query parameter: id'), { statusCode: 400 });
    const qty = parsePositiveInt(url.searchParams.get('qty'), 'qty', 1);
    await provider.updateBasketItem(id, qty);
    return sendJson(res, 200, { ok: true, provider: provider.name, item_id: id, quantity: qty });
  }

  if (url.pathname === '/basket') {
    return sendJson(res, 200, await provider.getBasket());
  }

  if (url.pathname === '/favourites' || url.pathname === '/favorites') {
    const favouritesProvider = provider as FavouritesProvider;
    if (typeof favouritesProvider.getFavourites !== 'function') {
      return sendJson(res, 501, { error: `Provider "${provider.name}" does not support favourites` });
    }
    const limit = parsePositiveInt(url.searchParams.get('limit'), 'limit', 50);
    const products = await favouritesProvider.getFavourites({ limit });
    return sendJson(res, 200, { products });
  }

  if (url.pathname === '/fav-search' || url.pathname === '/favorite-search') {
    const favouritesProvider = provider as FavouritesProvider;
    if (typeof favouritesProvider.searchFavourites !== 'function') {
      return sendJson(res, 501, { error: `Provider "${provider.name}" does not support favourite search` });
    }
    const q = requireQuery(url, 'q');
    const limit = parsePositiveInt(url.searchParams.get('limit'), 'limit', 24);
    const products = await favouritesProvider.searchFavourites(q, { limit });
    return sendJson(res, 200, { products });
  }

  return sendJson(res, 404, { error: 'Not found' });
}

const server = http.createServer((req, res) => {
  handleRequest(req, res).catch((error: any) => {
    const status = Number.isInteger(error?.statusCode) ? error.statusCode : 500;
    sendJson(res, status, { error: error?.message || 'Internal server error' });
  });
});

server.listen(port, host, () => {
  console.log(`open-supermarkets API listening on http://${host}:${port}`);
  console.log(`Provider: ${defaultProvider}`);
  if (!apiToken) {
    console.log('No SUPERMARKET_API_TOKEN set; basket mutations are disabled.');
  }
});
