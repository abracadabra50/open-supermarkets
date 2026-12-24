# Open Supermarkets API

Open Supermarkets exposes a common interface over supermarket providers through the TypeScript library, CLI, HTTP API and MCP server.

The provider registry in `src/providers/registry.ts` is the source of truth for countries, authentication models and supported capabilities.

For contributor-facing provider requirements, see [PROVIDER-SPEC.md](./PROVIDER-SPEC.md).

## Current coverage

Current `main` includes 13 provider integrations across 9 countries:

- United Kingdom: Sainsbury's, Tesco, Ocado
- Ireland: Lidl Ireland
- Netherlands: Albert Heijn
- Belgium: Albert Heijn België
- Spain: Mercadona, AhorraMás
- Hungary: Tesco Magyarország
- Switzerland: Migros
- United States: Kroger, Instacart, Instacart Web
- Canada: Instacart, Instacart Web

Some provider integrations cover multiple retail banners. For example, Kroger's API also serves banners including Ralphs, Fred Meyer, King Soopers, Harris Teeter and QFC.

Run the registry-backed command for the live capability matrix:

```bash
supermarket providers
```

## Provider model

Only product search is required by the base provider contract. Basket, slots, checkout and orders are optional capabilities.

```ts
interface GroceryProvider {
  readonly name: string;

  search(query: string, options?: SearchOptions): Promise<Product[]>;
  getProduct?(productId: string): Promise<Product>;
  getCategories?(): Promise<unknown>;
  listStores?(options?: StoreSearchOptions): Promise<Store[]>;

  login?(email: string, password: string): Promise<void>;
  logout?(): Promise<void>;
  isAuthenticated?(): Promise<boolean>;

  getBasket?(): Promise<Basket>;
  addToBasket?(productId: string, quantity: number): Promise<void>;
  updateBasketItem?(itemId: string, quantity: number): Promise<void>;
  removeFromBasket?(itemId: string): Promise<void>;
  clearBasket?(): Promise<void>;

  getDeliverySlots?(): Promise<DeliverySlot[]>;
  bookSlot?(slotId: string): Promise<void>;
  checkout?(dryRun?: boolean): Promise<Order>;

  getOrders?(): Promise<Order[]>;
}
```

Do not assume every provider supports every method. Check the registry capability before calling an optional operation.

## Loading a provider

Prefer the async registry loader:

```ts
import { createProvider, getManifest } from './src/providers';

const manifest = getManifest('mercadona');
const provider = await createProvider(manifest.id);

const products = await provider.search('olive oil', { limit: 5 });
```

`openProvider(id, { capability, extra? })` does the same after checking the manifest, so an unsupported operation throws before any provider code loads. The legacy synchronous `ProviderFactory` exists only for backwards compatibility. The CLI, HTTP API and MCP server no longer use it.

## Product

The current product contract on `main` is:

```ts
interface Product {
  product_uid: string;
  name: string;
  description?: string;

  retail_price: {
    price: number | null;   // null = unknown, never 0
  };

  unit_price?: {
    measure: string;
    price: number;
  };

  in_stock: boolean | null; // null = the retailer did not say
  image_url?: string;
  provider: string;
  currency?: string;
  rating?: number;
  review_count?: number;
  size?: string;
}
```

`currency` is ISO 4217. Older UK providers may omit it, in which case consumers historically treated the value as GBP. New non-UK providers must set it explicitly.

Missing data is `null`, never an invented value:

- `retail_price.price` is `null` when the retailer gave no usable price. `0` means genuinely free.
- `in_stock` is `true` or `false` only when the retailer said so, and `null` otherwise.
- Basket `unit_price`/`total_price` and `total_cost` are `null` when the retailer does not expose them reliably. A total is only computed from lines when every line price is known.

The CLI and MCP print these as "price unknown" and "Stock unknown". Price comparisons sort unknown prices last and never mark them as the cheapest. Shared helpers live in `src/providers/normalise.ts` (`toPrice`, `toStock`, `sumKnown`, `perUnit`) and `src/format.ts` (`money`, `stockLabel`, `byPrice`, `cheapest`).

## Search

```ts
const products = await provider.search('milk', {
  limit: 10,
  offset: 0,
});
```

Search semantics vary upstream, but the common contract requires providers to surface real upstream errors instead of returning an empty list for authentication failures, WAF blocks or malformed responses.

## Stores

Some retailers price and stock per store. Providers that declare the `stores` capability implement `listStores()` and honour `SearchOptions.storeId`:

```ts
assertCapability(id, 'stores');
const provider = await createProvider(id);
const [store] = await provider.listStores!({ postcode: 'D01', limit: 5 });
const products = await provider.search('milk', { storeId: store.store_id });
```

The contract is stateless: nothing is remembered between calls, so each search names its store. Every interface refuses a store id for a provider without `stores` before provider code loads, rather than returning prices for some other store.

| Surface | Store lookup | Store-scoped search |
| --- | --- | --- |
| CLI | `supermarket --provider <id> stores [--query] [--postcode] [--lat --lng] [--mode] [--limit]` | `supermarket --provider <id> search <q> --store <store_id>` |
| HTTP | `GET /stores?provider=&q=&postcode=&lat=&lng=&mode=&limit=` | `GET /search?provider=&q=&store=` |
| MCP | `grocery_stores` | `store_id` on `grocery_search` / `grocery_search_batch` |

Store lookup needs a stored login exactly when search does. `grocery_stores` is only listed while at least one registered provider declares `stores`.

## Basket

Basket support is capability-gated.

```ts
import { assertCapability, createProvider } from './src/providers';

assertCapability('tesco', 'basket');
const provider = await createProvider('tesco');

if (!provider.getBasket || !provider.addToBasket) {
  throw new Error('Provider declared basket support but methods are missing');
}

const basket = await provider.getBasket();
await provider.addToBasket('PRODUCT_ID', 1);
```

Basket identifiers and quantity semantics are retailer-specific. Use the provider-returned `product_uid` / `item_id`; do not substitute names or guessed barcodes.

## CLI

```bash
supermarket providers
supermarket search "olive oil" --country ES --limit 5
supermarket --provider tesco basket --json
supermarket --provider tesco checkout
```

Checkout previews by default. Spending money requires an explicit confirmation path.

## HTTP API

Start locally:

```bash
supermarket-api
```

The HTTP server binds only to loopback. For remote access, use the TLS reverse proxy described below. When `SUPERMARKET_API_TOKEN` is configured, all routes require `Authorization: Bearer <token>`. Use a randomly generated, private token (for example, generate one with `openssl rand -hex 32`). The legacy `GROC_API_TOKEN` setting is also supported.

Basket mutations require a configured token even on loopback, and accept only POST: `/add?id=&qty=`, `/remove?id=`, and `/update?id=&qty=`. Query parameters (including `provider` and `amend`) are unchanged. Existing GET mutation callers must switch to POST and send the bearer header. Without a token, basket mutations return 401; read routes remain available through GET. The server does not enable CORS; browser clients must use the same origin and explicitly send the bearer header.

```bash
curl -X POST -H "Authorization: Bearer $SUPERMARKET_API_TOKEN" \
  'http://127.0.0.1:7876/add?provider=tesco&id=123&qty=1'
```

The HTTP server accepts only loopback bindings: `127.0.0.1` (default), `::1`, or `localhost` (bound as `127.0.0.1`). Both `SUPERMARKET_API_HOST` and the legacy `GROC_API_HOST` follow this restriction. Other bindings fail at startup, even with a token.

For remote access, configure a TLS reverse proxy on the same host:

1. Run the API with `SUPERMARKET_API_HOST=127.0.0.1`, `SUPERMARKET_API_PORT=7876`, and a strong `SUPERMARKET_API_TOKEN`.
2. Configure the proxy's HTTPS listener with a valid certificate for the public hostname, and forward requests to `http://127.0.0.1:7876`, preserving the `Authorization` header. Keep the backend in the same network namespace and reachable only through loopback; do not publish or forward its port externally.
3. Expose only the proxy's HTTPS listener. Disable public plaintext HTTP access to the API, including redirects that would receive credentials before redirecting.
4. Remote clients must use `https://` and send `Authorization: Bearer <token>`, with certificate verification enabled.

### Docker

The image sets `GROC_API_HOST=127.0.0.1`. With Docker’s default bridge network, publishing `7876` with `-p 7876:7876` cannot reach the API on the container’s loopback interface.

For local access on a Linux host with Docker host networking, run these commands from the repository root. The API listens on the host’s loopback interface; no port mapping is needed.

```bash
docker build -t open-supermarkets-api .
export SUPERMARKET_API_TOKEN="$(openssl rand -hex 32)"
docker run --rm -d --name open-supermarkets-api --network host \
  -e SUPERMARKET_API_TOKEN open-supermarkets-api

# Expect HTTP 200 once the API starts.
curl --fail --retry 5 --retry-connrefused \
  --header "Authorization: Bearer $SUPERMARKET_API_TOKEN" \
  http://127.0.0.1:7876/health

docker stop open-supermarkets-api
```

For remote access, place a TLS reverse proxy in the same network namespace as the API, following the proxy settings above. With host networking, the proxy can run directly on the Docker host. With an isolated container network, the API and proxy must share loopback; simply joining the same Docker bridge network does not share loopback. Expose only the proxy’s HTTPS listener and keep the API bound to loopback.

The proxy encrypts the remote connection; the token controls API access. A token alone does not protect plaintext traffic.

Core routes include search and provider-backed basket operations. The supported surface depends on the selected provider's capabilities.

## MCP

Run:

```bash
supermarket-mcp
```

or:

```bash
npx -y open-supermarkets mcp
```

The MCP server exposes grocery search, comparison, batch search, basket operations, delivery slots, checkout, favourites and provider-specific tools where supported.

Provider routing comes from the registry. Each tool's `provider` enum lists exactly the providers whose manifest supports that tool. Unsupported operations and missing stored logins are refused before any provider code loads.

## Authentication models

Provider manifests use these auth models:

- `none`: no token or session required
- `anonymous`: retailer issues a guest/anonymous session
- `api-key`: developer/API key
- `oauth`: OAuth flow
- `credentials`: account login can be scripted
- `session-cookie`: browser-derived session is required

Do not assume a 401/403 means a username/password login is available. The manifest's auth model is authoritative.

## Provider-specific protocol notes

Detailed retailer protocol notes live alongside provider code and in provider-specific docs/skills.

`API-REFERENCE.md` is retained as the Sainsbury's protocol reference; it is not the global Open Supermarkets API contract.

## Safety

- Never commit retailer credentials, cookies, payment data or private order history.
- Do not represent unknown price as zero.
- Do not represent missing availability as a confident stock signal.
- Checkout and other spend operations must remain behind explicit confirmation.
- Treat upstream retailer responses as unstable external protocol data.

See [CONTRIBUTING.md](../CONTRIBUTING.md), [PROVIDER-SPEC.md](./PROVIDER-SPEC.md) and [SECURITY.md](../SECURITY.md).
